import type { NodeApis } from '../node';

// Where the connection is kept between sessions. On Windows the operating system encrypts it for the current user (DPAPI), through
// PowerShell, with the secret on standard input and never on a command line. On macOS it is encrypted with a random key kept in the
// user's Keychain, which `security` stores the same way, from standard input. Anything else keeps it in memory for the session only:
// nothing is ever written unprotected. This guards against other users and a copied disk, not against a program running as the same
// user, which no desktop app that stays signed in can.

export interface SecretStore {
  readonly persistent: boolean;
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  clear(): Promise<void>;
}

export function memorySecretStore(): SecretStore {
  let value: string | null = null;
  return {
    persistent: false,
    read: async () => value,
    write: async (v) => {
      value = v;
    },
    clear: async () => {
      value = null;
    },
  };
}

const ENTROPY = 'Blitframe for After Effects';

// Keep an installed panel's tokens, disconnect marker and locks together across After Effects versions.
export function connectionFolder(node: Pick<NodeApis, 'fs' | 'path'>, appData: string): string {
  const current = node.path.join(appData, 'Blitframe', ENTROPY);
  const previous = node.path.join(appData, 'CodeArtworks', ENTROPY);
  return node.fs.existsSync(current) || !node.fs.existsSync(previous) ? current : previous;
}

function powershell(node: Pick<NodeApis, 'childProcess'>, script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = node.childProcess.spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const out: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(Buffer.concat(out).toString('utf8').trim()) : reject(new Error('PowerShell exited with ' + code)),
    );
    child.stdin.end(input, 'utf8');
  });
}

const PROTECT =
  "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
  '$in=[Console]::In.ReadToEnd();' +
  "$e=[Text.Encoding]::UTF8.GetBytes('" +
  ENTROPY +
  "');" +
  '$b=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($in),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
  '[Console]::Out.Write([Convert]::ToBase64String($b))';

const UNPROTECT =
  "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
  '$in=[Console]::In.ReadToEnd().Trim();' +
  "$e=[Text.Encoding]::UTF8.GetBytes('" +
  ENTROPY +
  "');" +
  '$b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($in),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);' +
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))';

function sealedFileStore(
  node: Pick<NodeApis, 'fs' | 'path'>,
  file: string,
  seal: (value: string) => Promise<string>,
  unseal: (sealed: string) => Promise<string | null>,
): SecretStore {
  return {
    persistent: true,
    async read() {
      if (!node.fs.existsSync(file)) return null;
      const sealed = node.fs.readFileSync(file, 'utf8');
      try {
        return await unseal(sealed);
      } catch {
        // Sealed for another user or machine, or damaged: it can never be read here, so it goes.
        node.fs.rmSync(file, { force: true });
        return null;
      }
    },
    async write(value) {
      const sealed = await seal(value);
      node.fs.mkdirSync(node.path.dirname(file), { recursive: true });
      const temp = file + '.' + process.pid + '.tmp';
      node.fs.writeFileSync(temp, sealed, { encoding: 'utf8', mode: 0o600 });
      node.fs.renameSync(temp, file);
    },
    async clear() {
      node.fs.rmSync(file, { force: true });
    },
  };
}

export function windowsSecretStore(node: Pick<NodeApis, 'childProcess' | 'fs' | 'path'>, file: string): SecretStore {
  return sealedFileStore(
    node,
    file,
    (value) => powershell(node, PROTECT, value),
    (sealed) => powershell(node, UNPROTECT, sealed),
  );
}

const KEYCHAIN_ACCOUNT = 'connection key';

function security(node: Pick<NodeApis, 'childProcess'>, args: string[], input = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    // A locked Keychain asks for its password and waits; the panel does not start until this returns.
    const child = node.childProcess.execFile('/usr/bin/security', args, { timeout: 30_000 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout).trim()),
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

// `security` reads the key back without asking, because the Keychain item is its own.
async function keychainKey(node: Pick<NodeApis, 'childProcess' | 'crypto'>): Promise<Buffer> {
  const find = async () => {
    const key = Buffer.from(await security(node, ['find-generic-password', '-s', ENTROPY, '-a', KEYCHAIN_ACCOUNT, '-w']), 'base64');
    if (key.length !== 32) throw new Error('The Keychain holds another key.');
    return key;
  };
  try {
    return await find();
  } catch (err) {
    // 44 means there is no key yet. A locked or refused Keychain is no reason to replace the key the saved connection needs.
    if ((err as { code?: unknown }).code !== 44) throw err;
  }
  const key = node.crypto.randomBytes(32);
  try {
    await security(node, ['-i'], "add-generic-password -s '" + ENTROPY + "' -a '" + KEYCHAIN_ACCOUNT + "' -w " + key.toString('base64') + '\n');
    return key;
  } catch {
    // Another After Effects added it first.
    return find();
  }
}

// The key is read once: a locked Keychain would otherwise hold every refresh, and the lock with it. A file this key cannot open sends it back
// to the Keychain, where another After Effects may have replaced the key.
function keychainSecretStore(node: Pick<NodeApis, 'childProcess' | 'crypto' | 'fs' | 'path'>, file: string, key: Buffer): SecretStore {
  const open = (sealed: string, using: Buffer) => {
    const bytes = Buffer.from(sealed, 'base64');
    const decipher = node.crypto.createDecipheriv('aes-256-gcm', using, bytes.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  };
  return sealedFileStore(
    node,
    file,
    async (value) => {
      const iv = node.crypto.randomBytes(12);
      const cipher = node.crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
    },
    async (sealed) => {
      try {
        return open(sealed, key);
      } catch (err) {
        const latest = await keychainKey(node).catch(() => null);
        // The file may well be good once the Keychain answers.
        if (!latest) return null;
        if (latest.equals(key)) throw err;
        key = latest;
        return open(sealed, key);
      }
    },
  );
}

// Falls back to memory when the encryption is unavailable (PowerShell blocked by policy or a locked Keychain, say), rather than writing
// anything in the clear.
export async function chooseSecretStore(node: Pick<NodeApis, 'childProcess' | 'crypto' | 'fs' | 'path' | 'os'>, file: string): Promise<SecretStore> {
  try {
    if (node.os.platform() === 'darwin') return keychainSecretStore(node, file, await keychainKey(node));
    if (node.os.platform() !== 'win32') return memorySecretStore();
    const probe = await powershell(node, PROTECT, 'probe');
    if (!probe) return memorySecretStore();
    return windowsSecretStore(node, file);
  } catch {
    return memorySecretStore();
  }
}
