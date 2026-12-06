export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: (Node | string | null | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  for (const c of children) if (c !== null && c !== false) el.append(c);
  return el;
}

export interface Action {
  label: string;
  run: () => void;
  kind?: 'primary' | 'danger' | 'quiet';
}

export function button(a: Action): HTMLButtonElement {
  const b = h('button', { type: 'button', textContent: a.label, class: a.kind ?? '' });
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    a.run();
  });
  return b;
}

let toastTimer: number | undefined;
export function toast(msg: string, kind: 'info' | 'error' = 'info', ms = 3200): void {
  const t = $('toast');
  t.textContent = msg;
  t.className = `toast show ${kind === 'error' ? 'error' : ''}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.className = 'toast'), ms);
}

export type Units = 'mi' | 'km';
let units: Units = 'mi';
export function setUnits(u: Units): void {
  units = u;
}
export function getUnits(): Units {
  return units;
}

const M_PER_MI = 1609.344;
const FT_PER_M = 3.28084;

/** A distance in the chosen units: feet/metres when short, else miles/km. */
export function dist(m: number, u: Units = units): string {
  if (u === 'km') return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
  const mi = m / M_PER_MI;
  return mi < 0.1 ? `${Math.round((m * FT_PER_M) / 10) * 10} ft` : `${mi.toFixed(2)} mi`;
}

/** The same distance in the other unit, for a secondary line. */
export function otherDist(m: number): string {
  return dist(m, units === 'mi' ? 'km' : 'mi');
}

/** A height in the chosen units: feet with miles, metres with km. */
export function height(m: number, u: Units = units): string {
  return u === 'mi' ? `${Math.round(m * FT_PER_M)} ft` : `${Math.round(m)} m`;
}
