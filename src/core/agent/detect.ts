import type { ChildProcess } from 'child_process';
import type { NodeApis } from '../node';

export type AgentId = 'codex' | 'claude' | 'gemini';

export interface AgentInfo {
  id: AgentId;
  name: string;
  plan: string;
  found: boolean;
  signedIn: boolean;
  installUrl: string;
  // The program the chat runs, when found.
  command: string | null;
  version?: string;
  // What signs the program in, run in a terminal.
  login: string[];
}

interface AgentSpec {
  id: AgentId;
  name: string;
  plan: string;
  command: string;
  // Asks the program whether it is signed in: it answers 0 when it is and prints no secret.
  status: string[];
  login: string[];
  installUrl: string;
}

const AGENTS: AgentSpec[] = [
  {
    id: 'claude',
    name: 'Claude',
    plan: 'uses your Claude plan',
    command: 'claude',
    status: ['auth', 'status'],
    login: ['auth', 'login'],
    installUrl: 'https://claude.ai/download',
  },
  {
    id: 'codex',
    name: 'ChatGPT',
    plan: 'uses your ChatGPT plan',
    command: 'codex',
    status: ['login', 'status'],
    login: ['login'],
    installUrl: 'https://chatgpt.com/download',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    plan: 'uses your Google plan',
    command: 'gemini',
    status: [],
    login: [],
    installUrl: 'https://github.com/google-gemini/gemini-cli',
  },
];

// The build replaces a literal `process.env` with an empty object, so the panel reads the running process's environment this way.
export const runtimeEnv = (): NodeJS.ProcessEnv => {
  const running = globalThis.process;
  return running.env;
};

// agentEnv is synchronous, so the login shell's environment is read when agents are first looked for, which comes before any run or model
// list, and again when the person checks for them, which finds a command line installed since. Startup files can start daemons each time.
let loginEnv: NodeJS.ProcessEnv = {};
let loginRead: Promise<void> | null = null;

// `env -0` ends each NAME=value with a NUL. Older macOS has no -0, and its `env` prints a NAME=value a line, where a line without a name
// carries on a value that held a line break.
function parseEnv(text: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  if (text.includes('\0')) {
    for (const entry of text.replace(/^\n/, '').split('\0')) {
      const at = entry.indexOf('=');
      if (at > 0) env[entry.slice(0, at)] = entry.slice(at + 1);
    }
  } else {
    let name = '';
    for (const line of text.replace(/^\n|\n$/g, '').split('\n')) {
      if (/^[^=\s]+=/.test(line)) {
        name = line.slice(0, line.indexOf('='));
        env[name] = line.slice(name.length + 1);
      } else if (name) env[name] += '\n' + line;
    }
  }
  for (const own of ['PWD', 'OLDPWD', 'SHLVL', '_', 'DISABLE_AUTO_UPDATE']) delete env[own];
  // `claude -p` bills an API key it is given without asking, where claude in a terminal asks first: the panel's chats use the person's plan.
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY']) delete env[key];
  return env;
}

// The environment the person's terminal has, which their login shell sets up (the PATH to Homebrew, nvm or Volta, a proxy, the agents' own
// settings), or null when the shell cannot say within ten seconds.
function readLoginEnv(node: Pick<NodeApis, 'childProcess' | 'os'>): Promise<NodeJS.ProcessEnv | null> {
  return new Promise((resolve) => {
    const mark = '__BLITFRAME_ENV__';
    let out = '';
    let settled = false;
    let child: ChildProcess | undefined;
    const done = (env: NodeJS.ProcessEnv | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(env);
    };
    const timer = setTimeout(() => {
      try {
        // An interactive shell ignores SIGTERM, and whatever its startup files wait on is in its process group.
        if (child?.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // It has just ended.
      }
      done(null);
    }, 10_000);
    try {
      const shell = runtimeEnv().SHELL || node.os.userInfo().shell || '/bin/zsh';
      const command = 'echo ' + mark + '; /usr/bin/env -0 || /usr/bin/env; echo ' + mark;
      // tcsh refuses -l beside any other option, and PowerShell wants -Login first and its options spelled out.
      const args = /csh$/.test(shell) ? ['-ic', command] : /pwsh$/.test(shell) ? ['-Login', '-Command', command] : ['-ilc', command];
      child = node.childProcess.spawn(shell, args, {
        // Without a session of its own, an interactive shell takes over the terminal After Effects was started from.
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        // Oh My Zsh would otherwise stop to ask about updating.
        env: { ...runtimeEnv(), DISABLE_AUTO_UPDATE: 'true' },
      });
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (d: string) => {
        if (settled) return;
        out += d;
        const parts = out.split(mark);
        if (parts.length > 2) done(parseEnv(parts[1]));
      });
      child.on('error', () => done(null));
      child.on('close', () => done(null));
    } catch {
      done(null);
    }
  });
}

