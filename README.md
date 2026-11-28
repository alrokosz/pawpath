# Pawpath

**[Live demo: alexrokosz.com/pawpath](https://www.alexrokosz.com/pawpath)**

![Pawpath: a North Loop map with building and tree shadows, a planned walk, and the sun-arc dial](docs/screenshot.jpg)

When and where to walk the dog in Minneapolis's North Loop. Pawpath models building and
tree shade (from LiDAR) and sidewalk temperatures through the day, then plans walks that keep
paws comfortable: the coolest sidewalks when it's hot, the warmest when it's cold.

It's a portfolio project focused on interaction and animation, built with React and
[Motion](https://motion.dev):

- **One motion value drives everything.** Drag the sun along its real path for the day, and
  shadows, sidewalk colours, the sky tint and even the UI's drop shadows follow, with no React
  re-renders while scrubbing.
- **Preview a walk.** A dog walks the route at pace while the clock advances, so you see the
  shade you'd actually meet along the way.
- **Routes morph instead of swapping.** Shared streets stay put and only the detour moves.
- **Draw your own walk.** Freehand ink snaps onto the nearest sidewalks and paths.

## Run

```sh
npm install
npm run dev
```

## Data

Building footprints and walkable paths come from OpenStreetMap (© OpenStreetMap contributors);
building heights and trees come from LiDAR (see below). To refresh the OpenStreetMap data:

```sh
node scripts/fetch-buildings.mjs
node scripts/fetch-streets.mjs
```

Weather comes from [Open-Meteo](https://open-meteo.com) at runtime (no key needed). If that
request fails, the app falls back to a clear day at Minneapolis's normal temperatures for the month.

Many buildings have no height tag. The script falls back to `building:levels`, and
otherwise uses a default height (see the counts it prints).

## Architecture

- `src/state/time.tsx`: a single `timeOfDay` MotionValue that everything subscribes to.
  Scrubbing causes no React re-renders. In dev, read `__commits` in the console to check.
- `src/components/SunDial.tsx`: drag the sun along today's real solar path. Release uses
  inertia that snaps to 15-minute marks. Supports keyboard and ARIA.
- `src/map/ShadowLayer.ts`: projects building shadows onto a canvas over MapLibre, with
  one fill per frame so overlapping shadows don't double-darken.
- `src/lib/shadows.ts`, `src/lib/time.ts`: shadow geometry and sun position (suncalc v2).
- `src/workers/exposure.worker.ts`: for each ~10 m piece of street, works out sun or shade
  every 5 minutes (ray against building footprints) and runs the thermal model. It takes
  about 300 ms, once per day.
- `src/lib/thermal.ts`: surface temperature = air + absorbed sun ÷ heat loss, with a lag that
  depends on the surface (thermal mass). Also defines the paw-safety bands.
- `src/map/HeatLayer.ts`: colours streets by temperature at the current time.
- `src/lib/routing.ts`: loop planner, run in the worker. The cost of each street depends on
  the time you'd reach it, and loops come from triangles of waypoints in 12 directions,
  keeping 3 that differ from each other. Takes about 20–35 ms.
- `src/state/walks.tsx`: a walk's progress is `(timeOfDay − depart) / duration`. Preview just
  animates the clock, so the dial can interrupt or scrub a walk.
- `src/components/Sheet.tsx`: draggable bottom sheet. Its `y` sets the map's padding on every
  frame.
- `src/components/Walks.tsx`: route cards expand into the detail view via `layoutId`, with a
  temperature-along-the-walk chart.
- `src/map/RouteOverlay.ts`: SVG layer for routes (drawn in with Motion `pathLength`), the
  start pin, the walking dog and its paw prints.
- `src/lib/dog.ts`, `src/lib/dogRig.ts`, `src/components/DogAvatar.tsx`: the procedural dog.
  Breed sets body comfort (air plus sun on the coat), which changes routes, best windows and
  the dog's mood. It's drawn from numeric shape parameters, so changing breed springs the
  parameters and morphs the drawing. Breathing and panting, shivering, tail wag or tuck, paw
  lifts, blinking and breath vapor are all animated in code; the ears lag the head through
  chained springs.
- `src/components/PawInspector.tsx`: hold the map to "paw test" a spot. A ring fills in that
  spot's pavement color, then a card springs open from the press point with a live
  temperature, the 7-second hand test, and the spot's temperature through the day, with a
  dot that follows the dial.
- `src/lib/units.ts`: the model works in °C; the display is Fahrenheit by default (one-line
  switch).
- Dial "magnetism": inertia `modifyTarget` pulls a flick that lands near a best-walking
  window into it.

## Walk modes
- **Loops**: suggested loops from the start pin. Tap the map to move the start.
- **Draw a walk**: drag one line on the map from the start of your walk to the end. It doesn't need to be neat. The worker matches it to the network:
  1. **Tolerance.** It scales with the zoom you drew at: about 12 px of finger slop, converted to metres.
  2. **Checkpoints.** It drops a checkpoint every ~160 m along the ink. Each one snaps to the nearest node, except that a park-path node within the tolerance beats a closer street-sidewalk node.
  3. **Routing.** It routes between checkpoints with each edge's cost scaled by how far the edge strays from the ink. Anything within half the tolerance counts as on the line, and the cost climbs quadratically beyond that. Off-street ways (park paths, trails, plazas, non-sidewalk footways; see `offStreet` in `fetch-streets.mjs`) cost 25% less, so they win wherever the ink is ambiguous.
  4. **Cleanup.** It removes out-and-back spurs and short accidental cycles.

  If you finish near where you started, it's treated as a loop. When the match comes back, each ink point springs onto the matched route while the real route draws in underneath, and then the ink fades out.

**Drag to adjust.** You can grab a matched route anywhere and drag it onto the path you meant. `lib/stroke.ts` bends the original ink toward the drop point with a cosine falloff, over a window that grows with how far you pulled. That point becomes a **pin** the re-match must pass through, and pins from earlier adjustments are kept. While dragging, a dashed preview curves through the pointer. When the new route arrives, the old line fades out as a ghost so you can see what moved.

The modelled area (`BBOX` in `scripts/overpass.mjs`, shared by both fetch scripts) extends past the North Loop to cover Boom Island, Nicollet Island, both bridge ends and the east-bank paths. A bridge whose far side is outside the data is a bridge to nowhere for the router.

`scripts/connect-gaps.mjs` (run automatically by `fetch-streets.mjs`) joins dead-end ways to any walkway within 15 m. OSM paths often stop just short of the trail or sidewalk they obviously meet, and without a link the router treats the gap as a wall.

Every route detail view has:
- **A scrubbable profile.** Drag across it to read sidewalk vs adjacent road (asphalt) temperature at that point. A probe dot tracks the spot on the map. When you're not scrubbing, the readout shows route averages. Road temperatures come from a second thermal simulation per piece, run with asphalt properties under the same sun and shade history.
- **"When to go".** The worker re-scores the exact same route for each departure time in 10-minute steps through daylight, using your dog's comfort settings. Tapping a bar re-scores the route at that time and springs the clock there.

On wide screens the controls dock as a right-hand side panel, and the map padding keeps routes centered in the area beside it. On phones they stay a draggable bottom sheet.

## Production build & first paint

`npm run build` does three things:

1. **Client build:** MapLibre is its own chunk, loaded after mount. Its tile worker is bundled via `?worker&url` + `setWorkerUrl`; without that, production builds have no basemap.
2. **Server-render of `<App/>`:** `src/entry-server.tsx` renders the app to HTML.
3. **Prerender:** `scripts/prerender.mjs` writes that HTML into `dist/index.html`, in place of the hand-written skeleton that `npm run dev` shows.

The first frame is plain HTML + CSS. Build-time values (the clock, readings) show blurred until the app takes over. The entry script is only requested once the browser reports the first paint, so it can't delay it. The client mounts fresh over the prerender (`createRoot`), not `hydrateRoot`: the prerender's clock and sun are from build time and would never match.

To measure performance, use the production build: `npm run build && npx vite preview`. The dev server serves hundreds of unbundled modules and makes Lighthouse numbers meaningless.

**Basemap trimming** (`trimStyle` in `MapView.tsx`): the basemap drops what this app doesn't use:
- its own buildings (we draw ours, with shadows);
- shields, airports, glaciers, and country/state labels;
- town/city dot icons that only appear below zoom 10.

That removes the sprite download and some WebGL shader programs. Text labels start hidden and are switched on just after the first frame, so their shaders compile in a later task instead of extending the first-frame freeze. MapLibre's shader compilation is the main remaining load-time main-thread cost. It's much slower in GPU-less headless Chrome (Lighthouse, PageSpeed) than on real devices.

## Route morph

Switching between loops morphs the line from one route to the other, instead of fading one and drawing the next. This happens whether you hover from card to card, page with ‹ › in the detail view, or tap a faint loop on the map. `src/lib/morph.ts` diffs the two routes:
- It finds the longest common run of shared street vertices, trying both directions.
- It pins those points in place, so streets both loops use don't move.
- It resamples each differing stretch to equal point counts and interpolates.

Each point eases on a slightly delayed clock, so the change sweeps along the route in walking order. In-flight shapes are lightly smoothed (zero smoothing at both ends).

The same morph runs when loops are re-planned: moving the start pin, or a new duration (loop *n* reshapes into the new loop *n*). It also runs on the card thumbnails. One focus line in the overlay does the switching, and it can be interrupted: switching again mid-morph starts from wherever the line is. Under reduced motion, lines switch instantly.

## Data area

`scripts/area.mjs` holds the walking area: an outline drawn in the app on 2026-11-27 (North Loop, downtown to ~12th St, Nicollet Island, St. Anthony Main/Marcy-Holmes to I-35W, NE up to Broadway), grown by 150 m. The fetch scripts use its bounding box for Overpass and clip streets, buildings and tree crowns to the outline itself.

## Building heights and trees (LiDAR)

Building heights and tree crowns come from the USGS 3DEP LiDAR flown over the Twin Cities in 2022 (public domain). They're read from the cloud-optimised copy on AWS (`usgs-lidar-public/MN_CentralMissRiver_4_B22`), so only the points inside the area are fetched.

```sh
python3 -m venv .venv && .venv/bin/pip install "laspy[lazrs]" numpy scipy pillow
node scripts/fetch-buildings.mjs && node scripts/fetch-streets.mjs   # OSM footprints + paths
.venv/bin/python -I scripts/lidar/grids.py lidar-grids.npz           # slow: ~15 min, 1 m grids
.venv/bin/python -I scripts/lidar/derive.py lidar-grids.npz          # fast: heights + crowns
```

- **Buildings:** each OSM footprint gets the 75th-percentile height above ground of the LiDAR returns inside it. This replaces OSM's height tags and the 12 m default.
- **Trees:** this collection only labels ground, so vegetation is found as returns more than 2.5 m above ground and outside any footprint, coming from multi-return pulses (leaves and branches split the laser beam; roofs and poles don't). Thin features such as wires are removed. Each crown is a circle at a local maximum of the canopy height model.
- **Deciduous vs evergreen:** the flights were leaf-off, so bare deciduous crowns let many pulses through to the ground and conifers don't. A crown with a low ground-penetration share counts as evergreen.

In the app, each crown is a disc between ~35% of its height and its top. It casts a capsule-shaped shadow that's partly see-through. Deciduous crowns let ~15% of direct sun through in full leaf and ~55% when bare. Leaf-out (late April to late May) and leaf drop (late September to early November) ease between those values by date, using Minneapolis timing. Evergreens let ~20% through all year. The street-shade model uses the same rays, so `sunlit` is a 0–255 fraction rather than on/off.

## Saved walks

The ☆ in a walk's details saves it under a name you choose, and the **Saved** tab lists your saved walks scored for the current time. Each one is stored in `localStorage` (`pawpath.favorites`) as its shape (lng/lat), not as street-graph ids. When shown, it's re-matched to the streets with the same matcher as drawn walks, so saved walks survive data updates such as a new area or re-fetched paths.

Recommended walks that everyone sees live in `public/data/recommended.json`: an id starting `rec-`, a name, a one-line blurb, and coords. They're listed first in the Saved tab, scored the same way, and can't be un-starred. To add one, draw or open the walk in the app, save it, then copy its `coords` from `localStorage["pawpath.favorites"]` into the file.

## Other days, and walking it the other way

The chips above the dial pick the day: today or one of the next four. Changing day recomputes the sun path, the trees' leaf cover and that day's forecast in the worker, which takes a few seconds. The map keeps showing the previous day until the new one is ready, and days already viewed are cached, so switching back is instant. If the forecast can't be fetched, the weather falls back to Minneapolis monthly normals, and the app says so.

⇄ in a walk's details reverses it. It's re-scored, since you reach each stretch at a different time. Chevrons on the map show the walking direction and swing round when you reverse. The direction sticks through re-plans (a new time or a new day).

## Deployment

Pawpath is served at [alexrokosz.com/pawpath](https://alexrokosz.com/pawpath). It is its own Vercel project, and the portfolio site rewrites `/pawpath/*` to it. `vercel.json` builds it with `PAWPATH_BASE=/pawpath/`, so every asset and data URL lives under `/pawpath/`. The rewrite there maps those paths back onto the build output, so the deployment also works at its own `*.vercel.app` address. Running `npm run dev` on its own still serves at `/`.

## License

The code is MIT licensed (see [LICENSE](LICENSE)). The data has its own terms:

- Street and building data in `public/data/` derived from OpenStreetMap: © OpenStreetMap
  contributors, available under the [Open Database License](https://opendatacommons.org/licenses/odbl/).
- Building heights and tree crowns: derived from USGS 3DEP LiDAR (public domain).
- Weather: [Open-Meteo](https://open-meteo.com) (CC BY 4.0), fetched at runtime.
- Basemap: [OpenFreeMap](https://openfreemap.org), with OpenStreetMap data.
