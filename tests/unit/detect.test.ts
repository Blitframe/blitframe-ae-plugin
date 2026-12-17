import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentEnv, detectAgents } from '../../src/core/agent/detect';
import type { NodeApis } from '../../src/core/node';
import { alive, node as real, tempDir } from './support';

// A computer with only the Claude desktop app: no `claude` on the PATH, the app's own copy in its data folder.
function desktopOnly(signedIn: boolean, platform: 'win32' | 'darwin' = 'win32') {
  const mac = platform === 'darwin';
  const p = mac ? path.posix : path.win32;
  const root = mac ? '/Users/p/Library/Application Support/Claude/claude-code' : p.join('C:/Users/p/AppData/Roaming', 'Claude/claude-code');
  const bundled = p.join(root, '2.1.341/e781a361fa48', mac ? 'claude.app/Contents/MacOS/claude' : 'claude.exe');
  const folders: Record<string, string[]> = { [root]: ['2.1.341'], [p.join(root, '2.1.341')]: ['e781a361fa48'] };
  const node = {
    os: { platform: () => platform, homedir: () => (mac ? '/Users/p' : 'C:/Users/p'), userInfo: () => ({ shell: '/bin/zsh' }) },
    path: p,
    fs: {
      existsSync: (f: string) => f === bundled,
      readdirSync: (d: string) => {
        if (!folders[d]) throw new Error('ENOENT');
        return folders[d];
      },
    },
    childProcess: {
      spawn: () => {
        throw new Error('no shell');
      },
      execFile: (file: string, args: string[], _o: unknown, cb: (e: Error | null, out: string) => void) => {
        if (file === bundled && args[0] === '--version') return cb(null, '2.1.341 (Claude Code)');
        if (file === bundled && args.join(' ') === 'auth status') return cb(signedIn ? null : new Error('exit 1'), '{}');
        cb(new Error('not found'), '');
      },
    },
  } as unknown as NodeApis;
  return { node, bundled };
}

describe('agent detection', () => {
  it.each(['win32', 'darwin'] as const)("finds the Claude desktop app's own copy on %s when no command line is installed", async (platform) => {
    process.env.APPDATA = 'C:/Users/p/AppData/Roaming';
    const { node, bundled } = desktopOnly(true, platform);
    const claude = (await detectAgents(node)).find((a) => a.id === 'claude')!;
    expect(claude).toMatchObject({ found: true, signedIn: true, command: bundled });
    const signedOut = (await detectAgents(desktopOnly(false, platform).node)).find((a) => a.id === 'claude')!;
    expect(signedOut).toMatchObject({ found: true, signedIn: false, command: bundled, login: ['auth', 'login'] });
  });
});
it('prefers the newer executable regardless of whether it ships with the desktop app', async () => {
  const saved = process.env.PATH;
  try {
    process.env.PATH = 'C:\\Programs';
    const node = {
      os: { platform: () => 'win32', homedir: () => 'C:/Users/p' },
      path: path.win32,
      fs: { existsSync: (name: string) => name.endsWith('.exe'), readdirSync: (name: string) => (name.endsWith('claude-code') ? ['v1'] : []) },
      childProcess: {
        execFile: (file: string, args: string[], _options: unknown, cb: (err: Error | null, out: string) => void) => {
          if (file === 'powershell.exe') return cb(null, 'C:\\Desktop');
          if (args[0] !== '--version') return cb(null, '');
          const standalone = file.startsWith('C:\\Programs');
          cb(null, file.endsWith('claude.exe') ? (standalone ? '2.1.99' : '2.1.101') : standalone ? '0.180.1' : '0.170.8');
        },
      },
    } as unknown as NodeApis;
    const agents = await detectAgents(node);
    expect(agents.find((a) => a.id === 'claude')?.version).toBe('2.1.101');
    expect(agents.find((a) => a.id === 'codex')?.version).toBe('0.180.1');
  } finally {
    process.env.PATH = saved;
  }
});

