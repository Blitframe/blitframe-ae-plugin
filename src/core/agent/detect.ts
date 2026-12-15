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
const runtimeEnv = (): NodeJS.ProcessEnv => {
  const running = globalThis.process;
  return running.env;
};

// After Effects started from the macOS Dock gets a PATH without the folders these command lines install to, and they need node too.
export function agentEnv(node: Pick<NodeApis, 'os' | 'path'>): NodeJS.ProcessEnv {
  const env = runtimeEnv();
  // Python on Windows otherwise reads and writes the code page, which garbles a data.json's • and accents.
  if (node.os.platform() === 'win32') return { ...env, PYTHONUTF8: '1' };
  const now = env.PATH ?? '';
  const home = node.os.homedir();
  const extra = [
    node.path.join(home, '.local/bin'),
    node.path.join(home, '.claude/local'),
    node.path.join(home, '.npm-global/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  return { ...env, PATH: [...now.split(':').filter(Boolean), ...extra.filter((d) => !now.split(':').includes(d))].join(':') };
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
    const file = windows ? 'claude.exe' : 'claude';
    return roots.flatMap((root) => subfolders(node, root).flatMap((v) => [v, ...subfolders(node, v)].map((d) => node.path.join(d, file))));
  }
  if (command === 'codex') {
    if (!windows) return ['/Applications/ChatGPT.app/Contents/Resources/codex', '/Applications/Codex.app/Contents/Resources/codex'];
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
      if (!windows || /\.exe$/i.test(file)) return file;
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
export async function detectAgents(node: Pick<NodeApis, 'childProcess' | 'os' | 'fs' | 'path'>): Promise<AgentInfo[]> {
  return Promise.all(
    AGENTS.map(async (a) => {
      const { found, command, version } = await findCommand(node, a.command);
      const signedIn = !!command && a.status.length > 0 && (await run(node, command, a.status)) !== null;
      return { id: a.id, name: a.name, plan: a.plan, found, signedIn, version, installUrl: a.installUrl, command, login: a.login };
    }),
  );
}
