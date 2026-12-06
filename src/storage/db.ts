/** The app's IndexedDB database: saved footpaths, elevations and the routes library. */
const DB_NAME = 'gpxfixer';
const DB_VERSION = 3;
export type StoreName = 'pathTiles' | 'elevation' | 'routes' | 'handles';
const STORES: StoreName[] = ['pathTiles', 'elevation', 'routes', 'handles'];

let dbp: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = () => {
      for (const s of STORES) if (!open.result.objectStoreNames.contains(s)) open.result.createObjectStore(s);
    };
    open.onsuccess = () => {
      // Another tab with a newer version wants the database: let it.
      open.result.onversionchange = () => open.result.close();
      resolve(open.result);
    };
    open.onerror = () => reject(open.error);
  });
  return dbp;
}

export function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** A simple key → value store. */
export interface KV<T> {
  get(key: string): Promise<T | undefined>;
  getMany(keys: readonly string[]): Promise<(T | undefined)[]>;
  put(key: string, value: T): Promise<void>;
  putMany(entries: readonly [string, T][]): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  entries(): Promise<[string, T][]>;
}

export class MemoryKV<T> implements KV<T> {
  readonly map = new Map<string, T>();
  async get(key: string) {
    return this.map.get(key);
  }
  async getMany(keys: readonly string[]) {
    return keys.map((k) => this.map.get(k));
  }
  async put(key: string, value: T) {
    this.map.set(key, value);
  }
  async putMany(entries: readonly [string, T][]) {
    for (const [k, v] of entries) this.map.set(k, v);
  }
  async delete(key: string) {
    this.map.delete(key);
  }
  async clear() {
    this.map.clear();
  }
  async entries() {
    return [...this.map.entries()];
  }
}

export class IdbKV<T> implements KV<T> {
  constructor(private readonly name: StoreName) {}

  private async tx(mode: IDBTransactionMode): Promise<{ s: IDBObjectStore; done: Promise<void> }> {
    const t = (await openDb()).transaction(this.name, mode);
    const done = new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = t.onabort = () => reject(t.error);
    });
    return { s: t.objectStore(this.name), done };
  }

  async get(key: string) {
    return req<T | undefined>((await this.tx('readonly')).s.get(key));
  }
  async getMany(keys: readonly string[]) {
    const { s } = await this.tx('readonly');
    return Promise.all(keys.map((k) => req<T | undefined>(s.get(k))));
  }
  async put(key: string, value: T) {
    const { s, done } = await this.tx('readwrite');
    s.put(value, key);
    await done;
  }
  async putMany(entries: readonly [string, T][]) {
    const { s, done } = await this.tx('readwrite');
    for (const [k, v] of entries) s.put(v, k);
    await done;
  }
  async delete(key: string) {
    const { s, done } = await this.tx('readwrite');
    s.delete(key);
    await done;
  }
  async clear() {
    const { s, done } = await this.tx('readwrite');
    s.clear();
    await done;
  }
  async entries() {
    const { s } = await this.tx('readonly');
    const [keys, values] = await Promise.all([req(s.getAllKeys()), req(s.getAll())]);
    return keys.map((k, i) => [String(k), values[i] as T] as [string, T]);
  }
}

/** IndexedDB when the browser allows it, otherwise memory (tests, some private modes). */
export function kv<T>(name: StoreName): KV<T> {
  try {
    if (typeof indexedDB !== 'undefined') return new IdbKV<T>(name);
  } catch {
    /* fall through */
  }
  return new MemoryKV<T>();
}
