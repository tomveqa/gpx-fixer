import { haversine, lineLength, meanDistance, nearestPointOnLine, type LatLng } from '../geo/geometry';
import { WAYPOINT_TYPES, waypointsOf } from '../model/waypoints';
import { routeLength, routeLine, type Route } from '../model/route';
import type { Store } from '../app/store';
import type { Coverage } from '../paths/coverage';
import { naismith, walkingTime, type Profile } from '../elevation/elevation';
import { ElevationChart } from './elevationChart';
import { $, button, dist, getUnits, h, height, otherDist, type Action } from './dom';

export interface ReviewHandlers {
  show(i: number): void;
  keep(i: number): void;
  straight(i: number): void;
  addVia(i: number): void;
  retry(i: number): void;
  /** A spot on the elevation chart is hovered (null: none). */
  hoverElevation(p: LatLng | null): void;
  retryElevation(): void;
  showWaypoint(id: string): void;
}

export type ElevationState = { profile: Profile } | { loading: true } | { error: string } | null;

/** Distance from the start of the route to the start of each segment. */
export function chainage(r: Route): number[] {
  const out: number[] = [];
  let d = 0;
  for (const s of r.segments) {
    out.push(d);
    d += lineLength(s.geometry);
  }
  return out;
}

export class Panel {
  private matchTimer: number | undefined;
  private matchText = '';
  private coverage: Coverage | null = null;
  private coveragePartial = false;
  private elevation: ElevationState = null;
  private chart: ElevationChart;
  private chartUnits = getUnits();

  /** The elevation profile has loaded, is loading, or failed. */
  setElevation(state: ElevationState): void {
    this.elevation = state;
    this.renderElevation();
    this.render();
  }

  private renderElevation(): void {
    const e = this.elevation;
    this.chartUnits = getUnits();
    const stats = $('elev-stats');
    stats.textContent = '';
    $('sum-elev').textContent = '';
    if (!this.store.hasRoute || !e) return this.chart.message(this.store.hasRoute ? '' : 'Open a route to see its hills.');
    if ('loading' in e) return this.chart.message('Getting heights…');
    if ('error' in e) return this.chart.message(`No heights yet: ${e.error}`, () => this.handlers.retryElevation());
    const p = e.profile;
    this.chart.render(p);
    stats.replaceChildren(
      h('span', { textContent: `↗ ${height(p.ascent)} up` }),
      h('span', { textContent: `↘ ${height(p.descent)} down` }),
      h('span', { textContent: `${height(p.min)}–${height(p.max)}` }),
    );
    $('sum-elev').textContent = `↗ ${height(p.ascent)}`;
  }

  /** `partial`: footpath data for some of the route's area hasn't downloaded yet. */
  setCoverage(c: Coverage | null, partial = false): void {
    this.coverage = c;
    this.coveragePartial = partial;
    this.render();
  }

