import {normalizeSpawnCommand} from '../normalize.js';
import {describe, test, expect} from 'vitest';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const isWindows = os.platform() === 'win32';
const fixturesPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../test/fixtures'
);
const cwd = process.cwd();

describe('normalizeSpawnCommand', () => {
  test('return from arguments if `shell` option is `true`', () => {
    expect(normalizeSpawnCommand('node', ['-v'], {shell: true})).toEqual({
      command: 'node',
      args: ['-v'],
      options: {shell: true}
    });
    expect(
      normalizeSpawnCommand('nonexistent', ['somearg'], {shell: true})
    ).toEqual({
      command: 'nonexistent',
      args: ['somearg'],
      options: {shell: true}
    });
  });

  describe.runIf(isWindows)('windows only', () => {
    test('returns input as-is if command was resolved', () => {
      const normalized = normalizeSpawnCommand('node', ['-v'], {});

      expect(normalized).toEqual({
        command: 'node',
        args: ['-v'],
        options: {}
      });
    });

    test('use shell if command could not be resolved', () => {
      const normalized = normalizeSpawnCommand('nonexistent', ['hi'], {});

      expect(normalized).toEqual({
        command: 'cmd.exe',
        args: ['/d', '/s', '/v:off', '/c', '""nonexistent" ^"hi^""'],
        options: {windowsVerbatimArguments: true}
      });
    });

    test('handles relative commands', () => {
      const relativePath = path.relative(
        cwd,
        path.join(fixturesPath, 'hello_world.cmd')
      );
      const normalized = normalizeSpawnCommand(relativePath, []);
      expect(normalized).toEqual({
        command: 'cmd.exe',
        args: [
          '/d',
          '/s',
          '/v:off',
          '/c',
          `""${path.join(fixturesPath, 'hello_world.cmd')}""`
        ],
        options: {windowsVerbatimArguments: true}
      });
    });

    test('detects shebang and rewrites command to interpreter', () => {
      const scriptPath = path.join(fixturesPath, 'shebang_script.js');
      const normalized = normalizeSpawnCommand(scriptPath, []);

      // where resolves to where.exe (always a .exe in System32, never a
      // shim), so the cmd.exe wrapping branch is skipped
      expect(normalized.command).toBe('where');
      expect(normalized.args).toEqual([scriptPath]);
    });

    test('detects shebang of a command without extension', () => {
      const scriptPath = path.join(fixturesPath, 'shebang_script_noext');
      const normalized = normalizeSpawnCommand(scriptPath, []);

      expect(normalized.command).toBe('where');
      expect(normalized.args).toEqual([scriptPath]);
    });

    test('passes shebang arguments ahead of the script path', () => {
      const scriptPath = path.join(fixturesPath, 'shebang_script_args');
      const normalized = normalizeSpawnCommand(scriptPath, ['qux']);

      expect(normalized.command).toBe('where');
      expect(normalized.args).toEqual(['foo', 'bar', 'baz', scriptPath, 'qux']);
    });

    test.each(['shebang_script_env_args', 'shebang_script_env_split'])(
      'passes env shebang arguments ahead of the script path (%s)',
      (fixture) => {
        const scriptPath = path.join(fixturesPath, fixture);
        const normalized = normalizeSpawnCommand(scriptPath, ['qux']);

        expect(normalized.command).toBe('where');
        expect(normalized.args).toEqual(['foo', 'bar', scriptPath, 'qux']);
      }
    );

    test('resolves relative shebang commands from a file URL cwd', () => {
      const cwd = pathToFileURL(fixturesPath);
      const normalized = normalizeSpawnCommand('./shebang_script_noext', [], {
        cwd
      });

      expect(normalized.command).toBe('where');
      expect(normalized.args).toEqual([
        path.join(fixturesPath, 'shebang_script_noext')
      ]);
      expect(normalized.options.cwd).toBe(cwd);
    });

    test('double escapes meta chars in args to a batch file', () => {
      const cmdPath = path.join(fixturesPath, 'echo_args.cmd');
      const normalized = normalizeSpawnCommand(cmdPath, ['"&injected']);

      // the batch interpreter consumes a second layer of `^` escapes when it
      // expands `%*`, so `&` must still be escaped at that point
      expect(normalized.args[4]).toBe(
        `""${cmdPath}" ^^^"\\^^^"^^^&injected^^^""`
      );
    });

    test.each(['.', ' ', '. .'])(
      'double escapes meta chars in args to a batch file with trailing %j',
      (suffix) => {
        const cmdPath = path.join(fixturesPath, 'echo_args.cmd');
        const normalized = normalizeSpawnCommand(cmdPath + suffix, [
          '"&injected'
        ]);

        expect(normalized.args[4]).toBe(
          `""${cmdPath}" ^^^"\\^^^"^^^&injected^^^""`
        );
      }
    );

    test('single escapes meta chars in args to a non-batch command', () => {
      const normalized = normalizeSpawnCommand('nonexistent', ['"&injected']);

      expect(normalized.args[4]).toBe('""nonexistent" ^"\\^"^&injected^""');
    });

    test.each([
      ['a\\b', '^"a\\b^"'],
      ['a\\"b', '^"a\\\\\\^"b^"'],
      ['a\\\\"b', '^"a\\\\\\\\\\^"b^"'],
      ['a\\\\\\"b', '^"a\\\\\\\\\\\\\\^"b^"'],
      ['a\\', '^"a\\\\^"'],
      ['a\\\\', '^"a\\\\\\\\^"'],
      ['a\\\\\\', '^"a\\\\\\\\\\\\^"'],
      ['\\\\"\\\\', '^"\\\\\\\\\\^"\\\\\\\\^"']
    ])('doubles every backslash before a quote in %j', (arg, expected) => {
      const normalized = normalizeSpawnCommand('nonexistent', [arg]);

      expect(normalized.args[4]).toBe(`""nonexistent" ${expected}"`);
    });

    test('passes the command to cmd.exe as a single quoted token', () => {
      const normalized = normalizeSpawnCommand('a b&c(d)', ['arg']);

      expect(normalized.args[4]).toBe('""a b&c(d)" ^"arg^""');
    });

    test('prevents variable expansion in the command', () => {
      const normalized = normalizeSpawnCommand('a%CD%b', []);

      expect(normalized.args[4]).toBe('""a%%cd:~,%CD%%cd:~,%b""');
    });

    test('prevents variable expansion in args', () => {
      const normalized = normalizeSpawnCommand('nonexistent', ['%TEMP:\\=/%']);

      expect(normalized.args[4]).toBe(
        '""nonexistent" ^"%%cd:~,%TEMP:\\=/%%cd:~,%^""'
      );
    });

    test('prevents variable expansion in args to a batch file', () => {
      const cmdPath = path.join(fixturesPath, 'echo_args.cmd');
      const normalized = normalizeSpawnCommand(cmdPath, ['%TEMP:\\=/%']);

      expect(normalized.args[4]).toBe(
        `""${cmdPath}" ^^^"%%cd:~,%TEMP:\\=/%%cd:~,%^^^""`
      );
    });

    test('handles relative commands without extension', () => {
      const relativePath = path.relative(
        cwd,
        path.join(fixturesPath, 'hello_world')
      );
      const env = {PATHEXT: '.cmd'};
      const normalized = normalizeSpawnCommand(relativePath, [], {env});
      expect(normalized).toEqual({
        command: 'cmd.exe',
        args: [
          '/d',
          '/s',
          '/v:off',
          '/c',
          `""${path.join(fixturesPath, 'hello_world.cmd')}""`
        ],
        options: {env, windowsVerbatimArguments: true}
      });
    });
  });

  describe.runIf(!isWindows)('unix only', () => {
    test('returns command as-is', () => {
      expect(normalizeSpawnCommand('node', ['-v'])).toEqual({
        command: 'node',
        args: ['-v'],
        options: {}
      });
      expect(normalizeSpawnCommand('nonexistent', ['somearg'])).toEqual({
        command: 'nonexistent',
        args: ['somearg'],
        options: {}
      });
    });
  });
});
