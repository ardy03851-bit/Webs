# Pigment — an iPad drawing studio with a hand-written brush engine

A single-page art app tuned for iPad + Apple Pencil. No frameworks, no build step,
no external assets, no drawing library: **every brush mark is computed in this
repo's own code** (`js/engine/`, ~3.7k lines).

```
npm start        # serve on :5173 (bind 0.0.0.0 — works from an iPad on the same network)
npm test         # 82 tests: engine maths, render pipeline, booted app, pointer rules, CSS contract
npm run bench    # per-brush cost table (headless, software rasteriser)
```

Open `http://<host>:5173/` in Safari, then **Share → Add to Home Screen** for a
standalone, status-bar-free canvas. Rotate to landscape; the rail, stage and tuner
re-flow around the safe areas.

---

## Why the engine is the interesting part

A brush is not one algorithm, so the engine has eight *material models* instead of
one stamp renderer, and 31 presets built out of 67 parameters that all stay live
while you draw.

| Mode | What it models | Used by |
| --- | --- | --- |
| `ribbon` | swept ellipse footprint, keeps the tip's shape and drag lag | fineliners, brush pens, broad nibs, dip pen, markers, highlighter |
| `bristle` | persistent bristle trails inside one ferrule, individual wear | graphite, charcoal, conte, silverpoint |
| `stamp` | soft sprites placed along an arc-spaced walk | round, flat, filbert, acrylic |
| `airbrush` | time-driven particle spray (rate, speckle, scatter) | airbrush, speckle, spatter |
| `watercolor` | low-alpha wet blobs + rim darkening, granulation, bleed | wc-round, wc-wash, wc-mop, sumi |
| `impasto` | opaque paint whose **alpha doubles as a height field**, lit at commit | gouache, impasto, knife |
| `smudge` | re-deposits the pixels underneath, offset along the stroke | finger, stump |
| `eraser` | same sprites, `destination-out` | eraser, kneaded |

### Per-stroke dynamics

Each input sample carries pressure, tilt, azimuth, velocity and timestamp, and every
one of those drives something separately:

- **Response curves** (`curves.js`) — pressure → size, → opacity, → hardness, each
  with its own exponent, so a 0.1 Pencil tap and a 1.0 Pencil press behave like two
  different tools rather than one tool at two sizes.
- **Velocity** — fast strokes thin out and go dry (`speedSize`, `speedAlpha`), slow
  strokes pool and bloom (`blooms`), exactly as ink and water do.
- **Tilt / altitude** — lays the tip down: roundness flattens and the nib angle takes
  over, so a real side-shading pencil stroke widens without changing the size slider.
- **Azimuth** — directional grain in the tooth and the bristle spread.
- **Entry taper** — the first millimetres open up, so strokes start with a point.
- **Stabiliser** (`stabilizer.js`) — position smoothing (0–100), directional smoothing
  (a separate low-pass on velocity, which is what actually kills wobble in ink),
  plus optional dead-zone + exponential lag for the "steady stroke" feel.
- **Jitter** — size, hue, saturation and value wander on a seeded hash per stamp, so
  a brush is reproducible inside one stroke and varied between strokes. Passing
  `seed` to `ArtDocument.beginStroke()` pins that randomness and reproduces a mark
  byte for byte — which is what makes the render suite deterministic (and what would
  back a stroke-replay feature).
- **Flow vs opacity** — flow accumulates *within* a stroke (build-up or clamped),
  opacity is applied *once at commit* by the compositor, which is the only way
  uniform-opacity marks can work while still letting bristle trails overlap.

### Paper and material

- Six paper surfaces (`textures.js`), each a 512² seamless tile of fibre + tooth
  bumps generated procedurally, exposed as a repeating pattern for the tooth pass and
  as a scalar for granulation.
- **Subtractive colour mixing** (`color.js`) — overlapping paint darkens towards a
  mixed pigment instead of clipping to white, plus wet-on-wet: while a stroke is wet,
  impasto paint samples what is already on the layer underneath and blends into it.
- **Tip sprites** are built per (size, hardness, colour, shape) and cached — the sprite
  is a product of a radial profile, a bristle mask, noise breakup and edge feather, so
  no two brushes share a footprint even when they share a size.
- **Post passes** run once per stroke over the dirty box only: `relief` (lighting the
  impasto height field from an adjustable light angle), `wash` (edge darkening,
  granulation pooling, bleed) and `tooth` (paper grain eating the low spots of a mark).

### Compositing model

Strokes never draw into a layer. They draw into a document-sized **scratch** canvas:

```
pointer samples ─► stabiliser ─► dynamics ─► emitter ─► Painter ─► scratch
                                                                     │
             layer  ◄── blend + opacity blit ◄── post passes ◄───────┘
```

That single decision buys four things: uniform-opacity modes for free, live
before/after snapshots for undo, clean rectangle-based history, and a preview path
that is exactly the commit path (what you see while drawing is what lands).

History is a bounded ring — 26 strokes, ~44 MB ceiling, byte-accounted — because a
canvas-backed page on iOS is evicted under memory pressure long before that.

### Frame cost

The settled stack (paper + layers) is cached into a base bitmap and only rebuilt when
the view, layers or paper change, so **a live stroke costs two `drawImage` blits per
frame** regardless of layer count. Canvas DPR is clamped and the document resolution
is solved down from a per-device pixel budget until it fits (`pixelBudget()` in
`js/app.js`) — that is what keeps a 4-layer sketch alive on an older iPad.

---

## Input rules