it('finds the copy of Codex that the ChatGPT app carries on a Mac', async () => {
  const codex = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
  const node = {
    os: { platform: () => 'darwin', homedir: () => '/Users/p', userInfo: () => ({ shell: '/bin/zsh' }) },
    path: path.posix,
    fs: {
      existsSync: (f: string) => f === codex,
      readdirSync: () => {
        throw new Error('ENOENT');
      },
    },
    childProcess: {
      spawn: () => {
        throw new Error('no shell');
      },
      execFile: (file: string, args: string[], _o: unknown, cb: (e: Error | null, out: string) => void) =>
        file === codex ? cb(null, args[0] === '--version' ? 'codex-cli 0.178.0-alpha.5' : '') : cb(new Error('not found'), ''),
    },
  } as unknown as NodeApis;
  const agent = (await detectAgents(node)).find((a) => a.id === 'codex');
  expect(agent).toMatchObject({ found: true, signedIn: true, command: codex, version: '0.178.0' });
});

// A Mac where Claude Code came from npm under nvm: only the login shell, which prints its own greeting first, puts it on the PATH.
function macWithShell(output: () => string, pid?: number) {
  const nvm = '/Users/p/.nvm/versions/node/v22.12.0/bin';
  const claude = nvm + '/claude';
  const real = (dir: string) => (dir.includes('fnm_multishells') ? nvm : dir);
  const node = {
    os: { platform: () => 'darwin', homedir: () => '/Users/p', userInfo: () => ({ shell: '/bin/zsh' }) },
    path: path.posix,
    fs: {
      existsSync: (f: string) => f === claude,
      realpathSync: real,
      readdirSync: () => {
        throw new Error('ENOENT');
      },
    },
    childProcess: {
      spawn: (_shell: string, args: string[]) => {
        const mark = /^echo (\S+);/.exec(args[args.length - 1])![1];
        const child = Object.assign(new EventEmitter(), {
          pid,
          stdout: Object.assign(new EventEmitter(), { setEncoding: () => undefined }),
        });
        const text = output();
        if (text)
          setTimeout(() => {
            child.stdout.emit('data', 'Last login: Mon Dec 14 on ttys000\n' + mark + '\n' + text);
            child.stdout.emit('data', mark + '\n');
            child.emit('close', 0);
          });
        return child;
      },
      execFile: (file: string, args: string[], options: { env: NodeJS.ProcessEnv }, cb: (e: Error | null, out: string) => void) => {
        if (file === 'which') {
          const dir = options.env.PATH!.split(':').find((d) => real(d) === nvm);
          return dir && args[1] === 'claude' ? cb(null, dir + '/claude\n') : cb(new Error('exit 1'), '');
        }
        if (file === claude && args[0] === '--version') return cb(null, '2.1.400 (Claude Code)');
        if (file === claude && args.join(' ') === 'auth status') return cb(null, '{}');
        cb(new Error('not found'), '');
      },
    },
  } as unknown as NodeApis;
  return { node, nvm, claude };
}

it("finds a command line on the login shell's PATH, as nvm installs one on macOS, and the shell's own settings", async () => {
  let shellPath = '/usr/bin:/bin';
  const { node, nvm, claude } = macWithShell(
    () =>
      'PATH=' +
      shellPath +
      '\nCODEX_HOME=/Users/p/.config/codex\nNOTE=one\ntwo\nHTTPS_PROXY=http://proxy.corp:3128\nNO_PROXY=corp.example\nANTHROPIC_API_KEY=sk-ant-shell\n',
  );
  expect((await detectAgents(node, true)).find((a) => a.id === 'claude')?.found).toBe(false);
  shellPath = nvm + ':/usr/bin:/bin';
  const claudeAgent = (await detectAgents(node, true)).find((a) => a.id === 'claude');
  expect(claudeAgent).toMatchObject({ found: true, signedIn: true, command: claude, version: '2.1.400' });
  const env = agentEnv(node);
  expect(env).toMatchObject({ CODEX_HOME: '/Users/p/.config/codex', NOTE: 'one\ntwo', NO_PROXY: 'corp.example,127.0.0.1,localhost' });
  expect(env.ANTHROPIC_API_KEY).toBe(process.env.ANTHROPIC_API_KEY);
  expect(env.PATH!.split(':')[0]).toBe(nvm);
});

it('keeps one command while fnm gives each new shell a folder of its own', async () => {
  let shell = 0;
  const { node, claude } = macWithShell(() => 'PATH=/Users/p/.local/state/fnm_multishells/' + ++shell + '_1765/bin:/usr/bin\n');
  expect((await detectAgents(node, true)).find((a) => a.id === 'claude')?.command).toBe(claude);
  expect((await detectAgents(node, true)).find((a) => a.id === 'claude')?.command).toBe(claude);
});

