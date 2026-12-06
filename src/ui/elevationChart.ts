import type { LatLng } from '../geo/geometry';
import type { Profile } from '../elevation/elevation';
import { dist, h, height } from './dom';

const W = 268;
const H = 92;
const PAD = { top: 18, right: 4, bottom: 16, left: 4 };
const NS = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** The elevation profile: a line with a soft wash, and a crosshair that also marks the spot on the map. */
export class ElevationChart {
  private index = -1;

  constructor(
    private readonly el: HTMLElement,
    private readonly onHover: (p: LatLng | null) => void,
  ) {}

  render(profile: Profile | null): void {
    this.index = -1;
    this.el.replaceChildren();
    if (!profile || profile.ele.length < 2) return;
    const { d, ele } = profile;
    const total = d[d.length - 1];
    // Give flat routes some headroom so small rises don't look like mountains.
    const span = Math.max(profile.max - profile.min, 30);
    const lo = profile.min - span * 0.08;
    const hi = lo + span * 1.16;
    const x = (v: number) => PAD.left + (v / total) * (W - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom);
    const line = ele.map((v, i) => `${i ? 'L' : 'M'}${x(d[i]).toFixed(1)},${y(v).toFixed(1)}`).join('');
    const base = H - PAD.bottom;

    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'elev-svg', role: 'img', tabindex: 0 });
    root.setAttribute('aria-label', `Elevation profile: from ${height(profile.min)} to ${height(profile.max)}. Use the arrow keys to read it.`);
    // Hairline guides at the highest and lowest points, labelled in text ink.
    for (const v of [profile.max, profile.min]) {
      root.append(svg('line', { x1: PAD.left, x2: W - PAD.right, y1: y(v), y2: y(v), class: 'elev-grid' }));
    }
    const label = (v: number, dy: number) => {
      const t = svg('text', { x: PAD.left + 2, y: y(v) + dy, class: 'elev-label' });
      t.textContent = height(v);
      return t;
    };
    root.append(label(profile.max, -4), label(profile.min, 12));
    root.append(svg('path', { d: `${line}L${x(total)},${base}L${x(0)},${base}Z`, class: 'elev-area' }));
    root.append(svg('path', { d: line, class: 'elev-line' }));
    const axis = svg('text', { x: W - PAD.right, y: H - 3, class: 'elev-label end' });
    axis.textContent = dist(total);
    root.append(axis);

    const cross = svg('g', { class: 'elev-cross', visibility: 'hidden' });
    const vline = svg('line', { y1: PAD.top - 4, y2: base, class: 'elev-vline' });
    const dot = svg('circle', { r: 4, class: 'elev-dot' });
    const read = svg('text', { y: 11, class: 'elev-read' });
    cross.append(vline, dot, read);
    root.append(cross);

    const show = (i: number) => {
      this.index = i;
      const cx = x(d[i]);
      vline.setAttribute('x1', String(cx));
      vline.setAttribute('x2', String(cx));
      dot.setAttribute('cx', String(cx));
      dot.setAttribute('cy', String(y(ele[i])));
      read.textContent = `${dist(d[i])} · ${height(ele[i])}`;
      const right = cx > W / 2;
      read.setAttribute('x', String(right ? cx - 6 : cx + 6));
      read.setAttribute('text-anchor', right ? 'end' : 'start');
      cross.setAttribute('visibility', 'visible');
      this.onHover(profile.points[i]);
    };
    const hide = () => {
      this.index = -1;
      cross.setAttribute('visibility', 'hidden');
      this.onHover(null);
    };
    const nearest = (clientX: number) => {
      const r = root.getBoundingClientRect();
      const v = ((clientX - r.left) / r.width) * W;
      const target = ((v - PAD.left) / (W - PAD.left - PAD.right)) * total;
      let lo2 = 0;
      let hi2 = d.length - 1;
      while (hi2 - lo2 > 1) {
        const m = (lo2 + hi2) >> 1;
        if (d[m] < target) lo2 = m;
        else hi2 = m;
      }
      return target - d[lo2] < d[hi2] - target ? lo2 : hi2;
    };
    root.addEventListener('pointermove', (e) => show(nearest(e.clientX)));
    root.addEventListener('pointerdown', (e) => show(nearest(e.clientX)));
    root.addEventListener('pointerleave', hide);
    root.addEventListener('blur', hide);
    root.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 1;
      if (e.key === 'ArrowRight') show(Math.min(d.length - 1, Math.max(0, this.index) + step));
      else if (e.key === 'ArrowLeft') show(Math.max(0, (this.index < 0 ? 0 : this.index) - step));
      else if (e.key === 'Escape') hide();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    this.el.append(root);
  }

  /** Placeholder text while loading, or when heights aren't available. */
  message(text: string, retry?: () => void): void {
    this.el.replaceChildren(h('p', { class: 'elev-msg', textContent: text }), retry ? retryButton(retry) : '');
  }
}

function retryButton(run: () => void): HTMLButtonElement {
  const b = h('button', { type: 'button', textContent: 'Try again' });
  b.addEventListener('click', run);
  return b;
}
