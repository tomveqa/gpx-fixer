# GPX Fixer: plan

## Context
Old GPX routes (e.g. `C:\Users\Tom Harker\iCloudDrive\GPX Files\Nayland 19.gpx`, an OS Maps export) are hand-plotted. They have few points (Nayland: 60 trkpts spaced ~100–300 m apart), joined by straight lines that cut corners across fields. AllTrails then reports "off route" even when you are on the real footpath. The AllTrails route maker re-routes the whole thing automatically and wrecks the intended line.

**Goal:** a browser app (PC first, iPhone too) that imports a GPX and makes the route follow real, current footpaths without changing where it goes. Your points stay as fixed **anchors**. Only the stretch between two anchors gets snapped, and you see and approve every change. It exports a dense, accurate GPX for AllTrails.

Decisions made with you:
- A web app, hosted free on GitHub Pages so it works on phone too. GPX files stay on your device.
- Switchable base maps: OSM, OpenTopoMap, satellite, and an OS map if you add an OS Data Hub key.
- Auto-fix only **suggests**: deviations get flagged and you accept or reject each one.
- You can import your own recordings (e.g. Strava → web → activity "…" → Export GPX) as a reference line.

## Tech stack
- **Vite + TypeScript**, vanilla DOM UI with no framework, and **Leaflet** for the map (handles raster layers, dragging and touch well).
- **Path data / routing:** OpenStreetMap, which is updated continuously.
  - **BRouter** public API (`https://brouter.de/brouter?lonlats=…&profile=<walking profile>&format=geojson`): no key, routes on footpaths and bridleways. Pick the walking profile during build (e.g. `hiking-mountain`) and test it on Nayland.
  - **Overpass API**: fetches footpath/bridleway/track lines for the visible area. These draw the highlighted path overlay (footpath red dashed, bridleway green, like OS) and drive local "snap point to nearest path".
- **Tiles:** OSM standard, OpenTopoMap, Esri World Imagery (satellite), and OS Maps API Outdoor style (key stored in localStorage; free allowance).
- **Tests:** Vitest for pure logic, Playwright for an end-to-end smoke test.

## Project layout (`d:\Folder Redirect\Documents\AI Projects\Projects\GPX Fixer`)
```
src/
  main.ts                 app wiring
  gpx/parse.ts            GPX 1.0/1.1 → {name, points[]} (trk, rte, wpt)
  gpx/serialize.ts        route → GPX 1.1 single trk/trkseg (dense points)
  geo/geometry.ts         haversine, point-to-segment distance, nearest point on line,
                          Douglas-Peucker simplify, Hausdorff distance, line length
  model/route.ts          pure data model + operations (below)
  model/history.ts        undo/redo (immutable snapshots)
  routing/brouter.ts      fetch segment route, cache by anchor pair, throttle, retry
  routing/review.ts       deviation detection → flagged segments
  paths/overpass.ts       footpath network for bbox, cached per tile
  map/layers.ts           base layers + layer switcher + path overlay
  map/routeLayer.ts       draws segments (colour by state), anchors, original ghost line
  map/tools/*.ts          select, drag, insert, draw, range-select tools
  ui/toolbar.ts, ui/reviewPanel.ts, ui/fileIO.ts, ui/stats.ts
tests/  unit tests + fixtures/nayland-19.gpx (copy of your file) + e2e/
docs/superpowers/specs/2026-12-06-gpx-fixer-design.md   (copy of this design)
```

