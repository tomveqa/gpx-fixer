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

export function km(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`;
}

export function miles(m: number): string {
  return `${(m / 1609.344).toFixed(1)} mi`;
}
