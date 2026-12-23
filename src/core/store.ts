import type { NodeApis } from './node';

// The panel's remembered choices (destinations, history, recent imports, options). Never secrets: tokens live in the token store.
export interface KeyValueStore {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
  removeAll(prefix: string): void;
  // Something is kept under the key, but another program holds its file: what get answers for now is not it.
  locked?(key: string): boolean;
}

export function localStore(storage: Storage | undefined, prefix = 'bf.'): KeyValueStore {
  return {
    get<T>(key: string, fallback: T): T {
      try {
        const v = storage?.getItem(prefix + key);
        return v === null || v === undefined ? fallback : (JSON.parse(v) as T);
      } catch {
        return fallback;
      }
    },
    set(key: string, value: unknown) {
      try {
        storage?.setItem(prefix + key, JSON.stringify(value));
      } catch {
        // storage is a convenience; the panel works without it
      }
    },
    removeAll(start: string) {
      if (!storage) return;
      const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => !!k?.startsWith(prefix + start));
      keys.forEach((k) => storage.removeItem(k));
    },
  };
}

export function memoryStore(initial: Record<string, unknown> = {}): KeyValueStore {
  const values = new Map<string, string>(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    get<T>(key: string, fallback: T): T {
      const v = values.get(key);
      return v === undefined ? fallback : (JSON.parse(v) as T);
    },
    set(key: string, value: unknown) {
      values.set(key, JSON.stringify(value));
    },
    removeAll(start: string) {
      for (const k of [...values.keys()]) if (k.startsWith(start)) values.delete(k);
    },
  };
}

const TRY_AGAIN_MS = 1000;

// For what must outlast the browser storage, which sits in a Temp folder named after the After Effects version: a file for each key.
export function fileStore({ fs, path }: Pick<NodeApis, 'fs' | 'path'>, folder: string): KeyValueStore {
  const read = new Map<string, { value: unknown; stamp: string }>();
  const locked = new Set<string>();
  const unsaved = new Set<string>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  const fileOf = (key: string) => path.join(folder, encodeURIComponent(key) + '.json');
  const stampOf = (file: string) => {
    try {
      const { mtimeMs, size } = fs.statSync(file);
      return mtimeMs + ' ' + size;
    } catch {
      return '';
    }
  };
  const load = (key: string): unknown => {
    let text = 'null';
    try {
      text = fs.readFileSync(fileOf(key), 'utf8');
    } catch (err) {
      if (!['ENOENT', 'ENOTDIR'].includes((err as { code?: string }).code ?? '')) {
        locked.add(key);
        throw err;
      }
    }
    locked.delete(key);
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const save = () => {
    const failing = !!retry;
    clearTimeout(retry);
    retry = undefined;
    for (const key of unsaved)
      try {
        // ponytail: joined one level deep with what could not be read, enough for the drafts; numbers are not given while their file is locked.
        if (locked.has(key)) {
          const [kept, added] = [load(key), read.get(key)?.value];
          if (kept && added) read.set(key, { value: { ...kept, ...added }, stamp: '' });
        }
        fs.mkdirSync(folder, { recursive: true });
        const value = read.get(key)?.value ?? null;
        const temp = fileOf(key) + '.' + process.pid + '.part';
        const part = fs.openSync(temp, 'w');
        try {
          fs.writeFileSync(part, JSON.stringify(value));
          // Without this a power cut can leave an empty file under the final name.
          fs.fsyncSync(part);
        } finally {
          fs.closeSync(part);
        }
        const stamp = stampOf(temp);
        fs.renameSync(temp, fileOf(key));
        read.set(key, { value, stamp });
        unsaved.delete(key);
      } catch (err) {
        if (!failing) console.warn('records: ' + String(err));
      }
    if (unsaved.size) retry = setTimeout(save, TRY_AGAIN_MS);
  };
  return {
    locked: (key) => locked.has(key),
    get<T>(key: string, fallback: T): T {
      const known = read.get(key) as { value: T | null; stamp: string } | undefined;
      const stamp = stampOf(fileOf(key));
      // Another After Effects can have written the file since.
      if (known && (!stamp || stamp === known.stamp || unsaved.has(key))) return known.value ?? fallback;
      try {
        const value = load(key) as T | null;
        read.set(key, { value, stamp });
        return value ?? fallback;
      } catch {
        return known?.value ?? fallback;
      }
    },
    set(key: string, value: unknown) {
      read.set(key, { value, stamp: '' });
      unsaved.add(key);
      save();
    },
    removeAll(start: string) {
      for (const keys of [locked, unsaved, read]) for (const key of [...keys.keys()]) if (key.startsWith(start)) keys.delete(key);
      try {
        for (const name of fs.readdirSync(folder))
          if (name.startsWith(encodeURIComponent(start))) fs.rmSync(path.join(folder, name), { force: true });
      } catch {
        // nothing kept
      }
    },
  };
}
