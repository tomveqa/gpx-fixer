import type { KV } from '../storage/db';

/*
 * A folder of GPX files on the computer (desktop Chrome and Edge only), via the File System
 * Access API. The folder is remembered; the browser asks again for permission after a restart.
 */

interface DirHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<{ kind: 'file' | 'directory'; name: string }>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileHandle>;
  queryPermission(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  requestPermission(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
}
interface FileHandle {
  getFile(): Promise<File>;
  createWritable(): Promise<{ write(data: Blob | string): Promise<void>; close(): Promise<void> }>;
}
type Picker = (opts?: { id?: string; mode?: 'read' | 'readwrite' }) => Promise<DirHandle>;

const KEY = 'gpxFolder';

export function folderSupported(): boolean {
  return typeof (window as unknown as { showDirectoryPicker?: Picker }).showDirectoryPicker === 'function';
}

export class GpxFolder {
  private handle: DirHandle | null = null;
  /** Permission granted this session. */
  ready = false;

  constructor(private readonly kv: KV<unknown>) {}

  get name(): string | null {
    return this.handle?.name ?? null;
  }

  /** Brings back the folder chosen last time (permission may still need asking). */
  async restore(): Promise<void> {
    if (!folderSupported()) return;
    this.handle = ((await this.kv.get(KEY).catch(() => undefined)) as DirHandle | undefined) ?? null;
    this.ready = this.handle ? (await this.handle.queryPermission({ mode: 'readwrite' })) === 'granted' : false;
  }

  /** Asks the user to pick a folder. Must be called from a click. */
  async choose(): Promise<boolean> {
    const pick = (window as unknown as { showDirectoryPicker: Picker }).showDirectoryPicker;
    try {
      this.handle = await pick({ id: 'gpx-files', mode: 'readwrite' });
    } catch {
      return false; // cancelled
    }
    await this.kv.put(KEY, this.handle).catch(() => undefined);
    this.ready = true;
    return true;
  }

  /** Asks for permission again (after a browser restart). Must be called from a click. */
  async reconnect(): Promise<boolean> {
    if (!this.handle) return false;
    this.ready = (await this.handle.requestPermission({ mode: 'readwrite' })) === 'granted';
    return this.ready;
  }

  async forget(): Promise<void> {
    this.handle = null;
    this.ready = false;
    await this.kv.delete(KEY).catch(() => undefined);
  }

  /** GPX files in the folder, by name. */
  async files(): Promise<string[]> {
    if (!this.handle || !this.ready) return [];
    const out: string[] = [];
    for await (const e of this.handle.values()) if (e.kind === 'file' && /\.gpx$/i.test(e.name)) out.push(e.name);
    return out.sort((a, b) => a.localeCompare(b, 'en-GB', { numeric: true }));
  }

  async read(name: string): Promise<File> {
    return (await this.handle!.getFileHandle(name)).getFile();
  }

  async write(name: string, text: string): Promise<void> {
    const w = await (await this.handle!.getFileHandle(name, { create: true })).createWritable();
    await w.write(new Blob([text], { type: 'application/gpx+xml' }));
    await w.close();
  }
}