// After Effects started from the macOS Dock gets launchd's environment, without what the person's shell sets up for these command lines,
// and they need node too: the login shell's environment comes first, then the usual folders in case the shell could not say.
export function agentEnv(node: Pick<NodeApis, 'os' | 'path'>): NodeJS.ProcessEnv {
  const env = runtimeEnv();
  // Python on Windows otherwise reads and writes the code page, which garbles a data.json's • and accents.
  if (node.os.platform() === 'win32') return relayOffProxy({ ...env, PYTHONUTF8: '1' });
  const home = node.os.homedir();
  const dirs = [
    ...(loginEnv.PATH ?? '').split(':'),
    ...(env.PATH ?? '').split(':'),
    node.path.join(home, '.local/bin'),
    node.path.join(home, '.claude/local'),
    node.path.join(home, '.npm-global/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return relayOffProxy({ ...env, ...loginEnv, PATH: [...new Set(dirs.filter((d) => d.startsWith('/')))].join(':') });
}

// A proxy the person set must not carry the agents' calls to Blitframe's relay on this computer. Windows names are case-insensitive, so an
// existing list keeps its spelling. Without a proxy variable nothing changes: Python reads the system's proxy only while no *_proxy is set,
// and reads a * as every address only when it stands alone.
function relayOffProxy(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const names = Object.keys(env);
  if (!names.some((k) => /^(https?|all)_proxy$/i.test(k) && env[k])) return env;
  const lists = names.filter((k) => /^no_proxy$/i.test(k));
  for (const name of lists.length ? lists : ['NO_PROXY', 'no_proxy'])
    if (env[name] !== '*') env[name] = [env[name], '127.0.0.1', 'localhost'].filter(Boolean).join(',');
  return env;
}

// Read here and not from `where`, which prints in the console's code page and so garbles a user folder such as C:\Users\Jürgen.
function onPath(node: Pick<NodeApis, 'os' | 'fs' | 'path'>, command: string): string {
  const env = agentEnv(node);
  const path = Object.entries(env).find(([k]) => k.toLowerCase() === 'path')?.[1] ?? '';
  return path
    .split(';')
    .filter(Boolean)
    .flatMap((dir) => ['.exe', '.cmd'].map((ext) => node.path.join(dir, command + ext)))
    .filter((file) => node.fs.existsSync(file))
    .join('\n');
}

function run(node: Pick<NodeApis, 'childProcess' | 'os' | 'path'>, file: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      node.childProcess.execFile(file, args, { timeout: 10000, windowsHide: true, env: agentEnv(node) }, (err, stdout) =>
        resolve(err ? null : String(stdout)),
      );
    } catch {
      resolve(null);
    }
  });
}

