import {x, xSync, ExecProcess, NonZeroExitError} from '../main.js';
import {describe, test, expect} from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {once} from 'node:events';
import {setTimeout} from 'node:timers/promises';

const isWindows = os.platform() === 'win32';
const fixturesDir = path.join(import.meta.dirname, '../../test/fixtures');
const distDir = path.join(import.meta.dirname, '../../dist');

const variants = [
  {name: 'async', x, isAsync: true},
  {name: 'sync', x: xSync, isAsync: false}
];

describe.for(variants)('exec ($name)', ({x, isAsync}) => {
  test('pid is number', async () => {
    const proc = x('echo', ['foo']);
    await proc;
    expect(typeof proc.pid === 'number').ok;
  });

  test('throws if args is not an array', () => {
    const args = {cwd: '/'} as unknown as string[];
    expect(() => x('echo', args)).toThrow(TypeError);
  });

  test('exitCode is set correctly', async () => {
    const proc = x('echo', ['foo']);

    // only async API will have its exitCode undefined before awaiting;
    // for sync API the process has already exited by the time we reach here
    if (isAsync) {
      expect(proc.exitCode).toBe(undefined);
    }

    const result = await proc;
    expect(proc.exitCode).toBe(0);
    expect(result.exitCode).toBe(0);
  });

  test('async iterator gets correct output', async () => {
    const proc = x('node', ['-e', "console.log('foo'); console.log('bar');"]);
    const lines = [];
    for await (const line of proc) {
      lines.push(line);
    }

    expect(lines).toEqual(['foo', 'bar']);
  });

  test('resolves to stdout', async () => {
    const result = await x('node', ['-e', "console.log('foo')"]);
    expect(result.stdout).toBe('foo\n');
    expect(result.stderr).toBe('');
  });

  test('captures stderr', async () => {
    const result = await x('node', ['-e', "console.error('some error')"]);
    expect(result.stderr).toBe('some error\n');
    expect(result.stdout).toBe('');
  });

  test('node_modules/.bin is added to path as resolved from cwd', async () => {
    const result = await x('node', ['-e', 'console.log(process.env.PATH)']);
    expect(result.stdout).toMatch(
      path.join(process.cwd(), 'node_modules', '.bin')
    );
  });

  test('node_modules/.bin is added to path resolved from nodeOptions.cwd', async () => {
    const result = await x('node', ['-e', 'console.log(process.env.PATH)'], {
      nodeOptions: {cwd: fixturesDir}
    });

    // Adds ./node_modules/.bin relative to nodeOptions.cwd
    expect(result.stdout).toMatch(
      path.join(fixturesDir, 'node_modules', '.bin')
    );

    // Also adds from root of repository, two directories up from fixtures
    const repoRootDir = path.join(fixturesDir, '../../');
    expect(result.stdout).toMatch(
      path.join(repoRootDir, 'node_modules', '.bin')
    );
  });

  test('supports file URL as nodeOptions.cwd', async () => {
    const result = await x('node', ['-e', 'console.log(process.env.PATH)'], {
      nodeOptions: {cwd: pathToFileURL(fixturesDir)}
    });

    // Adds ./node_modules/.bin relative to nodeOptions.cwd
    expect(result.stdout).toMatch(
      path.join(fixturesDir, 'node_modules', '.bin')
    );

    // Also adds from root of repository, two directories up from fixtures
    const repoRootDir = path.join(fixturesDir, '../../');
    expect(result.stdout).toMatch(
      path.join(repoRootDir, 'node_modules', '.bin')
    );
  });

  test.runIf(isWindows)(
    'runs relative shebang commands with a file URL cwd',
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-url-'));

      try {
        fs.writeFileSync(
          path.join(root, 'print-cwd'),
          '#!/usr/bin/env node\nprocess.stdout.write(process.cwd());\n'
        );

        const result = await x('./print-cwd', [], {
          nodeOptions: {cwd: pathToFileURL(root)},
          throwOnError: true
        });

        expect(result.stdout).toBe(root);
      } finally {
        fs.rmSync(root, {recursive: true, force: true});
      }
    }
  );

  test.runIf(isWindows)(
    'finds local node binaries with a file URL cwd',
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-url-bin-'));
      const bin = path.join(root, 'node_modules', '.bin');

      try {
        fs.mkdirSync(bin, {recursive: true});
        fs.writeFileSync(
          path.join(bin, 'cwd-url-test.cmd'),
          '@echo url-bin\r\n'
        );

        const result = await x('cwd-url-test', [], {
          nodeOptions: {cwd: pathToFileURL(root)},
          throwOnError: true
        });

        expect(result.stdout.trim()).toBe('url-bin');
      } finally {
        fs.rmSync(root, {recursive: true, force: true});
      }
    }
  );
});