  constructor(
    private readonly store: Store,
    private readonly handlers: ReviewHandlers,
  ) {
    this.chart = new ElevationChart($('elev-chart'), (p) => this.handlers.hoverElevation(p));
    const card = $('card');
    const ui = loadUi();
    const phone = window.matchMedia('(max-width: 760px)').matches;
    this.setCollapsed(ui.collapsed ?? phone, false);
    $('card-toggle').addEventListener('click', () => this.setCollapsed(card.dataset.collapsed !== 'true'));
    // Each section remembers whether it is open.
    card.querySelectorAll<HTMLDetailsElement>('details.sec').forEach((d) => {
      const id = d.dataset.sec!;
      if (ui.closed.includes(id)) d.open = false;
      d.addEventListener('toggle', () => {
        const state = loadUi();
        state.closed = state.closed.filter((x) => x !== id);
        if (!d.open) state.closed.push(id);
        saveUi(state);
        this.measure();
      });
    });
    window.addEventListener('resize', () => this.measure());
    // Tap the distance to switch between miles and km.
    $('stats').addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('.units-toggle')) return;
      this.store.saveSettings({ units: getUnits() === 'mi' ? 'km' : 'mi' });
    });
  }

  setCollapsed(collapsed: boolean, remember = true): void {
    $('card').dataset.collapsed = String(collapsed);
    $('card-toggle').setAttribute('aria-expanded', String(!collapsed));
    $('card-toggle').title = collapsed ? 'Show the route card' : 'Hide the route card';
    if (remember) saveUi({ ...loadUi(), collapsed });
    this.measure();
  }

  /** Lets the mode bar sit above the bottom sheet on phones. */
  measure(): void {
    const card = $('card');
    const root = document.documentElement.style;
    root.setProperty('--card-h', `${card.offsetHeight}px`);
    // Width the card takes from the left of the map (desktop, open): bars centre in the rest.
    const beside = !card.hidden && card.dataset.collapsed !== 'true' && !window.matchMedia('(max-width: 760px)').matches;
    root.setProperty('--card-w', beside ? `${card.offsetWidth + 12}px` : '0px');
  }

  render(): void {
    const r = this.store.route;
    const segs = r.segments;
    const total = routeLength(r);
    const counts = { onPaths: 0, straight: 0, flagged: 0, failed: 0, pending: 0, recording: 0 };
    for (const s of segs) {
      if (s.status === 'pending') counts.pending++;
      else if (s.status === 'flagged') counts.flagged++;
      else if (s.status === 'failed') counts.failed++;
      else if (s.mode === 'straight') counts.straight++;
      else if (s.mode === 'recording') counts.recording++;
      else counts.onPaths++;
    }
    const needs = counts.flagged + counts.failed;

    const state = needs ? `${needs} to check` : counts.straight ? `${counts.straight} straight` : 'all on paths';
    $('card-summary').textContent = this.store.hasRoute ? `${dist(total)} · ${state}` : '';
    $('sum-stats').textContent = this.store.hasRoute ? dist(total) : '';
    $('sum-review').textContent = !this.store.hasRoute ? '' : needs ? `${needs} to check` : 'none';

    const stats = $('stats');
    stats.replaceChildren();
    const row = (label: string, value: string, cls = '') =>
      stats.append(h('dt', { textContent: label }), h('dd', { textContent: value, class: cls }));
    if (this.store.hasRoute) {
      row('Distance', dist(total), 'big units-toggle');
      row('', otherDist(total), 'units-toggle');
      const prof = this.elevation && 'profile' in this.elevation ? this.elevation.profile : null;
      row(prof ? 'Walking time' : 'Walking time (flat)', walkingTime(naismith(total, prof?.ascent ?? 0)));
      if (this.coverage && this.coverage.total > 0) {
        const c = this.coverage;
        const on = c.metres.footpath + c.metres.bridleway + c.metres.byway;
        row(
          this.coveragePartial ? 'On public rights of way (so far)' : 'On public rights of way',
          `${Math.round((100 * on) / c.total)}%`,
          'prow',
        );
        const parts = [
          ['Footpath', c.metres.footpath],
          ['Bridleway', c.metres.bridleway],
          ['Byway', c.metres.byway],
          ['Other / no path', c.metres.none],
        ] as const;
        stats.append(
          h('dd', {
            class: 'breakdown',
            textContent: parts
              .filter(([, m]) => m >= 50)
              .map(([label, m]) => `${label} ${dist(m)}`)
              .join(' · '),
          }),
        );
      }
      if (r.original.length > 1) row('Before fixing', dist(lineLength(r.original)));
      row('Points you placed', String(r.anchors.length));
      row('Sections on paths', `${counts.onPaths + counts.recording} of ${segs.length}`);
      if (counts.straight) row('Still straight lines', String(counts.straight));
      row('Points in export', String(routeLine(r).length));
      if (this.store.reference) row('Average gap to recording', this.matchText || '…');
    } else {
      row('No route open', '');
    }
    this.scheduleMatch();

    const prog = $('snap-progress');
    const busy = counts.pending;
    prog.hidden = busy === 0;
    prog.textContent = busy ? `Finding paths for ${busy} section${busy === 1 ? '' : 's'}…` : '';

    if (this.chartUnits !== getUnits()) this.renderElevation();
    this.renderReview(r);
    this.renderWaypoints(r);
    this.measure();
  }

  private renderReview(r: Route): void {
    const list = $('review');
    list.replaceChildren();
    const ch = chainage(r);
    const items = r.segments
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.status === 'flagged' || s.status === 'failed');
    if (items.length === 0) {
      const anyStraight = r.segments.some((s) => s.mode === 'straight');
      list.append(
        h('li', {
          class: 'none',
          textContent: !this.store.hasRoute
            ? 'Open a route to begin.'
            : anyStraight
              ? 'Nothing to check yet. Press “Snap all to paths” to fix the straight sections.'
              : 'Nothing to check. Every changed section is close to your original line.',
        }),
      );
      return;
    }
    for (const { s, i } of items) {
      const acts: Action[] =
        s.status === 'failed'
          ? [
              { label: 'Show', run: () => this.handlers.show(i) },
              { label: 'Try again', run: () => this.handlers.retry(i) },
              { label: 'Add a point', run: () => this.handlers.addVia(i) },
            ]
          : [
              { label: 'Show', run: () => this.handlers.show(i) },
              { label: 'Keep', run: () => this.handlers.keep(i), kind: 'primary' },
              { label: 'Straight line', run: () => this.handlers.straight(i) },
              { label: 'Add a point', run: () => this.handlers.addVia(i) },
            ];
      const li = h(
        'li',
        { class: `item ${s.status}` },
        h(
          'div',
          { class: 'where' },
          h('span', { textContent: `Section ${i + 1}` }),
          h('span', { class: 'km', textContent: `at ${dist(ch[i])}` }),
        ),
        h('p', {
          class: 'note',
          textContent: s.status === 'failed' ? `Couldn’t find a path: ${s.note ?? 'unknown error'}` : capitalise(s.note ?? ''),
        }),
        h('div', { class: 'acts' }, ...acts.map(button)),
      );
      li.addEventListener('click', () => this.handlers.show(i));
      list.append(li);
    }
  }

  private renderWaypoints(r: Route): void {
    const list = waypointsOf(r);
    $('wpt-sec').hidden = list.length === 0;
    $('sum-wpts').textContent = list.length ? String(list.length) : '';
    const line = routeLine(r);
    const items = list
      .map((w) => ({ w, at: line.length > 1 ? distanceAlong(line, w) : 0 }))
      .sort((a, b) => a.at - b.at);
    $('wpt-list').replaceChildren(
      ...items.map(({ w, at }) => {
        const b = h(
          'button',
          { type: 'button', title: 'Show on the map' },
          h('span', { class: 'wpt-ico', textContent: WAYPOINT_TYPES[w.type].icon }),
          h('span', { class: 'wpt-name', textContent: w.name || WAYPOINT_TYPES[w.type].label }),
          line.length > 1 ? h('span', { class: 'wpt-at', textContent: dist(at) }) : null,
        );
        b.addEventListener('click', () => this.handlers.showWaypoint(w.id));
        return h('li', {}, b);
      }),
    );
  }

  /** Comparing against a recording is slowish, so it is debounced. */
  private scheduleMatch(): void {
    window.clearTimeout(this.matchTimer);
    const ref = this.store.reference;
    if (!ref || !this.store.hasRoute) {
      this.matchText = '';
      return;
    }
    this.matchTimer = window.setTimeout(() => {
      const d = meanDistance(routeLine(this.store.route), ref.points, 10);
      const text = Number.isFinite(d) ? `${Math.round(d)} m` : 'n/a';
      if (text !== this.matchText) {
        this.matchText = text;
        this.render();
      }
    }, 400);
  }
}

/** How far along the route (from the start) the point nearest to p is. */
function distanceAlong(line: readonly LatLng[], p: LatLng): number {
  const near = nearestPointOnLine(p, line);
  return lineLength(line.slice(0, near.index + 1)) + haversine(line[near.index], near.point);
}

interface UiState {
  /** The whole card is folded down to its header. */
  collapsed?: boolean;
  /** Sections the user has closed. */
  closed: string[];
}
const UI_KEY = 'gpxfixer.ui';

function loadUi(): UiState {
  try {
    const s = JSON.parse(localStorage.getItem(UI_KEY) ?? '{}') as Partial<UiState>;
    return { collapsed: s.collapsed, closed: Array.isArray(s.closed) ? s.closed : [] };
  } catch {
    return { closed: [] };
  }
}

function saveUi(s: UiState): void {
  try {
    localStorage.setItem(UI_KEY, JSON.stringify(s));
  } catch {
    /* storage blocked: the layout just won't be remembered */
  }
}

function capitalise(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) + '.' : s;
}