## Core data model (`model/route.ts`)
- `Route = { name, anchors: Anchor[], segments: Segment[], original: LatLng[] }`, where `segments[i]` joins `anchors[i]` → `anchors[i+1]`.
- `Segment = { mode: 'straight' | 'snapped' | 'recording', geometry: LatLng[], status: 'ok' | 'flagged' | 'pending' }`
- Import rule: if the average point spacing is > 50 m (a hand-plotted route like Nayland), every point becomes an anchor. If it is denser (a recording), simplify with Douglas-Peucker (~15 m) to get anchors.
- Operations are pure functions returning a new Route, so undo/redo comes free: `moveAnchor`, `insertAnchor(segIdx, pt)`, `deleteAnchor`, `setSegmentMode`, `deleteRange(a,b)`, `translateRange(a,b,dx,dy)`, `replaceRangeWithRecording(a,b,trace)`, `reverse`, `setStart(anchorIdx)` (for circular walks), `appendAnchor`.
- Any operation that touches a snapped segment marks it `pending` so it gets re-snapped.

## Features
1. **Import / export.** Open a file or drag one in. Export as `"<name> (fixed).gpx"`. On iPhone, export uses the share sheet (`navigator.share` with the file) so you can save to iCloud or open in AllTrails. Autosaves the working route to IndexedDB.
2. **Editing.** Drag an anchor, click the line to insert an anchor, right-click/long-press to delete, draw mode to extend or create, undo/redo (Ctrl+Z/Y).
3. **Range tools (cut and move).** Pick a start and end anchor to select a range, then: Delete (join the ends up), Re-snap, Straighten, Move (drag the whole block), Replace with recording.
4. **Snap to path.** Snap a single segment, or use **Snap all**. Dragging an anchor near a path snaps the point onto it (Overpass data, within ~25 m). Hold Alt to drag freely. Per-segment toggle between snapped and straight, for unmapped field crossings.
5. **Review (suggest, I approve).** After snapping, a segment is **flagged** if snapped length > 1.5× the straight length or +200 m, or its Hausdorff distance from the original line is > 75 m. A review panel lists flagged segments: click one to zoom, then Accept, Reject (go back to straight), or "Add via point" (insert an anchor and re-snap). The original route stays visible as a faint grey ghost line.
6. **Recordings.** Import a second GPX as an orange reference line. "Replace range with recording" splices in the nearest sub-trace between two anchors, simplified. Also shows the average distance from the route to the recording as a quality score.
7. **Stats bar.** Distance (original vs fixed), point count, number of flagged segments.
8. **Map.** Layer switcher (OSM / OpenTopoMap / Satellite / OS with key), footpath overlay toggle, touch-friendly controls.

## Build order (each phase ends usable)
1. Scaffold: git init, Vite+TS, Vitest, Leaflet. Copy this spec into `docs/`.
2. GPX parse/serialize and geometry, test-first using the Nayland fixture.
3. Map, layers, and drawing the imported route. Import/export.
4. Route model, editing tools, undo/redo.
5. BRouter snapping, Snap all, review panel.
6. Overpass footpath overlay and snapping anchors to paths.
7. Range tools (cut / move / straighten / re-snap).
8. Recording import and "replace with recording".
9. PWA manifest, mobile layout pass, GitHub Pages deploy via GitHub Actions.

## Error handling
- BRouter or Overpass fails or times out: the segment stays straight and shows a "couldn't snap" badge with a retry. Requests are throttled (one at a time, cached) to respect the public servers.
- Malformed GPX: a clear message, nothing is lost. Files with no track use `rte`, then `wpt`.
- Unsaved changes: warn before closing the tab.

## Verification
- `npm test`: unit tests for parse/serialize round-trip (Nayland → 60 points, name "Nayland 19"), geometry functions, every route operation, undo/redo, and the deviation rules (with mocked BRouter responses).
- `npm run dev`, load `Nayland 19.gpx` in the browser: the route shows with 60 anchors, Snap all runs, flagged segments appear in the review panel, and export produces a GPX with several hundred points following the paths.
- Playwright e2e: import the fixture → snap all (BRouter mocked) → export → check the downloaded file parses and is denser.
- Real-world check: import your Strava recording of today's Nayland walk. The quality score (average distance from route to recording) should fall a lot, aiming for < 15 m. Then import the fixed GPX into AllTrails on your phone and check it lines up with the footpaths.
