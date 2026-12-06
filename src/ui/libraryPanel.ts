import type { Store } from '../app/store';
import { folderSupported, type GpxFolder } from '../library/folder';
import { recordDistance, statusChips, type Library, type RouteRecord } from '../library/library';
import { routeLine } from '../model/route';
import { gpxWaypoints } from '../model/waypoints';
import { $, dist, h, toast } from './dom';
import { exportGpx } from './fileIO';

export interface LibraryPanelDeps {
  store: Store;
  library: Library;
  folder: GpxFolder;
  /** Save the open route first. */
  persist(): void;
  openRecord(rec: RouteRecord): void;
  importFiles(files: File[]): Promise<void>;
  drawNewRoute(): void;
  /** Export the open route (the usual way, with its checks). */
  exportOpen(): Promise<void>;
  /** After the open route was deleted. */
  closeOpen(): void;
}

const day = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** The "My routes" panel: every route you've worked on, and (desktop) your GPX folder. */
export function setupLibraryPanel(d: LibraryPanelDeps): { renderIfOpen(): void } {
  const dlg = $<HTMLDialogElement>('library');
  const input = $<HTMLInputElement>('open-input');

  $('library-btn').addEventListener('click', () => {
    d.persist();
    // Don't show last time's list (with an old "open now") while the new one loads.
    $('lib-list').replaceChildren();
    dlg.showModal();
    void render();
  });
  $('lib-close').addEventListener('click', () => dlg.close());
  // Click on the backdrop closes it.
  dlg.addEventListener('click', (e) => e.target === dlg && dlg.close());
  $('lib-import').addEventListener('click', () => input.click());
  $('lib-new').addEventListener('click', () => {
    dlg.close();
    d.drawNewRoute();
  });

  async function render(): Promise<void> {
    const list = await d.library.list().catch(() => [] as RouteRecord[]);
    const openId = d.store.routeId;
    const items = list.map((rec) => {
      const current = rec.id === openId;
      // Checked again on click: the open route may have changed since the list was drawn.
      const isOpen = () => rec.id === d.store.routeId;
      const open = h(
        'button',
        { type: 'button', class: 'lib-open', title: current ? 'Open now' : 'Open this route' },
        h('b', { textContent: rec.name || 'Untitled route' }),
        h('span', {
          class: 'lib-meta',
          textContent: `${rec.route.anchors.length > 1 ? `${dist(recordDistance(rec))} · ` : ''}${current ? 'open now' : `changed ${day(rec.updatedAt)}`}`,
        }),
        h('span', { class: 'chips' }, ...statusChips(rec).map((c) => h('i', { class: `chip ${c.kind}`, textContent: c.label }))),
      );
      open.addEventListener('click', () => {
        dlg.close();
        if (!isOpen()) d.openRecord(rec);
      });
      const acts = h(
        'div',
        { class: 'lib-acts' },
        action('Rename', async () => {
          const name = prompt('Route name', rec.name)?.trim();
          if (!name || name === rec.name) return;
          if (isOpen()) d.store.commit({ ...d.store.route, name });
          else await d.library.rename(rec.id, name);
          d.persist();
          void render();
        }),
        action('Export', async () => {
          if (isOpen()) {
            dlg.close();
            return d.exportOpen();
          }
          const res = await exportGpx(rec.name, routeLine(rec.route), { waypoints: gpxWaypoints(rec.route) });
          if (res === 'cancelled') return;
          await d.library.save({ ...rec, exportedAt: Date.now(), dirty: false });
          toast(`Exported “${rec.name}”.`);
          void render();
        }),
        action(
          'Delete',
          async () => {
            if (!confirm(`Delete “${rec.name}” from My routes? This can’t be undone.`)) return;
            await d.library.delete(rec.id);
            if (isOpen()) d.closeOpen();
            void render();
          },
          'danger',
        ),
      );
      return h('li', { class: `lib-item${current ? ' current' : ''}` }, open, acts);
    });
    $('lib-list').replaceChildren(
      ...(items.length ? items : [h('li', { class: 'lib-empty', textContent: 'No routes yet. Import some GPX files, or draw a new route.' })]),
    );
    await renderFolder(list);
  }

  async function renderFolder(list: RouteRecord[]): Promise<void> {
    const box = $('lib-folder');
    box.hidden = !folderSupported();
    if (box.hidden) return;
    const f = d.folder;
    const text = $('lib-folder-text');
    const btn = $<HTMLButtonElement>('lib-folder-btn');
    $('lib-folder-forget').hidden = !f.name;
    const files = $('lib-folder-files');
    files.replaceChildren();
    if (!f.name) {
      text.textContent = 'Connect your GPX folder to open its files here and save fixed copies back into it.';
      btn.textContent = 'Choose folder…';
      btn.onclick = async () => (await f.choose()) && void render();
      return;
    }
    if (!f.ready) {
      text.textContent = `Your folder “${f.name}”.`;
      btn.textContent = 'Reconnect';
      btn.onclick = async () => (await f.reconnect()) && void render();
      return;
    }
    text.textContent = `Your folder “${f.name}”.`;
    btn.textContent = 'Choose another…';
    btn.onclick = async () => (await f.choose()) && void render();
    const names = await f.files().catch(() => [] as string[]);
    const byFile = new Map(list.filter((r) => r.fileName).map((r) => [r.fileName!, r]));
    files.replaceChildren(
      ...names.map((name) => {
        const known = byFile.get(name);
        const b = h(
          'button',
          { type: 'button', class: 'lib-file', title: known ? 'Open from My routes' : 'Open this file' },
          h('span', { textContent: name.replace(/\.gpx$/i, '') }),
          known ? h('i', { class: 'chip done', textContent: 'in My routes' }) : null,
        );
        b.addEventListener('click', async () => {
          dlg.close();
          if (known) d.openRecord(known);
          else await d.importFiles([await f.read(name)]);
        });
        return h('li', {}, b);
      }),
    );
    if (!names.length) files.append(h('li', { class: 'lib-empty', textContent: 'No GPX files in this folder.' }));
  }
  $('lib-folder-forget').addEventListener('click', async () => {
    await d.folder.forget();
    void render();
  });

  return {
    renderIfOpen: () => {
      if (dlg.open) void render();
    },
  };
}

function action(label: string, run: () => unknown, kind = ''): HTMLButtonElement {
  const b = h('button', { type: 'button', textContent: label, class: kind });
  b.addEventListener('click', () => void run());
  return b;
}
