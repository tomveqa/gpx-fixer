# GPX Fixer

Old hand-plotted GPX routes join widely spaced points with straight lines that cut across fields, so apps like AllTrails keep saying you're off route. GPX Fixer keeps your points where they are and moves only the lines between them onto the real footpaths. You check every change before you export.

## Using it

1. **Open GPX**: pick a `.gpx` file, or drop one onto the map.
2. **Snap all to paths**: each straight section is routed along footpaths, bridleways and lanes using current OpenStreetMap data.
3. **Check the route card.** Any section that changed a lot (a long detour, or a point far from any path) is listed under *Needs checking*:
   - **Show** zooms to it. The original line is shown as a grey dotted line.
   - **Keep** accepts the new path.
   - **Straight line** puts back the original straight section (for field crossings that aren't mapped).
   - **Add a point** puts a new point in the middle. Drag it onto the path the route should take.
4. **Export GPX** saves `<name> (fixed).gpx`. On a phone this opens the share sheet, so you can save it to Files/iCloud or open it in AllTrails.

### Editing

| To… | Do this |
| --- | --- |
| Move a point | Drag it. It jumps onto a path within 25 m. Hold <kbd>Alt</kbd> to place it exactly. |
| Add a point | Tap the route line → *Add a point here* |
| Delete a point | Right-click it (long-press on a phone), or select it and press <kbd>Delete</kbd> |
| Cut, move or re-snap a stretch | **Select section** → tap the first and last points → use the buttons, or drag the yellow handle to move the whole stretch |
| Extend the route / draw a new one | **Draw** → tap the map |
| Change where a circular walk starts | Tap a point → *Start the walk here* |
| Reverse the direction | Tap the start or finish → *Reverse the direction* |
| Undo / redo | <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd> |

### Using a recording of the walk

If you've walked the route and recorded it (Strava: open the activity on strava.com → **⋯** → **Export GPX**), use **Add recording**. It appears in purple. Select a section and press **Use my recording** to copy exactly what you walked. The route card also shows the *Average gap to recording*, which tells you how closely the fixed route matches where you actually went.

### Is the route on public rights of way?

Where the route runs along a public right of way it gets a coloured edge in the waymark colour: yellow for a footpath, blue for a bridleway, red for a byway. Your route always stays on top. The route card shows **On public rights of way** as a percentage, with a breakdown. Tap a section to see what it's mostly on.

### Footpath data is saved

The footpath map is downloaded the first time you look at an area and then saved in the browser, so it appears instantly next time, even when the free footpath servers are down. The route card shows when the data for your route was downloaded. **Update footpaths here** downloads a fresh copy, which is useful if a path has changed. Areas older than 60 days update on their own in the background. **Settings → Clear all saved footpaths** deletes the saved copy.

### Settings (⚙)

- **New sections follow paths**: sections you draw or change are snapped automatically.
- **Points jump onto nearby paths**: turn off to place points freely.
- **Routing style**: *Walking* prefers footpaths; *Shortest* takes any way.
- **OS Data Hub API key**: adds an Ordnance Survey map layer (free key from [osdatahub.os.uk](https://osdatahub.os.uk)). The key is kept only in your browser.

Your work is saved in the browser as you go, so you can close the tab and carry on later.

## Where the data comes from

- **Paths and snapping:** [OpenStreetMap](https://www.openstreetmap.org), routed by the free public [BRouter](https://brouter.de) server. The footpath overlay comes from the public Overpass API and is saved on your device after the first download. These are free community services, so they're sometimes busy. If so, the app tells you and you can try again.
- **Maps:** OpenStreetMap, OpenTopoMap, Esri satellite imagery, and optionally Ordnance Survey.

Your GPX files never leave your device. Only coordinates are sent to the routing and footpath services.

## Development

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (Vitest)
npm run e2e        # browser tests (Playwright, routing servers mocked)
npm run build      # production build in dist/
```

The code is in `src/`:

- `gpx/`: GPX reading and writing.
- `geo/geometry.ts`: distances, projections, simplification.
- `model/route.ts`: the route model. It holds the anchors and sections, and every edit is a pure function, so undo comes free.
- `routing/`: the BRouter client, background snapper and change review.
- `paths/overpass.ts`: the footpath network.
- `map/`: the Leaflet layers.
- `ui/`: the panels and file handling.

### Publishing on GitHub Pages (so it works on your phone)

1. Create a new repository on GitHub and push this folder to its `main` branch.
2. In the repository go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Each push to `main` runs the tests and publishes the site at `https://<your-username>.github.io/<repo-name>/`.
4. On the iPhone, open that address in Safari → **Share** → **Add to Home Screen**.
