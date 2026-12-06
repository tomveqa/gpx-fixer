import L from 'leaflet';
import type { LatLng } from '../geo/geometry';
import { Locator, type Fix } from '../location/locator';
import { clock, WalkRecorder } from '../location/walk';
import { LocationLayer } from '../map/locationLayer';
import { choose } from '../ui/choice';
import { $, dist, toast } from '../ui/dom';
import type { Store } from './store';

export interface WalkingDeps {
  store: Store;
  map: L.Map;
  /** Adds a point at the end of the route (draw mode). */
  drawAt(p: LatLng): void;
  /** Turns a finished walk into the open route. Returns false if the user backed out. */
  finishWalk(points: LatLng[], follow: boolean, continueRoute: boolean): boolean;
}

const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const FOLLOW_ZOOM = 16;

const CROSSHAIR = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><circle class="core" cx="12" cy="12" r="3" fill="currentColor"/><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4" stroke="currentColor" stroke-width="2"/></svg>`;

/** "Show my location", "Add my position" and recording a walk. */
export function setupWalking(d: WalkingDeps): { render(): void } {
  const { store, map } = d;
  const layer = new LocationLayer(map);
  let stopListening: (() => void) | null = null;
  let following = false;
  let firstFix = true;
  let warnedUnavailable = false;
  let rec: WalkRecorder | null = null;
  let tick: number | undefined;
  let wakeLock: WakeLockSentinel | null = null;
  let hiddenAt = 0;

  const locator = new Locator((problem) => {
    if (problem === 'denied') {
      toast('Location is blocked for this site. Allow it in your browser’s settings to use it.', 'error', 7000);
      stopListening = null;
      following = false;
      layer.hide();
      rec?.pause();
      render();
    } else if (problem === 'unsupported') {
      toast('This browser can’t share your location.', 'error');
    } else if (!warnedUnavailable) {
      warnedUnavailable = true;
      toast('Can’t find your location yet. Still trying…');
    }
  });

  // ---------- map controls ----------
  const ctl = new L.Control({ position: 'topright' });
  const box = L.DomUtil.create('div', 'leaflet-bar loc-ctl');
  box.innerHTML = `<button id="locate-btn" type="button" aria-pressed="false">${CROSSHAIR}</button><button id="record-btn" type="button" aria-pressed="false"><span class="rec-icon" aria-hidden="true"></span></button>`;
  L.DomEvent.disableClickPropagation(box);
  ctl.onAdd = () => box;
  ctl.addTo(map);

  function onFix(f: Fix): void {
    layer.show(f);
    if (following) {
      if (firstFix) map.setView([f.lat, f.lon], Math.max(map.getZoom(), FOLLOW_ZOOM));
      else map.panTo([f.lat, f.lon], { animate: true });
    }
    firstFix = false;
    if (rec?.add(f)) layer.setWalk(rec.state.points);
    render();
  }

  function locationOn(): void {
    following = true;
    if (!stopListening) {
      firstFix = true;
      stopListening = locator.listen(onFix);
      toast('Finding your location…');
    } else if (locator.last) {
      map.setView([locator.last.lat, locator.last.lon], Math.max(map.getZoom(), FOLLOW_ZOOM));
    }
    render();
  }

  function locationOff(): void {
    stopListening?.();
    stopListening = null;
    following = false;
    layer.hide();
    render();
  }

  $('locate-btn').addEventListener('click', () => {
    if (!stopListening || !following) locationOn();
    else if (rec) toast('Your location stays on while you record a walk.');
    else locationOff();
  });
  map.on('dragstart', () => {
    if (following) {
      following = false;
      render();
    }
  });

  $('add-here').addEventListener('click', () => {
    const f = locator.last;
    if (!f) return;
    d.drawAt({ lat: f.lat, lon: f.lon });
    if (f.accuracy > 25) toast(`Added. Your location is only accurate to about ${dist(f.accuracy)}, so check the point.`);
  });

  // ---------- recording a walk ----------
  async function keepAwake(on: boolean): Promise<void> {
    try {
      if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => (wakeLock = null));
      } else if (!on && wakeLock) {
        await wakeLock.release();
        wakeLock = null;
      }
    } catch {
      /* not allowed (battery saver etc.): recording still works while the screen is on */
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!rec) return;
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      rec.save();
      return;
    }
    void keepAwake(true);
    if (hiddenAt && Date.now() - hiddenAt > 20_000 && !rec.paused) {
      toast('While the screen was off your position may not have been recorded. Any gap is joined with a straight line.', 'info', 8000);
    }
    hiddenAt = 0;
  });

  async function startWalk(): Promise<void> {
    const caveat = IOS
      ? 'Keep this page open with the screen on while you walk: iPhones stop recording when the screen locks or you switch apps. For long walks, AllTrails or Strava record more reliably and you can import the recording here afterwards.'
      : 'Keep this page open with the screen on while you walk. Recording stops if the browser is closed or the phone goes to sleep.';
    const choice = await choose(
      'Record a walk',
      [caveat],
      store.hasRoute
        ? [
            { value: 'new', label: 'New route from here', kind: 'primary' },
            { value: 'continue', label: `Carry on “${store.route.name}” from here` },
            { value: '', label: 'Cancel', kind: 'quiet' },
          ]
        : [
            { value: 'new', label: 'Start recording', kind: 'primary' },
            { value: '', label: 'Cancel', kind: 'quiet' },
          ],
    );
    if (!choice) return;
    rec = WalkRecorder.start(choice === 'continue');
    beginRecording();
    toast('Recording. Your walk is saved as you go.');
  }

  function beginRecording(): void {
    if (!rec) return;
    locationOn();
    if (locator.last) rec.add(locator.last);
    layer.setWalk(rec.state.points);
    void keepAwake(true);
    window.clearInterval(tick);
    tick = window.setInterval(renderRecBar, 1000);
    render();
  }

  function endRecording(): void {
    rec?.clear();
    rec = null;
    window.clearInterval(tick);
    void keepAwake(false);
    layer.setWalk(null);
    render();
  }

  async function finishWalk(): Promise<void> {
    if (!rec) return;
    const r = rec;
    const wasPaused = r.paused;
    r.pause();
    renderRecBar();
    const enough = r.state.points.length >= 2;
    const choice = await choose(
      'Finish the walk',
      [
        `${dist(r.distance)} walked in ${clock(r.elapsedMs)}.`,
        enough
          ? 'Keep the line exactly as you walked it, or put it onto the mapped paths. You check any big changes, as usual.'
          : 'Not enough of the walk was recorded to make a route yet.',
      ],
      [
        ...(enough
          ? [
              { value: 'keep', label: 'Keep as walked', kind: 'primary' as const },
              { value: 'follow', label: 'Make it follow the mapped paths' },
            ]
          : []),
        { value: 'carry', label: 'Carry on recording', kind: enough ? ('quiet' as const) : ('primary' as const) },
        { value: 'discard', label: 'Discard the walk', kind: 'danger' },
      ],
    );
    if (rec !== r) return;
    if (!choice || choice === 'carry') {
      if (!wasPaused) r.resume();
      render();
      return;
    }
    if (choice === 'discard') {
      if (r.state.points.length < 2 || confirm('Throw away this walk?')) {
        endRecording();
        toast('Walk discarded.');
      } else if (!wasPaused) r.resume();
      render();
      return;
    }
    const points = r.state.points.map(({ lat, lon }) => ({ lat, lon }));
    if (!d.finishWalk(points, choice === 'follow', r.state.continueRoute && store.hasRoute)) {
      if (!wasPaused) r.resume();
      render();
      return;
    }
    endRecording();
  }

  $('record-btn').addEventListener('click', () => void (rec ? finishWalk() : startWalk()));
  $('rec-finish').addEventListener('click', () => void finishWalk());
  $('rec-pause').addEventListener('click', () => {
    if (!rec) return;
    if (rec.paused) rec.resume();
    else rec.pause();
    render();
  });

  // ---------- rendering ----------
  function renderRecBar(): void {
    const bar = $('recbar');
    bar.hidden = !rec;
    ($('map').parentElement as HTMLElement).classList.toggle('recording', !!rec);
    if (!rec) return;
    bar.classList.toggle('paused', rec.paused);
    $('rec-time').textContent = clock(rec.elapsedMs);
    $('rec-dist').textContent = dist(rec.distance);
    $('rec-pause').textContent = rec.paused ? 'Resume' : 'Pause';
  }

  function render(): void {
    const locate = $('locate-btn');
    const state = !stopListening ? 'off' : following ? 'follow' : 'on';
    locate.dataset.state = state;
    locate.setAttribute('aria-pressed', String(state !== 'off'));
    locate.title = locate.ariaLabel =
      state === 'off' ? 'Show my location' : state === 'follow' ? 'Stop showing my location' : 'Follow my location';
    const record = $('record-btn');
    record.setAttribute('aria-pressed', String(!!rec));
    record.title = record.ariaLabel = rec ? 'Finish the walk' : 'Record a walk';
    $('add-here').hidden = !(store.mode === 'draw' && stopListening && locator.last);
    renderRecBar();
  }

  // ---------- a walk left unfinished last time ----------
  const left = WalkRecorder.restore();
  if (left) {
    rec = left;
    render();
    void choose(
      'Carry on recording?',
      [`You were recording a walk: ${dist(left.distance)} in ${clock(left.elapsedMs)}.`],
      [
        { value: 'resume', label: 'Carry on recording', kind: 'primary' },
        { value: 'finish', label: 'Finish it now' },
        { value: 'discard', label: 'Discard it', kind: 'danger' },
      ],
    ).then((c) => {
      if (c === 'discard') return endRecording();
      layer.setWalk(left.state.points);
      if (c === 'finish') return void finishWalk();
      // Dismissed: leave it paused, with the recording bar showing.
      if (c === 'resume') left.resume();
      beginRecording();
    });
  }

  render();
  return { render };
}
