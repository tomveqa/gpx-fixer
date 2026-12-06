import type { LatLng } from '../geo/geometry';
import { History } from '../model/history';
import { emptyRoute, type Route } from '../model/route';
import { DEFAULT_PROFILE } from '../routing/brouter';
import type { Units } from '../ui/dom';

export type Mode = 'edit' | 'draw' | 'range';

export interface Settings {
  /** New or edited sections follow paths automatically. */
  autoSnap: boolean;
  /** Dropped/dragged points jump onto a path if one is within a few metres. */
  snapPoints: boolean;
  profile: string;
  osKey: string;
  units: Units;
}

export interface Reference {
  name: string;
  points: LatLng[];
}

export interface RangeSelection {
  a: number;
  b: number | null;
}

const SETTINGS_KEY = 'gpxfixer.settings';
const SESSION_KEY = 'gpxfixer.session';

function loadSettings(): Settings {
  const defaults: Settings = { autoSnap: true, snapPoints: true, profile: DEFAULT_PROFILE, osKey: '', units: 'mi' };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') };
  } catch {
    return defaults;
  }
}

type Listener = (reason: ChangeReason) => void;
/** 'route' = the route changed; 'view' = only selection/mode/etc changed. */
export type ChangeReason = 'route' | 'view' | 'load';

export class Store {
  readonly history = new History<Route>(emptyRoute());
  reference: Reference | null = null;
  mode: Mode = 'edit';
  range: RangeSelection | null = null;
  selectedAnchor: number | null = null;
  settings: Settings = loadSettings();
  /** Changed since the last export. */
  dirty = false;
  /** Snap requests still out. */
  snapping = 0;
  private listeners: Listener[] = [];

  get route(): Route {
    return this.history.present;
  }

  get hasRoute(): boolean {
    return this.route.anchors.length > 0;
  }

  subscribe(fn: Listener): void {
    this.listeners.push(fn);
  }

  emit(reason: ChangeReason): void {
    for (const fn of this.listeners) fn(reason);
  }

  /** A user edit (undoable). */
  commit(next: Route): void {
    if (next === this.route) return;
    this.history.push(next);
    this.dirty = true;
    this.clampSelection();
    this.emit('route');
  }

  /** A background update (snap results). */
  replace(next: Route): void {
    this.history.replace(next);
    this.emit('route');
  }

  load(route: Route): void {
    this.history.reset(route);
    this.range = null;
    this.selectedAnchor = null;
    this.mode = 'edit';
    this.dirty = false;
    this.emit('load');
  }

  undo(): void {
    if (this.history.undo()) {
      this.dirty = true;
      this.clampSelection();
      this.emit('route');
    }
  }

  redo(): void {
    if (this.history.redo()) {
      this.dirty = true;
      this.clampSelection();
      this.emit('route');
    }
  }

  setMode(mode: Mode): void {
    this.mode = mode;
    this.range = null;
    this.selectedAnchor = null;
    this.emit('view');
  }

  setRange(range: RangeSelection | null): void {
    this.range = range;
    this.emit('view');
  }

  saveSettings(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      /* storage full or blocked: settings just won't persist */
    }
    this.emit('view');
  }

  private clampSelection(): void {
    const n = this.route.anchors.length;
    if (this.selectedAnchor !== null && this.selectedAnchor >= n) this.selectedAnchor = null;
    if (this.range && (this.range.a >= n || (this.range.b !== null && this.range.b >= n))) this.range = null;
  }

  // ---------- autosave ----------

  saveSession(): void {
    try {
      if (!this.hasRoute && !this.reference) {
        localStorage.removeItem(SESSION_KEY);
        return;
      }
      localStorage.setItem(SESSION_KEY, JSON.stringify({ route: this.route, reference: this.reference, dirty: this.dirty }));
    } catch {
      /* too big for storage: skip autosave */
    }
  }

  restoreSession(): boolean {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return false;
      const s = JSON.parse(raw) as { route: Route; reference: Reference | null; dirty: boolean };
      if (!s.route?.anchors?.length) return false;
      this.reference = s.reference;
      this.load(s.route);
      this.dirty = s.dirty;
      return true;
    } catch {
      return false;
    }
  }
}
