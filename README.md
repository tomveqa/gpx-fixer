# GPX Fixer

Old hand-plotted GPX routes join widely spaced points with straight lines that cut across fields, so apps like AllTrails keep saying you're off route. GPX Fixer keeps your points where they are and moves only the lines between them onto the real footpaths. You check every change before you export.

## Using it

1. **Open GPX**: pick a `.gpx` file, or drop one onto the map. Pick or drop several at once and they all go into **My routes**.
2. **Snap all to paths**: each straight section is routed along footpaths, bridleways and lanes using current OpenStreetMap data.
3. **Check the route card.** Any section that changed a lot (a long detour, or a point far from any path) is listed under *Needs checking*:
   - **Show** zooms to it. The original line is shown as a grey dotted line.
   - **Keep** accepts the new path.
   - **Straight line** puts back the original straight section (for field crossings that aren't mapped).
   - **Add a point** puts a new point in the middle. Drag it onto the path the route should take.
4. **Optimise points** (optional, on the route card). AllTrails, like most apps, joins a track's points with straight lines. So the exported track needs enough points to keep every straight line on the path, and no more. Once every section follows the paths and nothing needs checking, this keeps the fewest points that stay within 3 m of the path. Every kept point sits on the path. A route of 273 points typically becomes about 130. The kept points show as small yellow dots. **Use these points** accepts them, and undo puts the old ones back. You can change the distance (1, 3 or 5 m) in Settings.
5. **Export GPX** saves `<name> (fixed).gpx`. It holds the track, which is the line AllTrails follows, plus any named waypoints. On a phone, export opens the share sheet, so you can save the file to Files/iCloud or open it in AllTrails. Once you've connected your GPX folder in **My routes** (desktop Chrome or Edge), Export also offers **Save in your GPX folder**.

   There are no separate route points in the file: AllTrails joins them onto the track as extra straight lines.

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
| Add a named waypoint (car park, pub, stile…) | Right-click the map (long-press on a phone) → *Add a waypoint here*. Drag it to move it, tap it to rename or delete it. |
| Undo / redo | <kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd> |

### Making a route by walking it

The two buttons under the layers button (top right) are for walking:

- **◎ My location** shows where you are and follows you. Drag the map to stop following, and tap again to follow again. In **Draw** mode an **Add my position** button puts a point where you're standing.
- **● Record a walk** records your walk as a route, either a new one or carrying on the open route. A bar shows the time and distance, with **Pause** and **Finish**. When you finish, you choose:
  - **Keep as walked**: keeps exactly the line you walked.
  - **Make it follow the mapped paths**: puts it onto the paths. Your walk stays visible in purple to compare.

The walk is saved as you go, so a reload or a crash doesn't lose it.

**On an iPhone:** web pages can't record while the screen is locked or another app is open. The app keeps the screen awake while you record, which uses battery. For long walks, record in AllTrails or Strava and import the recording afterwards.

### My routes

**My routes** (top bar) lists every route you've opened or drawn, saved in this browser as you work. Each one shows its distance and where it's got to: *59 straight*, *3 to check*, *Fixed ✓*, *Exported 6 Dec*. Tap a route to open it. You can also rename, export or delete it from there. **Import GPX files…** adds several files at once.

On a computer with Chrome or Edge, **Choose folder…** connects your GPX folder (for example `iCloudDrive\GPX Files`). Its files are listed so you can open them, and Export can save `<name> (fixed).gpx` back into the same folder. The browser asks for permission again after a restart; press **Reconnect**. On an iPhone, import and export use the Files app instead.

Routes are kept on this device only, so export anything you want to keep elsewhere.

### Height, walking time and markers

- **Elevation** on the route card shows the height profile, the total climb and descent, and the highest and lowest points. Hover over it or drag along it to see the spot on the map. Heights come from Open-Meteo's free elevation service and are saved on your device.
- **Walking time** uses Naismith's rule: 5 km/h, plus 10 minutes for every 100 m of climbing.
- **Mile (or km) markers** and **direction arrows** are drawn along the route. Switch either off in the layers menu.

### Using a recording of the walk

If you've walked the route and recorded it (Strava: open the activity on strava.com → **⋯** → **Export GPX**), use **Add recording**. It appears in purple. Select a section and press **Use my recording** to copy exactly what you walked. The route card also shows the *Average gap to recording*, which tells you how closely the fixed route matches where you actually went.

### Is the route on public rights of way?

Where the route runs along a public right of way it gets a coloured edge in the waymark colour: yellow for a footpath, blue for a bridleway, red for a byway. Your route always stays on top. The route card shows **On public rights of way** as a percentage, with a breakdown. Tap a section to see what it's mostly on.

### Footpath data is saved

The footpath map is downloaded the first time you look at an area and then saved in the browser, so it appears instantly next time, even when the free footpath servers are down. The route card shows when the data for your route was downloaded. **Update footpaths here** downloads a fresh copy, which is useful if a path has changed. Areas older than 60 days update on their own in the background. **Settings → Clear all saved footpaths** deletes the saved copy.

### The route card

Tap the card's header to fold it into a slim bar, so you can see the whole map. Each section (stats, elevation, needs checking, waypoints, key, footpath data & tips) opens and closes on its own. The app remembers both.

### Settings (⚙)

- **Distances in**: miles (the default) or kilometres. You can also tap the distance on the route card to switch.
- **Optimise points keeps the line within**: 1, 3 (the default) or 5 m of the path. A smaller distance keeps more points.
- **New sections follow paths**: sections you draw or change are snapped automatically.
- **Points jump onto nearby paths**: turn off to place points freely.
- **Routing style**: *Walking* prefers footpaths; *Shortest* takes any way.
- **OS Data Hub API key**: adds an Ordnance Survey map layer (free key from [osdatahub.os.uk](https://osdatahub.os.uk)). The key is kept only in your browser.

Your work is saved in **My routes** as you go, so you can close the tab and carry on later.

## Where the data comes from

- **Paths and snapping:** [OpenStreetMap](https://www.openstreetmap.org), routed by the free public [BRouter](https://brouter.de) server. The footpath overlay comes from the public Overpass API and is saved on your device after the first download. These are free community services, so they're sometimes busy. If so, the app tells you and you can try again.
- **Heights:** the [Open-Meteo](https://open-meteo.com) elevation API (Copernicus terrain data).
- **Maps:** OpenStreetMap, OpenTopoMap, Esri satellite imagery, and optionally Ordnance Survey.

Your GPX files never leave your device. Only coordinates are sent to the routing, footpath and elevation services.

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
- `routing/`: the BRouter client, background snapper and change review. *Optimise points* is `thinRoute` in `model/route.ts`.
- `location/`: following your position and recording walks.
- `elevation/`: the height profile and walking time.
- `library/`: *My routes* and the connected GPX folder.
- `storage/db.ts`: the shared IndexedDB store.
- `paths/overpass.ts`: the footpath network.
- `map/`: the Leaflet layers.
- `ui/`: the panels and file handling.

### Publishing on GitHub Pages (so it works on your phone)

1. Create a new repository on GitHub and push this folder to its `main` branch.
2. In the repository go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Each push to `main` runs the tests and publishes the site at `https://<your-username>.github.io/<repo-name>/`.
4. On the iPhone, open that address in Safari → **Share** → **Add to Home Screen**.