describe('exec (async)', () => {
  test('preserves output across repeated awaits', async () => {
    const proc = x(process.execPath, [
      '-e',
      "console.log('stdout'); console.error('stderr')"
    ]);
    const expected = {stdout: 'stdout\n', stderr: 'stderr\n', exitCode: 0};

    expect(await proc).toEqual(expected);
    expect(await proc).toEqual(expected);
  });

  test('keeps output when awaited after the process has exited', async () => {
    const proc = x(process.execPath, [
      '-e',
      "console.log('stdout'); console.error('stderr')"
    ]);

    await once(proc.process!, 'exit');
    await setTimeout(50);

    expect(await proc).toEqual({
      stdout: 'stdout\n',
      stderr: 'stderr\n',
      exitCode: 0
    });
  });

  test('keeps output when iterated after the process has exited', async () => {
    const proc = x(process.execPath, [
      '-e',
      "console.log('foo'); console.log('bar')"
    ]);

    await once(proc.process!, 'exit');
    await setTimeout(50);

    const lines: string[] = [];
    for await (const line of proc) {
      lines.push(line);
    }

    expect(lines).toEqual(['foo', 'bar']);
  });

  test('shares complete output between concurrent then handlers', async () => {
    const proc = x(process.execPath, [
      '-e',
      "console.log('stdout'); console.error('stderr')"
    ]);
    const results = await Promise.all([
      proc.then((output) => output.stdout),
      proc.then((output) => output.stderr)
    ]);

    expect(results).toEqual(['stdout\n', 'stderr\n']);
  });

  test('preserves failed command output across repeated awaits', async () => {
    const proc = x(
      process.execPath,
      [
        '-e',
        "console.log('stdout'); console.error('stderr'); process.exitCode = 1"
      ],
      {throwOnError: true}
    );
    const error = await proc.then(undefined, (reason) => reason);

    expect(error).toBeInstanceOf(NonZeroExitError);
    expect(error).toMatchObject({
      output: {stdout: 'stdout\n', stderr: 'stderr\n', exitCode: 1}
    });
    expect(await proc.then(undefined, (reason) => reason)).toBe(error);
  });

  test('reads fresh output after spawning the process again', async () => {
    const proc = new ExecProcess(process.execPath, [
      '-e',
      'process.stdout.write(String(process.pid))'
    ]);
    proc.spawn();
    const first = await proc;

    proc.spawn();
    const second = await proc;

    expect(second.stdout).toBe(String(proc.pid));
    expect(second.stdout).not.toBe(first.stdout);
    expect(second.exitCode).toBe(0);
  });

  test.each(['ignore', 'inherit'] as const)(
    'async iteration completes with stdio=%s',
    async (stdio) => {
      const proc = x(process.execPath, ['-e', ''], {
        nodeOptions: {stdio}
      });
      const lines = [];
      for await (const line of proc) lines.push(line);
      expect(lines).toEqual([]);
      expect(proc.exitCode).toBe(0);
    }
  );

  test('async iteration reports a nonzero exit without output streams', async () => {
    const proc = x(process.execPath, ['-e', 'process.exit(1)'], {
      nodeOptions: {stdio: 'ignore'},
      throwOnError: true
    });
    await expect(async () => {
      for await (const _line of proc) {
        // no output streams
      }
    }).rejects.toThrow(NonZeroExitError);
  });

  test('non-zero exitCode throws when throwOnError=true', async () => {
    const proc = x('node', ['-e', 'process.exit(1);'], {throwOnError: true});
    try {
      await proc;
      expect.fail('Expected to throw');
    } catch (err) {
      expect.assert(err instanceof NonZeroExitError);
      expect(err.exitCode).toBe(1);
      expect(err.message).toBe(
        'The command `node -e "process.exit(1);"` exited with a non-zero status (1)'
      );
    }
    expect(proc.exitCode).toBe(1);
  });

  test('async iterator throws when throwOnError=true and exit non-zero', async () => {
    const proc = x('node', ['-e', "console.log('foo'); process.exit(1);"], {
      throwOnError: true
    });
    const lines: string[] = [];
    try {
      for await (const line of proc) {
        lines.push(line);
      }
      expect.fail('Expected to throw');
    } catch (err) {
      expect.assert(err instanceof NonZeroExitError);
      expect(err.exitCode).toBe(1);
      expect(err.message).toBe(
        'The command `node -e "console.log(\'foo\'); process.exit(1);"` exited with a non-zero status (1)'
      );
    }
    expect(lines).toEqual(['foo']);
    expect(proc.exitCode).toBe(1);
  });

  test('async iterator throws when throwOnError=true and process is killed by signal', async () => {
    const proc = x('node', ['-e', 'process.kill(process.pid, "SIGTERM")'], {
      throwOnError: true
    });
    await expect(async () => {
      for await (const _line of proc) {
        // consume iterator
      }
    }).rejects.toThrow(NonZeroExitError);
  });

  test('async iterator throws when stdin process exits non-zero and throwOnError=true', async () => {
    const source = x(
      process.execPath,
      ['-e', "console.log('foo'); process.exitCode = 1"],
      {throwOnError: true}
    );
    const destination = source.pipe(process.execPath, [
      '-e',
      'process.stdin.pipe(process.stdout)'
    ]);
    const lines: string[] = [];
    try {
      for await (const line of destination) {
        lines.push(line);
      }
      expect.fail('Expected to throw');
    } catch (err) {
      expect.assert(err instanceof NonZeroExitError);
      expect(err.exitCode).toBe(1);
      expect(err.result).toBe(source);
    }
    expect(lines).toEqual(['foo']);
    expect(destination.exitCode).toBe(0);
  });

  test('async iterator does not throw when stdin process exits non-zero and throwOnError=false', async () => {
    const source = x(
      process.execPath,
      ['-e', "console.log('foo'); process.exitCode = 1"],
      {throwOnError: false}
    );
    const destination = source.pipe(process.execPath, [
      '-e',
      'process.stdin.pipe(process.stdout)'
    ]);
    const lines: string[] = [];
    for await (const line of destination) {
      lines.push(line);
    }
    expect(lines).toEqual(['foo']);
    expect(destination.exitCode).toBe(0);
  });

  test('supports stdin passed as a string', async () => {
    let result = await x('node', ['-e', 'process.stdin.pipe(process.stdout)'], {
      stdin: 'foo\nbar'
    });

    expect(result.stdout).toBe('foo\nbar');
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);

    // Ensuring that empty string doesn’t cause issues
    result = await x(
      'node',
      ['-e', "process.stdout.write(String(fs.readFileSync(0,'utf8').length))"],
      {stdin: ''}
    );

    expect(result.stdout).toBe('0');
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
  });

  test('does not crash when the process exits without reading stdin', async () => {
    // Larger than the pipe buffer, so the write is still pending on exit
    const result = await x('node', ['-e', 'process.exit(0)'], {
      stdin: 'x'.repeat(4 * 1024 * 1024)
    });

    expect(result.exitCode).toBe(0);
  });

  test('supports stdin passed as another process (Result)', async () => {
    const proc = x('node', ['-e', "process.stdout.write('foo\\nbar')"]);
    const result = await x(
      'node',
      ['-e', 'process.stdin.pipe(process.stdout)'],
      {stdin: proc}
    );

    expect(result.stdout).toBe('foo\nbar');
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
  });

  test('supports stdin passed as another process (ExecProcess)', async () => {
    const proc = new ExecProcess('node', [
      '-e',
      "process.stdout.write('foo\\nbar')"
    ]);
    proc.spawn();

    const result = await x(
      'node',
      ['-e', 'process.stdin.pipe(process.stdout)'],
      {stdin: proc}
    );

    expect(result.stdout).toBe('foo\nbar');
    expect(result.stderr).toBe('');
    expect(result.exitCode).toBe(0);
  });

  test('ends stdin when none is provided', async () => {
    const result = await x(
      'node',
      ['-e', 'process.stdin.pipe(process.stdout)'],
      {
        timeout: 5000
      }
    );

    expect(result.stdout).toBe('');
    expect(result.exitCode).toBe(0);
  });

  test('allows writing to stdin before awaiting', async () => {
    const proc = x('node', ['-e', 'process.stdin.pipe(process.stdout)'], {
      timeout: 5000
    });

    proc.process!.stdin!.write('foo');
    proc.process!.stdin!.end();

    const result = await proc;
    expect(result.stdout).toBe('foo');
    expect(result.exitCode).toBe(0);
  });

  test('ends stdin on await if it was written to but not ended', async () => {
    const proc = x('node', ['-e', 'process.stdin.pipe(process.stdout)'], {
      timeout: 5000
    });

    proc.process!.stdin!.write('foo');

    const result = await proc;
    expect(result.stdout).toBe('foo');
    expect(result.exitCode).toBe(0);
  });

  test('leaves stdin open when stdio is set explicitly', async () => {
    const proc = x('node', ['-e', 'process.stdin.pipe(process.stdout)'], {
      timeout: 5000,
      nodeOptions: {stdio: 'pipe'}
    });

    proc.process!.stdin!.end('foo');

    const result = await proc;
    expect(result.stdout).toBe('foo');
    expect(result.exitCode).toBe(0);
  });

  test('ends stdin when the stdin process has no stdout', async () => {
    const source = x('node', ['-e', ''], {
      nodeOptions: {stdio: 'ignore'}
    });
    const result = await x(
      'node',
      ['-e', 'process.stdin.pipe(process.stdout)'],
      {timeout: 5000, stdin: source}
    );

    expect(result.stdout).toBe('');
    expect(result.exitCode).toBe(0);
  });

  test('persisted process with pipes still resolves output', async () => {
    const result = await x('node', ['-e', "console.log('foo')"], {
      persist: true
    });

    expect(result.stdout).toBe('foo\n');
    expect(result.exitCode).toBe(0);
  });

  test('persisted process without pipes does not keep the host alive', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-persist-'));
    const runnerScript = path.join(dir, 'runner.mjs');
    const distPath = JSON.stringify(
      pathToFileURL(path.join(distDir, 'main.mjs')).href
    );

    fs.writeFileSync(
      runnerScript,
      `import { x } from ${distPath}
const proc = x('node', ['-e', 'setTimeout(() => {}, 30000)'], {
  persist: true,
  nodeOptions: { stdio: 'ignore' }
})
process.stdout.write(String(proc.pid))
`
    );

    let childPid: number | undefined;

    try {
      const proc = spawnSync('node', [runnerScript], {
        timeout: 10000,
        encoding: 'utf8',
        killSignal: 'SIGKILL'
      });

      childPid = Number(proc.stdout);
      expect(proc.stderr).toBe('');
      expect(proc.signal).toBe(null);
      expect(proc.status).toBe(0);
      expect(Number.isInteger(childPid)).toBe(true);
    } finally {
      if (childPid) {
        try {
          process.kill(childPid);
        } catch {
          // already gone
        }
      }
      fs.rmSync(dir, {recursive: true, force: true});
    }
  });
});

