import {type SpawnOptions} from 'node:child_process';
import {closeSync, openSync, readSync, statSync} from 'node:fs';
import {
  delimiter as pathDelimiter,
  normalize as normalizePath,
  resolve as resolvePath,
  basename
} from 'node:path';
import {cwd as getCwd} from 'node:process';
import {fileURLToPath} from 'node:url';
import {getPathFromEnv} from './env.js';

// See http://www.robvanderwoude.com/escapechars.php
const metaCharsRegExp = /([()\][%!^"`<>&|;, *?])/g;
const shebangRegExp = /^#!\s*(.+)/;
const isWindowsExecutableRegExp = /\.(?:com|exe)$/i;
const isBatchFileRegExp = /\.(?:cmd|bat)$/i;
const isWindows = process.platform === 'win32';
const defaultPathExt = ['.EXE', '.CMD', '.BAT', '.COM'];
const noPathExt = [''];
const isComSpecPattern = /^comspec$/i;
const isNoDefaultCurrentDirectoryPattern =
  /^nodefaultcurrentdirectoryinexepath$/i;

function getEnvValue(
  env: NodeJS.ProcessEnv,
  pattern: RegExp
): string | undefined {
  for (const key in env) {
    if (Object.prototype.hasOwnProperty.call(env, key) && pattern.test(key)) {
      return env[key];
    }
  }
  return undefined;
}

interface NormalizedSpawnCommand {
  command: string;
  args: readonly string[];
  options: SpawnOptions;
}

/**
 * Normalizes the command and arguments to work cross-platform.
 * On Windows, this basically handles things like shebangs, calling
 * `node_modules/.bin` commands, and escaping meta characters.
 * On other platforms, it just returns the command and arguments as-is.
 */
export function normalizeSpawnCommand(
  command: string,
  args: readonly string[] = [],
  options: SpawnOptions = {}
): NormalizedSpawnCommand {
  // Early return if use `shell` option or not on Windows.
  if (options.shell === true || !isWindows) {
    return {command, args, options};
  }

  // Detect & add support for shebangs
  let file = resolveCommand(command, options);
  let shebang: string | null = null;

  if (file !== null) {
    // Read the first 150 bytes from the file
    const size = 150;
    const buffer = Buffer.alloc(size);

    let fd: number | null = null;
    try {
      fd = openSync(file, 'r');
      readSync(fd, buffer, 0, size, 0);
    } catch {
      // do nothing, we'll just assume it's not a shebang
    } finally {
      if (fd !== null) {
        closeSync(fd);
      }
    }

    const match = buffer.toString().match(shebangRegExp);

    if (match !== null) {
      const line = match[1].trim();
      const separatorIndex = line.indexOf(' ');
      const path = separatorIndex !== -1 ? line.slice(0, separatorIndex) : line;
      const argument =
        separatorIndex !== -1 ? line.slice(separatorIndex + 1) : '';
      const binary = basename(path);

      shebang = binary === 'env' ? argument || null : binary;
    }
  }

  if (shebang !== null && file !== null) {
    args = [file, ...args];
    command = shebang;

    file = resolveCommand(command, options);
  }

  // We don't need a shell if the command filename is resolved and an executable
  if (file === null || !isWindowsExecutableRegExp.test(file)) {
    // Meta chars need double escaping if the command is a batch file. cmd.exe
    // basically consumes the first layer of escaping.
    // 1. `cmd.exe /c "command.cmd arg1 arg2"`
    // 2. `command.cmd` sees `arg1` and `arg2` as `%1` and `%2`
    // 3. `command.cmd` subs those in as actual commands
    const needsDoubleEscapeMetaChars =
      file !== null && isBatchFileRegExp.test(file);

    // Normalize posix paths into OS compatible paths (e.g.: foo/bar -> foo\bar)
    // This is necessary otherwise it will always fail with ENOENT in those cases
    // Use the resolved path so `%~dp0` works for quoted batch files on PATH
    command = normalizePath(file ?? command);

    // Quote the command for windows so it doesn't bother expanding meta chars
    command = `"${command.replace(/%/g, '%%cd:~,%')}"`;

    // Escape arguments
    args = args.map((arg) => {
      // Algorithm below is based on https://qntm.org/cmd
      // It's slightly altered to disable JS backtracking to avoid hanging on specially crafted input
      // Please see https://github.com/moxystudio/node-cross-spawn/pull/160 for more information

      // Sequence of backslashes followed by a double quote:
      // double up all the backslashes and escape the double quote
      arg = arg.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');

      // Sequence of backslashes followed by the end of the string
      // (which will become a double quote later):
      // double up all the backslashes
      arg = arg.replace(/(?=(\\+?)?)\1$/, '$1$1');

      // All other backslashes occur literally

      // Quote the whole thing:
      arg = `"${arg}"`;

      // Escape meta chars
      arg = arg.replace(metaCharsRegExp, '^$1');

      // Double escape meta chars if necessary
      if (needsDoubleEscapeMetaChars) {
        arg = arg.replace(metaCharsRegExp, '^$1');
      }

      return arg;
    });

    // /d: disable autorun, /s: strip outer quotes of the /c string,
    // /v:off: disable delayed expansion, /c: run the command then exit
    args = ['/d', '/s', '/v:off', '/c', `"${[command, ...args].join(' ')}"`];
    command = getEnvValue(options.env ?? process.env, isComSpecPattern) || 'cmd.exe';
    // Tell node's spawn that the arguments are already escaped
    options = {...options, windowsVerbatimArguments: true};
  }

  return {command, args, options};
}

/**
 * Resolves the command to an absolute path if possible.
 * Handles things like traversing PATH and adding extensions from PATHEXT
 */
function resolveCommand(command: string, options: SpawnOptions): string | null {
  const optionCwd = options.cwd ?? getCwd();
  const cwd =
    typeof optionCwd === 'string' ? optionCwd : fileURLToPath(optionCwd);
  const env = options.env ?? process.env;
  const PATH = getPathFromEnv(env).value;
  const skipCwd =
    getEnvValue(env, isNoDefaultCurrentDirectoryPattern) !== undefined;

  const pathEnv =
    command.includes('/') || command.includes('\\')
      ? ['']
      : [...(skipCwd ? [] : [cwd]), ...PATH.split(pathDelimiter)];
  let pathExt = env.PATHEXT ? env.PATHEXT.split(pathDelimiter) : defaultPathExt;

  if (command.includes('.') && pathExt[0] !== '') {
    pathExt = ['', ...pathExt];
  }

  // The second pass tries to resolve the command with no extension
  for (const extensions of [pathExt, noPathExt]) {
    for (const path of pathEnv) {
      const unquoted =
        path.startsWith('"') && path.endsWith('"') && path.length > 1
          ? path.slice(1, -1)
          : path;
      const dest = resolvePath(cwd, unquoted, command).replace(/[. ]+$/, '');

      for (const ext of extensions) {
        const destWithExt = dest + ext;

        try {
          if (statSync(destWithExt).isFile()) {
            return destWithExt;
          }
        } catch {
          // do nothing, it didn't exist
        }
      }
    }
  }

  return null;
}
