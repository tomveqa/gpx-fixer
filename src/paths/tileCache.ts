import type { PathWay } from './overpass';

export interface CachedTile {
  ways: PathWay[];
  /** ms since epoch */
  fetchedAt: number;
}

export interface CacheStats {
  tiles: number;
  /** fetchedAt of the oldest tile, or null when empty */
  oldest: number | null;
}

/** Where downloaded footpath tiles are kept between visits. */
export interface TileCache {
  get(key: string): Promise<CachedTile | undefined>;
  put(key: string, tile: CachedTile): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  stats(): Promise<CacheStats>;
}

export class MemoryTileCache implements TileCache {
  private map = new Map<string, CachedTile>();

  async get(key: string) {
    return this.map.get(key);
  }
  async put(key: string, tile: CachedTile) {
    this.map.set(key, tile);
  }
  async delete(key: string) {
    this.map.delete(key);
  }
  async clear() {
    this.map.clear();
  }
  async stats(): Promise<CacheStats> {
    let oldest: number | null = null;
    for (const t of this.map.values()) oldest = oldest === null ? t.fetchedAt : Math.min(oldest, t.fetchedAt);
    return { tiles: this.map.size, oldest };
  }
}

const DB_NAME = 'gpxfixer';
const STORE = 'pathTiles';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Footpath tiles saved in the browser's IndexedDB, so they load instantly next time. */
export class IdbTileCache implements TileCache {
  private db: Promise<IDBDatabase>;

  constructor() {
    this.db = new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.db).transaction(STORE, mode).objectStore(STORE);
  }

  async get(key: string) {
    return req<CachedTile | undefined>((await this.store('readonly')).get(key));
  }
  async put(key: string, tile: CachedTile) {
    await req((await this.store('readwrite')).put(tile, key));
  }
  async delete(key: string) {
    await req((await this.store('readwrite')).delete(key));
  }
  async clear() {
    await req((await this.store('readwrite')).clear());
  }
  async stats(): Promise<CacheStats> {
    const s = await this.store('readonly');
    const tiles = await req(s.count());
    let oldest: number | null = null;
    await new Promise<void>((resolve, reject) => {
      const cur = s.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return resolve();
        const t = (c.value as CachedTile).fetchedAt;
        oldest = oldest === null ? t : Math.min(oldest, t);
        c.continue();
      };
      cur.onerror = () => reject(cur.error);
    });
    return { tiles, oldest };
  }
}

/** IndexedDB when available (browsers), otherwise memory (tests, private modes that block it). */
export function defaultTileCache(): TileCache {
  try {
    if (typeof indexedDB !== 'undefined') return new IdbTileCache();
  } catch {
    /* fall through */
  }
  return new MemoryTileCache();
}