const versionOf = (text: string | null) => (text?.match(/(\d+)\.(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
const newer = (a: number[], b: number[]) => {
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at] > (b[at] ?? -1);
};

function subfolders(node: Pick<NodeApis, 'fs' | 'path'>, dir: string): string[] {
  try {
    return node.fs.readdirSync(dir).map((name) => node.path.join(dir, name));
  } catch {
    return [];
  }
}

// The Claude and ChatGPT desktop apps carry their own copy of the agent, off the PATH, in a folder that changes with each update.
async function bundled(node: Pick<NodeApis, 'childProcess' | 'os' | 'fs' | 'path'>, command: string): Promise<string[]> {
  const windows = node.os.platform() === 'win32';
  const env = runtimeEnv();
  const home = node.os.homedir();
  if (command === 'claude') {
    const roots = windows
      ? [
          node.path.join(env.APPDATA ?? node.path.join(home, 'AppData/Roaming'), 'Claude/claude-code'),
          node.path.join(
            env.LOCALAPPDATA ?? node.path.join(home, 'AppData/Local'),
            'Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude/claude-code',
          ),
        ]
      : [node.path.join(home, 'Library/Application Support/Claude/claude-code')];
    const file = windows ? 'claude.exe' : 'claude.app/Contents/MacOS/claude';
    return roots.flatMap((root) => subfolders(node, root).flatMap((v) => [v, ...subfolders(node, v)].map((d) => node.path.join(d, file))));
  }
  if (command === 'codex') {
    if (!windows) return ['/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', '/Applications/Codex.app/Contents/Resources/codex'];
    // The Store app's folder cannot be listed; Windows names it.
    const folder = await run(node, 'powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage OpenAI.Codex).InstallLocation']);
    return folder?.trim() ? [node.path.join(folder.trim(), 'app/resources/codex.exe')] : [];
  }
  return [];
}

// Every copy of the command on the PATH or in a desktop app, the newest first wins: a computer can hold an app's bundled copy next to a newer npm install.
// The panel starts programs without a shell, so an npm .cmd shim counts through the program it wraps.
async function findCommand(
  node: Pick<NodeApis, 'childProcess' | 'os' | 'fs' | 'path'>,
  command: string,
): Promise<{ found: boolean; command: string | null; version?: string }> {
  const windows = node.os.platform() === 'win32';
  const listed = windows ? onPath(node, command) : await run(node, 'which', ['-a', command]);
  const candidates = (listed ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((file) => {
      if (!windows) {
        // fnm gives each shell a folder of its own on the PATH, a link to the same Node.js, and a check for agents can start a new shell.
        try {
          return node.path.join(node.fs.realpathSync(node.path.dirname(file)), node.path.basename(file));
        } catch {
          return file;
        }
      }
      if (/\.exe$/i.test(file)) return file;
      if (command === 'codex' && /\.cmd$/i.test(file))
        return node.path.join(
          node.path.dirname(file),
          'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
        );
      return '';
    })
    .concat(await bundled(node, command))
    .filter((file) => file && node.fs.existsSync(file));
  let best: string | null = null;
  let bestVersion: number[] = [];
  for (const file of new Set(candidates)) {
    const version = versionOf(await run(node, file, ['--version']));
    if (!version.length) continue;
    if (!best || newer(version, bestVersion)) {
      best = file;
      bestVersion = version;
    }
  }
  return { found: !!listed?.trim() || candidates.length > 0, command: best, version: bestVersion.join('.') };
}

// The AI agents a person can chat with in the Blitframe tab: whether each command line is installed and signed in on this computer.
export async function detectAgents(node: Pick<NodeApis, 'childProcess' | 'os' | 'fs' | 'path'>, fresh = false): Promise<AgentInfo[]> {
  if (node.os.platform() !== 'win32') {
    if (fresh || !loginRead)
      loginRead = readLoginEnv(node).then((env) => {
        if (env) loginEnv = env;
      });
    await loginRead;
  }
  return Promise.all(
    AGENTS.map(async (a) => {
      const { found, command, version } = await findCommand(node, a.command);
      const signedIn = !!command && a.status.length > 0 && (await run(node, command, a.status)) !== null;
      return { id: a.id, name: a.name, plan: a.plan, found, signedIn, version, installUrl: a.installUrl, command, login: a.login };
    }),
  );
}
