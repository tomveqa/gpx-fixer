import { lineLength } from '../geo/geometry';
import { keepFix, type Fix } from './locator';

export interface WalkState {
  points: Fix[];
  /** Carry on the open route, rather than start a new one. */
  continueRoute: boolean;
  /** Time walked before the current stretch (ms). */
  walkedMs: number;
  /** When the current stretch started; null while paused. */
  since: number | null;
}

const KEY = 'gpxfixer.walk';
const SAVE_EVERY_MS = 5000;

/**
 * A walk being recorded. It is saved in the browser every few seconds, so a reload, crash or
 * closed tab doesn't lose it.
 */
export class WalkRecorder {
  private lastSave = 0;

  constructor(
    readonly state: WalkState,
    private readonly now: () => number = Date.now,
  ) {}

  static start(continueRoute: boolean, now: () => number = Date.now): WalkRecorder {
    const w = new WalkRecorder({ points: [], continueRoute, walkedMs: 0, since: now() }, now);
    w.save();
    return w;
  }

  /** A walk left unfinished last time, if any. It comes back paused. */
  static restore(now: () => number = Date.now): WalkRecorder | null {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as WalkState | null;
      if (!s || !Array.isArray(s.points)) return null;
      return new WalkRecorder({ ...s, since: null }, now);
    } catch {
      return null;
    }
  }

  get paused(): boolean {
    return this.state.since === null;
  }

  get elapsedMs(): number {
    return this.state.walkedMs + (this.state.since === null ? 0 : this.now() - this.state.since);
  }

  get distance(): number {
    return lineLength(this.state.points);
  }

  /** Records a position. Returns true if it was kept. */
  add(f: Fix): boolean {
    if (this.paused || !keepFix(this.state.points.at(-1) ?? null, f)) return false;
    this.state.points.push(f);
    if (this.now() - this.lastSave >= SAVE_EVERY_MS) this.save();
    return true;
  }

  pause(): void {
    if (this.paused) return;
    this.state.walkedMs = this.elapsedMs;
    this.state.since = null;
    this.save();
  }

  resume(): void {
    if (!this.paused) return;
    this.state.since = this.now();
    this.save();
  }

  save(): void {
    this.lastSave = this.now();
    try {
      localStorage.setItem(KEY, JSON.stringify(this.state));
    } catch {
      /* storage full: the walk is still in memory */
    }
  }

  /** The walk is finished or thrown away. */
  clear(): void {
    localStorage.removeItem(KEY);
  }
}

/** 1:05:09 or 12:09 */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}