describe('exec (sync)', () => {
  test('non-zero exitCode throws when throwOnError=true', () => {
    try {
      xSync('node', ['-e', 'process.exit(1);'], {throwOnError: true});
      expect.fail('Expected to throw');
    } catch (err) {
      expect(err instanceof NonZeroExitError).ok;
      expect((err as NonZeroExitError).message).toBe(
        'The command `node -e "process.exit(1);"` exited with a non-zero status (1)'
      );
    }
  });
});

if (isWindows) {
  describe.each(variants)('exec (windows) ($name)', ({x}) => {
    test('does not throw spawn errors', async () => {
      const result = await x('definitelyNonExistent');
      expect(result.stderr).toBe(
        '\'"definitelyNonExistent"\' is not recognized as an internal' +
          ' or external command,\r\noperable program or batch file.\r\n'
      );
      expect(result.stdout).toBe('');
    });

    test('double escapes for batch files', async () => {
      const result = await x(path.join(fixturesDir, 'echo_args.cmd'), [
        '"&echo INJECTED'
      ]);

      // the batch file echoes `%*`, so the arg text itself is expected in
      // stdout. a line of its own means `&` was parsed as a separator
      expect(result.stdout).toContain('&echo INJECTED');
      expect(result.stdout.split(/\r?\n/)).not.toContain('INJECTED');
    });

    test.for(['%TEMP:\\=/%', '%OS%', '100%'])(
      'passes args containing %% through literally (%s)',
      async (arg) => {
        const result = await x(path.join(fixturesDir, 'echo_args.cmd'), [arg]);

        expect(result.stdout).toBe(`"${arg}"\r\n`);
      }
    );

    test.for([
      ['spaces', 'tinyexec program files (x86)-'],
      ['variables', 'tinyexec-%CD%-']
    ])('runs batch files in directories with %s', async ([, prefix]) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
      try {
        const scriptPath = path.join(dir, 'tool.cmd');
        fs.writeFileSync(scriptPath, '@echo ran %*\r\n');

        const result = await x(scriptPath, ['hello']);

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('ran "hello"\r\n');
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test('resolves %~dp0 in batch files found via PATH', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-dp0-'));
      try {
        const binDir = path.join(dir, 'node_modules', '.bin');
        fs.mkdirSync(binDir, {recursive: true});
        fs.writeFileSync(path.join(binDir, 'tool.cmd'), '@echo %~dp0\r\n');

        const result = await x('tool', [], {nodeOptions: {cwd: dir}});

        expect(result.stdout).toBe(`${binDir}\\\r\n`);
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test('prefers .cmd shim over extensionless POSIX shim in dotted directories', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-bin-'));
      try {
        const binDir = path.join(dir, 'node_modules', '.bin');
        fs.mkdirSync(binDir, {recursive: true});
        fs.writeFileSync(path.join(binDir, 'tool'), '#!/bin/sh\necho wrong\n');
        fs.writeFileSync(path.join(binDir, 'tool.cmd'), '@echo ran %*\r\n');

        const result = await x(path.join(binDir, 'tool'), ['hello']);

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('ran "hello"\r\n');
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });
  });

  describe('exec (windows) (async)', () => {
    test('times out after defined timeout (ms)', async () => {
      // Somewhat filthy way of waiting for 2 seconds across cmd/ps
      const proc = x('ping', ['127.0.0.1', '-n', '2'], {timeout: 100});
      await expect(async () => {
        await proc;
      }).rejects.toThrow();
      expect(proc.killed).toBe(true);
      expect(proc.process!.signalCode).toBe('SIGTERM');
    });

    test('throws spawn errors when throwOnError=true', async () => {
      const proc = x('definitelyNonExistent', [], {throwOnError: true});
      try {
        await proc;
        expect.fail('Expected to throw');
      } catch (err) {
        expect.assert(err instanceof NonZeroExitError);
        expect(err.output?.stderr).toBe(
          '\'"definitelyNonExistent"\' is not recognized as an internal' +
            ' or external command,\r\noperable program or batch file.\r\n'
        );
        expect(err.output?.stdout).toBe('');
      }
    });

    test('kill terminates the process', async () => {
      // Somewhat filthy way of waiting for 2 seconds across cmd/ps
      const proc = x('ping', ['127.0.0.1', '-n', '2']);
      const result = proc.kill();
      expect(result).ok;
      expect(proc.killed).ok;
      expect(proc.aborted).toBe(false);
    });

    test('pipe correctly pipes output', async () => {
      const echoProc = x('node', ['-e', "console.log('foo')"]);
      const grepProc = echoProc.pipe('findstr', ['f']);
      const result = await grepProc;

      expect(result.stderr).toBe('');
      expect(result.stdout).toBe('foo\n');
      expect(result.exitCode).toBe(0);
      expect(echoProc.exitCode).toBe(0);
      expect(grepProc.exitCode).toBe(0);
    });

    test('signal can be used to abort execution', async () => {
      const controller = new AbortController();
      // Somewhat filthy way of waiting for 2 seconds across cmd/ps
      const proc = x('ping', ['127.0.0.1', '-n', '2'], {
        signal: controller.signal
      });
      controller.abort();
      const result = await proc;
      expect(proc.aborted).ok;
      expect(proc.killed).ok;
      expect(result.stderr).toBe('');
      expect(result.stdout).toBe('');
    });

    test('iterator receives errors as lines', async () => {
      const proc = x('nonexistentforsure');
      const lines: string[] = [];
      for await (const line of proc) {
        lines.push(line);
      }

      expect(lines).toEqual([
        '\'"nonexistentforsure"\' is not recognized as an internal or ' +
          'external command,',
        'operable program or batch file.'
      ]);
    });

    test('preserves leading ./ so cwd-local binary is run, not PATH lookup', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-relpath-'));
      try {
        const scriptPath = path.join(dir, 'mytool.cmd');
        fs.writeFileSync(scriptPath, '@echo local\r\n');

        const result = await x('./mytool.cmd', [], {
          nodeOptions: {cwd: dir}
        });

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('local\r\n');
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test('throws when throwOnError=true and process is killed by signal', async () => {
      const proc = x('node', ['-e', 'process.kill(process.pid, "SIGTERM")'], {
        throwOnError: true
      });
      try {
        await proc;
        expect.fail('Expected to throw');
      } catch (err) {
        expect.assert(err instanceof NonZeroExitError);
        expect(err.message).toBe(
          'The command `node -e "process.kill(process.pid, \\"SIGTERM\\")"` exited with a non-zero status (1)'
        );
        expect(err.signalCode).toBe(null);
      }
      expect(proc.exitCode).toBe(1);
      expect(proc.signalCode).toBe(null);
    });
  });

  describe('exec (windows) (sync)', () => {
    test('times out after defined timeout (ms)', () => {
      expect(() => {
        xSync('ping', ['127.0.0.1', '-n', '2'], {timeout: 100});
      }).toThrow();
    });

    test('iterator receives errors as lines', () => {
      const proc = xSync('nonexistentforsure');
      const lines: string[] = [];
      for (const line of proc) {
        lines.push(line);
      }

      expect(lines).toEqual([
        '\'"nonexistentforsure"\' is not recognized as an internal or ' +
          'external command,',
        'operable program or batch file.'
      ]);
    });

    test('preserves leading ./ so cwd-local binary is run, not PATH lookup', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-relpath-'));
      try {
        const scriptPath = path.join(dir, 'mytool.cmd');
        fs.writeFileSync(scriptPath, '@echo local\r\n');

        const result = xSync('./mytool.cmd', [], {
          nodeOptions: {cwd: dir}
        });

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('local\r\n');
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test('killed by signal throws when throwOnError=true', () => {
      try {
        xSync('node', ['-e', 'process.kill(process.pid, "SIGTERM")'], {
          throwOnError: true
        });
        expect.fail('Expected to throw');
      } catch (err) {
        expect(err instanceof NonZeroExitError).ok;
        expect((err as NonZeroExitError).message).toBe(
          'The command `node -e "process.kill(process.pid, \\"SIGTERM\\")"` exited with a non-zero status (1)'
        );
      }
    });
  });
}

if (!isWindows) {
  describe('exec (unix-like) (async)', () => {
    test('times out after defined timeout (ms)', async () => {
      const proc = x('sleep', ['0.2'], {timeout: 100});
      await expect(async () => {
        await proc;
      }).rejects.toThrow('The operation was aborted');
      expect(proc.killed).toBe(true);
      expect(proc.process!.signalCode).toBe('SIGTERM');
    });

    test('throws spawn errors', async () => {
      const proc = x('definitelyNonExistent');
      await expect(async () => {
        await proc;
      }).rejects.toThrow(
        process.versions.bun
          ? 'Executable not found in $PATH: "definitelyNonExistent"'
          : 'spawn definitelyNonExistent ENOENT'
      );
    });

    test('kill terminates the process', async () => {
      const proc = x('sleep', ['5']);
      const result = proc.kill();
      expect(result).ok;
      expect(proc.killed).ok;
      expect(proc.aborted).toBe(false);
    });

    test('pipe correctly pipes output', async () => {
      const echoProc = x('echo', ['foo\nbar']);
      const grepProc = echoProc.pipe('grep', ['foo']);
      const result = await grepProc;

      expect(result.stderr).toBe('');
      expect(result.stdout).toBe('foo\n');
      expect(result.exitCode).toBe(0);
      expect(echoProc.exitCode).toBe(0);
      expect(grepProc.exitCode).toBe(0);
    });

    test('signal can be used to abort execution', async () => {
      const controller = new AbortController();
      const proc = x('sleep', ['4'], {signal: controller.signal});
      controller.abort();
      const result = await proc;
      expect(proc.aborted).ok;
      expect(proc.killed).ok;
      expect(result.stderr).toBe('');
      expect(result.stdout).toBe('');
    });

    test('iterator receives errors', async () => {
      const proc = x('nonexistentforsure');
      await expect(async () => {
        for await (const line of proc) {
          line;
        }
      }).rejects.toThrow();
    });

    test('preserves leading ./ so cwd-local binary is run, not PATH lookup', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-relpath-'));
      try {
        const scriptPath = path.join(dir, 'mytool');
        fs.writeFileSync(scriptPath, '#!/bin/sh\necho local\n');
        fs.chmodSync(scriptPath, 0o755);

        const result = await x('./mytool', [], {
          nodeOptions: {cwd: dir, env: {PATH: '/usr/bin:/bin'}}
        });

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('local\n');
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test.skip('resolves when grandchild holds piped stdout open', async () => {
      const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'tinyexec-grandchild-')
      );
      const runnerScript = path.join(dir, 'runner.mjs');
      const distPath = JSON.stringify(path.join(distDir, 'main.mjs'));
      const fixturePath = JSON.stringify(path.join(fixturesDir, 'child.mjs'));

      fs.writeFileSync(
        runnerScript,
        `import { x } from ${distPath}
  const result = await x('node', [${fixturePath}])
  process.stdout.write(JSON.stringify({ stdout: result.stdout, exitCode: result.exitCode }))
  `
      );

      try {
        const proc = spawnSync('node', [runnerScript], {
          timeout: 10000,
          encoding: 'utf8',
          killSignal: 'SIGKILL',
          stdio: ['pipe', 'pipe', 'pipe']
        });

        expect(proc.signal).not.toBe('SIGKILL');
        expect(proc.status).toBe(0);
        const parsed = JSON.parse(proc.stdout.trim());
        expect(parsed.exitCode).toBe(0);
        expect(parsed.stdout).toBe('output\n');
      } finally {
        spawnSync('pkill', ['-f', 'grandchild.mjs']);
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test.skip('iterator completes when grandchild holds piped stdout open', async () => {
      const dir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'tinyexec-grandchild-')
      );
      const runnerScript = path.join(dir, 'runner.mjs');
      const distPath = JSON.stringify(path.join(distDir, 'main.mjs'));
      const fixturePath = JSON.stringify(
        path.join(fixturesDir, 'child_multiline.mjs')
      );

      fs.writeFileSync(
        runnerScript,
        `import { x } from ${distPath}
  const lines = []
  for await (const line of x('node', [${fixturePath}])) {
    lines.push(line)
  }
  process.stdout.write(JSON.stringify(lines))
  `
      );

      try {
        const proc = spawnSync('node', [runnerScript], {
          timeout: 10000,
          encoding: 'utf8',
          killSignal: 'SIGKILL',
          stdio: ['pipe', 'pipe', 'pipe']
        });

        expect(proc.signal).not.toBe('SIGKILL');
        expect(proc.status).toBe(0);
        const parsed = JSON.parse(proc.stdout.trim());
        expect(parsed).toEqual(['line1', 'line2']);
      } finally {
        spawnSync('pkill', ['-f', 'grandchild.mjs']);
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test('throws when throwOnError=true and process is killed by signal', async () => {
      const proc = x('node', ['-e', 'process.kill(process.pid, "SIGTERM")'], {
        throwOnError: true
      });
      try {
        await proc;
        expect.fail('Expected to throw');
      } catch (err) {
        expect.assert(err instanceof NonZeroExitError);
        expect(err.message).toBe(
          'The command `node -e "process.kill(process.pid, \\"SIGTERM\\")"` was killed by the signal SIGTERM'
        );
        expect(err.signalCode).toBe('SIGTERM');
      }
      expect(proc.exitCode).toBeUndefined();
      expect(proc.signalCode).toBe('SIGTERM');
    });
  });

  describe('exec (unix-like) (sync)', () => {
    test('times out after defined timeout (ms)', () => {
      expect(() => {
        xSync('sleep', ['0.2'], {timeout: 100});
      }).toThrow('spawnSync sleep ETIMEDOUT');
    });

    test('throws spawn errors', () => {
      expect(() => {
        xSync('definitelyNonExistent');
      }).toThrow(
        process.versions.bun
          ? 'Executable not found in $PATH: "definitelyNonExistent"'
          : 'spawnSync definitelyNonExistent ENOENT'
      );
    });

    test('iterator receives errors', () => {
      expect(() => {
        xSync('nonexistentforsure');
      }).toThrow();
    });

    test('preserves leading ./ so cwd-local binary is run, not PATH lookup', () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinyexec-relpath-'));
      try {
        const scriptPath = path.join(dir, 'mytool');
        fs.writeFileSync(scriptPath, '#!/bin/sh\necho local\n');
        fs.chmodSync(scriptPath, 0o755);

        const result = xSync('./mytool', [], {
          nodeOptions: {cwd: dir, env: {PATH: '/usr/bin:/bin'}}
        });

        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe('local\n');
      } finally {
        fs.rmSync(dir, {recursive: true, force: true});
      }
    });

    test('killed by signal throws when throwOnError=true', () => {
      try {
        xSync('node', ['-e', 'process.kill(process.pid, "SIGTERM")'], {
          throwOnError: true
        });
        expect.fail('Expected to throw');
      } catch (err) {
        expect(err instanceof NonZeroExitError).ok;
        expect((err as NonZeroExitError).message).toBe(
          'The command `node -e "process.kill(process.pid, \\"SIGTERM\\")"` was killed by the signal SIGTERM'
        );
      }
    });
  });
}