The app reads the device on boot and publishes it as `html[data-input]`
(`touch` | `mouse`) plus a viewport bucket in `html[data-size]`
(`tiny` | `compact` | `roomy`), and the stylesheet ships a density profile for
each — thumb-sized targets on a tablet, visibly tighter chrome for a mouse and a
narrow window.

- **Touch** — finger drawing is enabled on first run (so the app is never dead on
  arrival) and the moment a real Apple Pencil is seen it switches itself off for
  palm rejection, once, with a toast. Both are reversible from the dock.
- **Mouse / trackpad** — left-drag paints with pressure derived from speed,
  right- or middle-drag pans, scroll pans, `⌘`/Ctrl-scroll zooms at the cursor, and
  the system cursor only disappears while a pointer is hovering the stage (the
  overlay draws a live tip outline in its place).


- `pointerType === 'pen'` always paints. Touch paints only when *Finger draw* is on,
  so palm touches can never mark the canvas.
- Two fingers mean **navigate, never draw**: they pan and pinch-zoom around the finger
  centroid. A pencil stroke already in flight is *left alone*, so you can paint with
  the Pencil and steer the canvas with a free hand at the same time. A finger stroke
  hands over to the gesture instead.
- A Pencil that leaves and returns mid-air keeps its stroke; `pointerleave`/`blur` and
  a window-level `pointerup` guarantee no phantom finger is ever left in the map.
- No pressure (mouse, older touch) gets pressure derived from speed and curvature, so
  the dynamic response curves keep working on a trackpad.
- The cursor is a live tip outline drawn from the current brush sprite (a crosshair in
  picker mode, the OS cursor hidden over the stage).
- The HUD reads the stroke back at you: live pressure / tilt / speed bars, then dabs
  emitted, which post passes ran, and milliseconds for the last commit.

## Layout

Three panes, all reachable without a keyboard: brush rail, stage, tuner (Engine /
Surface / Stack tabs), plus a tool dock. Sheets, not modals: brush library, layer
stack and symmetry open as sliding sheets that keep the canvas visible. Portrait
re-flows the rail to a horizontal strip.

`[` / `]` size · `b` `e` `i` tools · `0` fit · `+` `-` zoom · `⌘Z` / `⇧⌘Z` undo ·
`Esc` close sheet

## Layout of the code

```
index.html              shell — the only script tag is js/app.js
manifest.webmanifest    standalone/home-screen metadata
css/studio.css          theme, safe areas, touch rules
js/app.js               controller: tools, gestures, panels, frame loop
js/input/pointer.js     Pointer Events → normalised samples + pinch/pan
js/engine/
  document.js           layers, scratch, commit, history ring, paper
  stroke.js             sample → attributes → dabs/segments, bbox, symmetry
  paint.js              the eight render modes, one sink
  brushes.js            31 presets in 6 groups
  params.js             67 parameter definitions, ranges, visibility rules
  curves.js             response curves, easing, profile maths
  textures.js           tip sprites, DabCache, paper tiles
  noise.js              value/gradient noise, scratch noise
  passes.js             relief, wet edges, tooth
  imageops.js           blur, box ops, blend helpers (prefix-sum blur)
  color.js              hsv/hex, subtractive mixing, Kubelka-Munk-ish pigment blend
  stabilizer.js         smoothing, lag, direction filter
  viewport.js           pan/zoom transform, fit, clamping
  thumbs.js             library previews (real strokes, tiny canvases)
  util.js               clamp/lerp/hash/now
js/ui/                  rail, tuner, colour picker, layers, DOM helpers
tests/                  engine, pipeline, booted-app and pointer suites + a DOM shim
```

## Tests

`npm test` runs five suites headlessly, and every stroke is seeded from a fixed number, so the suite is deterministic. There is no browser in the loop:
`tests/fake-canvas.mjs` is a software 2D rasteriser (affine `drawImage`, blend modes,
`getImageData`, patterns, gradients) and `tests/dom-shim.mjs` builds a DOM from the
real `index.html`, so a typo'd element id fails a test instead of failing silently.

- `engine.test.mjs` — 26 cases of pure maths: curves, noise determinism, colour mixing,
  stabiliser, sprite profiles, bbox clamping, preset integrity.
- `render.test.mjs` — the real pipeline: every preset must paint through
  scratch → post passes → commit, symmetry must cover mirrored quadrants, eraser must
  remove pixels, history must undo/redo, blend and opacity must survive commit.
- `app.test.mjs` — boots `js/app.js` for real and drives it: pencil samples reach a
  layer, held strokes tick, tuner/dock/rail/layer/symmetry controls write state,
  undo/redo, export, prefs round-trip through `localStorage`, new sheet, palm
  rejection learning, icon markup, and the boot-failure path.
- `pointer.test.mjs` — the tablet and mouse rules above, on synthetic pointer events.
- `css.test.mjs` — the contract the shim cannot execute: the stylesheet parses, every
  class the app renders has a rule, every `is-*` state it toggles has a visual
  consequence, decorative overlays are `pointer-events: none`, and density profiles
  win the cascade against the no-JS fallback.

## Deliberate limits

- Artwork is not auto-saved; preferences, custom brushes and the paper/tool state are.
  Export writes a PNG. (Local file persistence on iOS Safari is a whole other budget.)
- History is bounded (26 strokes) by design; long undo chains belong in layers.
- `multiply` and `source-over` are the only blend modes used on purpose — the rest are
  inconsistent between WebKit and the commit path this engine depends on.
- Symmetry supports mirror-x/y/quad/radial. Freehand rotoscopy, perspective guides and
  animation are out of scope for a "simple art website".
