import type { Reference } from '../app/store';
import { routeLength, type Route } from '../model/route';
import type { KV } from '../storage/db';

/** One route in "My routes". */
export interface RouteRecord {
  id: string;
  name: string;
  route: Route;
  /** A GPS recording shown alongside it. */
  reference: Reference | null;
  updatedAt: number;
  /** When it was last exported; null if never. */
  exportedAt: number | null;
  /** Changed since it was last exported. */
  dirty: boolean;
  /** The file it came from, if any (used to match files in a connected folder). */
  fileName?: string;
}

let seq = 0;
export function newRouteId(): string {
  return `r${Date.now().toString(36)}${(seq++).toString(36)}`;
}

export type ChipKind = 'todo' | 'check' | 'busy' | 'done' | 'exported';
export interface Chip {
  label: string;
  kind: ChipKind;
}

/** Short status chips for the list: "59 straight", "3 to check", "Fixed ✓", "Exported 6 Dec". */
export function statusChips(rec: Pick<RouteRecord, 'route' | 'exportedAt' | 'dirty'>): Chip[] {
  const segs = rec.route.segments;
  const straight = segs.filter((s) => s.mode === 'straight' && s.status === 'ok').length;
  const check = segs.filter((s) => s.status === 'flagged' || s.status === 'failed').length;
  const pending = segs.filter((s) => s.status === 'pending').length;
  const chips: Chip[] = [];
  if (check) chips.push({ label: `${check} to check`, kind: 'check' });
  if (pending) chips.push({ label: `${pending} to snap`, kind: 'busy' });
  if (straight) chips.push({ label: `${straight} straight`, kind: 'todo' });
  if (!check && !pending && !straight && segs.length) chips.push({ label: 'Fixed ✓', kind: 'done' });
  if (rec.exportedAt && !rec.dirty) {
    const day = new Date(rec.exportedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    chips.push({ label: `Exported ${day}`, kind: 'exported' });
  }
  return chips;
}

export function recordDistance(rec: RouteRecord): number {
  return routeLength(rec.route);
}

/** Every route you've worked on, kept in the browser. */
export class Library {
  constructor(private readonly kv: KV<RouteRecord>) {}

  /** Most recently changed first. */
  async list(): Promise<RouteRecord[]> {
    return (await this.kv.entries()).map(([, r]) => r).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): Promise<RouteRecord | undefined> {
    return this.kv.get(id);
  }

  save(rec: RouteRecord): Promise<void> {
    return this.kv.put(rec.id, rec);
  }

  delete(id: string): Promise<void> {
    return this.kv.delete(id);
  }

  async rename(id: string, name: string): Promise<RouteRecord | undefined> {
    const rec = await this.kv.get(id);
    if (!rec) return undefined;
    const next = { ...rec, name, route: { ...rec.route, name }, updatedAt: Date.now() };
    await this.kv.put(id, next);
    return next;
  }
}