it('reads the login shell once, and again when the person checks for agents', async () => {
  let reads = 0;
  const { node } = macWithShell(() => (reads++, 'PATH=/usr/bin\n'));
  await detectAgents(node, true);
  await detectAgents(node);
  await detectAgents(node);
  expect(reads).toBe(1);
  await detectAgents(node, true);
  expect(reads).toBe(2);
});

it('takes a value that holds lines whole, as env -0 prints it', async () => {
  const { node } = macWithShell(() => 'PATH=/usr/bin\0NOTE=A=1\nB=2\0');
  await detectAgents(node, true);
  expect(agentEnv(node).NOTE).toBe('A=1\nB=2');
  expect(agentEnv(node).B).toBe(process.env.B);
});

it('keeps the relay off a proxy without undoing a NO_PROXY of *', async () => {
  const { node } = macWithShell(() => 'PATH=/usr/bin\nHTTPS_PROXY=http://proxy.corp:3128\nNO_PROXY=*\n');
  await detectAgents(node, true);
  expect(agentEnv(node).NO_PROXY).toBe('*');
});

it('leaves the proxy settings alone when no proxy is set, so tools still find the system one', async () => {
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) vi.stubEnv(name, '');
  try {
    const { node } = macWithShell(() => 'PATH=/usr/bin\n');
    await detectAgents(node, true);
    expect(agentEnv(node).NO_PROXY).toBe(process.env.NO_PROXY);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('ends a login shell that stops answering, with whatever it started, and keeps what the shell said last', async () => {
  let answers = true;
  const { node, nvm, claude } = macWithShell(() => (answers ? 'PATH=' + nvm + ':/usr/bin\n' : ''), 4321);
  await detectAgents(node, true);
  answers = false;
  vi.useFakeTimers();
  const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
  try {
    const agents = detectAgents(node, true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kill).toHaveBeenCalledWith(-4321, 'SIGKILL');
    expect((await agents).find((a) => a.id === 'claude')).toMatchObject({ found: true, command: claude });
  } finally {
    kill.mockRestore();
    vi.useRealTimers();
  }
});

describe.runIf(process.platform !== 'win32' && fs.existsSync('/bin/zsh'))('agent detection with a real login shell', () => {
  const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL, ZDOTDIR: process.env.ZDOTDIR };
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const home = (zshrc: (home: string) => string) => {
    const dir = fs.realpathSync(tempDir());
    fs.writeFileSync(path.join(dir, '.zshrc'), zshrc(dir));
    process.env.HOME = dir;
    process.env.SHELL = '/bin/zsh';
    delete process.env.ZDOTDIR;
    return dir;
  };

  it("finds a command line that only the shell's startup files put on the PATH, and takes the shell's settings", async () => {
    const dir = home((h) => `export PATH="${h}/nvm/bin:$PATH"\nexport CODEX_HOME="${h}/codex"\nexport ANTHROPIC_API_KEY=sk-ant-shell\n`);
    fs.mkdirSync(path.join(dir, 'nvm/bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'nvm/bin/claude'), '#!/bin/sh\necho "99.0.0 (Claude Code)"\n', { mode: 0o755 });
    const claude = (await detectAgents(real, true)).find((a) => a.id === 'claude');
    expect(claude).toMatchObject({ found: true, signedIn: true, version: '99.0.0', command: path.join(dir, 'nvm/bin/claude') });
    expect(agentEnv(real).CODEX_HOME).toBe(dir + '/codex');
    expect(agentEnv(real).ANTHROPIC_API_KEY).not.toBe('sk-ant-shell');
  });

  it('ends a login shell that hangs, with what its startup files started', async () => {
    const dir = home((h) => `/bin/sh -c 'echo $$ > "${h}/sleep.pid"; exec /bin/sleep 61'\n`);
    const started = Date.now();
    await detectAgents(real, true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(10_000);
    const sleep = Number(fs.readFileSync(path.join(dir, 'sleep.pid'), 'utf8'));
    await expect.poll(() => alive(sleep), { timeout: 5_000 }).toBe(false);
  }, 30_000);
});
