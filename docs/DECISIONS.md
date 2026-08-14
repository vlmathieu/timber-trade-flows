# Decision history

Why this map is built the way it is — the parts that are **not** obvious from the code
or from `README.md`.

`README.md` documents *how the map works* and it does that exhaustively: the colour ramp,
the arc geometry, the dot-unit model, the two clocks. **Read it first.** This file records
what the README cannot: the chronology, the approaches that were tried and abandoned, the
root causes of bugs that were fixed, and the measurements that were taken to prove things
worked. It exists because the map was built over ~30 sessions in another repository
(`trade_network_analysis`), and that conversation history does not travel with the files.

Distilled 2026-07-26 from those sessions. Anything below is history, not a specification —
if it contradicts the code, the code wins and this file is stale.

---

## Where the map came from

Built 2025-07-25 → 2025-07-26 as `animated-trade-flows/` inside the paper repository
`trade_network_analysis`, then extracted to its own repository once it became clear it had
four consumers (personal site, lecture deck, social, paper) and none of them belonged in a
research compendium.

The visual target throughout was **CMU CREATE Lab's EarthTime**. Seven numbered rounds of
refinement, each one comparing rendered frames against that reference:

| Round | What it settled |
|---|---|
| 1–2 | dots instead of comet trails, colour ramp along the journey, speed presets, distance scale bar |
| 3 | swarm corridors, scale-bar styling, typography rebalance |
| 4 | one-journey-per-dot model, paused-mode behaviours |
| 5 | swarm width cap, dot-value control, geographic focus filtering |
| 6 | asymmetric hemisphere-aware curvature, gapless year boundaries, darker multi-stop ramp |
| 7 | reciprocal pair mirroring, distance-proportional curvature, zoom-aware dot sizing |

Then: product selector (three FAO divisions), latitude ceiling, zoom readout + reset,
M49 focus regions.

---

## Architecture decisions

### 1. ScatterplotLayer with CPU sampling — not TripsLayer

**Superseded:** deck.gl `TripsLayer`, which was the original renderer.

TripsLayer rasterises every full path each frame. At ~22k dots that is wasteful, and it
draws *comet trails*, not dots. Replaced with a `ScatterplotLayer` fed by `buildDots()` /
`sampleDots()` in `js/trips.js`: all dot metadata is pre-allocated once into flat typed
arrays (path index, phase offset, travel window, from/to RGB), and `sampleDots()` refills
positions and colours **in place** every frame. No per-frame allocation.

This bought round dots *and* the positional colour ramp in a single change. Dots waiting
for their next pass get `alpha = 0` rather than being removed, so the buffer stays a fixed
size.

The TripsLayer path lingered for a while behind a mark-type toggle ("comet mode") and was
removed entirely in the journey-model refactor below. **Do not reintroduce it** — the
colour ramp and the fixed-size buffer both depend on CPU sampling.

### 2. Generation-driven journeys — not a global year clock

**Superseded:** a master clock that advanced the year on a timer and respawned every dot at
each boundary.

Control is inverted. Each *generation* (one year's worth of departures) owns its own
departure window and flight duration. **The year advances when a generation's window
closes** — the animation is data-driven, not clock-driven. Consequences worth knowing
before you touch `frame()`:

- Generations overlap. During a transition two `ScatterplotLayer`s render at once — the old
  year's stragglers still in flight, the new year's launches. This is what removes the
  *flash* a hard reset produced at every boundary.
- Pausing the year clock does **not** freeze dots. In-flight dots finish their journeys.
- Old generations are discarded once all their dots land (checked against `durationMs`),
  which is what stops memory growing without bound.
- `setSpeed()` rescales every active generation proportionally — each keeps its place in
  its own lifecycle, so the tempo shifts without anything jumping.
- `replay()` restarts the current year's departures without changing years.

### 3. Uniform speed across routes

Per-arc travel time is proportional to path length over the longest path in the dataset,
floored at 5% of the full loop period (`particles.uniformSpeed`, `arcs.refLengthDeg`).

Without it, a transpacific dot streaks roughly 10× longer on screen than an intra-European
one in the same frame, and the dot-density encoding stops reading as density — it reads as
randomly-lengthed dashes. Turning this off is almost always a mistake.

### 4. Dot size in pixels, not metres

`particles.radiusPx`, `radiusZoomExp`, clamped by `radiusMinPx` / `radiusMaxPx`.

Sizing in metres looks correct at one latitude and wrong everywhere else: Mercator inflates
ground distance by 1/cos(lat), so a Finnish dot rendered at twice the size of an equatorial
dot **in the same frame**. Every dot in a frame is now the same pixel size, and size grows
with zoom rather than with latitude.

### 5. Colour by progress, not by region

`colors.by` still accepts `'region'`, but `'fixed'` (the pale-cream → brick-red ramp) is
the shipped default and the only mode that has been kept honest.

Region mode had a real crash: `buildDots()` never populated the `from`/`to` colour arrays
when the callbacks returned a flat `arc.color`, so `sampleDots()` dereferenced `undefined`.
Colour-by-progress also carries more information — it tells you *where in its journey* a
dot is, which is the thing the map is actually about. If you revive region mode, check
`buildDots` populates `from`/`to` first.

### 6. Latitude ceiling, not a smaller bulge cap

`arcs.latLimit` (72°) is what actually keeps arcs on the map — not `arcs.bowMax` (26°).

`bowMax` caps how far an arc bows; it says nothing about where the arc ends up. A route
already sitting at 60°N plus a 26° bulge lands at 86°N, off-frame. This bit hard when
sawnwood and panels were added: those divisions have far more high-latitude routes
(Canada, Russia, the Nordics) than roundwood does.

`latLimit` scales an offending path's *whole* deviation down until its worst point sits on
the limit — flattening the arc without changing its shape. Capping the two curvature terms
separately was tried and rejected: they stack to twice the limit.

### 7. Controlled deck.gl `viewState` — not `initialViewState`

`initialViewState` is read **once**, at initialisation. deck.gl silently ignores later
changes to it, which is why the first zoom-reset button updated its own label and moved
nothing.

The app now owns a `viewState` object and passes it via `setProps()`. `homeView()`
centralises the default camera so the reset target is defined in exactly one place.
A `viewDirty` flag suppresses redundant `viewState` pushes on frames where the camera did
not move — worth ~5% frame rate and more than half the per-frame sample time.

### 8. One payload for all three products

All three FAO divisions ship in `data/flows.js` (1.9 MB). Switching products is instant and
makes no network request.

Switching is a **full rebuild** of everything derived from the data — `buildTables()`,
`computeReciprocity()`, `pathCache.clear()`, `recomputePacing()`, `departCarry` cleared,
generations discarded — because it is a different dataset, not a different view of one
dataset. Stale carry-over between products was the bug this prevents.

### 9. M49 focus regions

**Superseded:** five hand-picked focus sets (World / China / Russia / Europe / USA).

Replaced with the UN Statistics Division's official M49 geographic classification, so the
regions match the ones UN trade statistics are published against. Notes that will otherwise
surprise you:

- Natural Earth's `SUBREGION` field **diverges from official M49 in 13 assignments**. The
  groups here were rebuilt from the UNSD source, not from Natural Earth.
- **Russia is in Europe** (M49 Eastern Europe). This deliberately reverses the earlier
  hand-picked definition, which excluded it.
- M49 is not exhaustive at this level: Western Asia, Northern Africa and Central Asia have
  no group here. See "Known gaps".
- Taiwan (TWN) is in M49 Eastern Asia but **absent from `data/centroids.csv`**, so it
  cannot join any focus set. Add the centroid first if you need it.
- Focus is a **bidirectional endpoint test** — an arc lights up if *either* end is in the
  selected region.
- `cfg.focus.order` / `labels` / `sets` are three parallel objects. They must stay in sync.

### 10. Mirror flows are never reconciled

Inherited from the paper pipeline and non-negotiable. Every bilateral flow is reported
twice — once by the exporter, once by the importer — and both reports are carried
separately (`net_wgt_exp`, `primary_value_exp`, `net_wgt_imp`, `primary_value_imp`).

The map defaults to `primary_value_imp` (importer-reported) and the `#measure` control
switches between the four. **Never average the two sides or substitute one for the other**:
the gap between them is a data-quality signal, not noise.

---

## Bugs, with root causes

Kept because each one is a trap that can be walked into again.

| Symptom | Root cause | Fix |
|---|---|---|
| `radius: NaN`, nothing renders | Hidden containers (background tab, `display:none` iframe) report `clientWidth` of 0/undefined; `Math.log2()` of that is NaN and it propagates | `frameWidth = container.clientWidth \|\| cfg.map.refWidth` |
| Flows drawn above the map header | `bowMax` caps the bulge, not the resulting latitude — a 60°N route plus 26° lands at 86°N | `arcs.latLimit`, scaling total deviation down |
| Zoom reset updated its label but the map never moved | `setProps({initialViewState})` — deck.gl reads that only at init | controlled `viewState` (see #7) |
| Reset left the map panned off-centre | the "am I home?" check tested zoom only | `atHome()` checks zoom **and** longitude **and** latitude |
| Old `?focus=china` URLs did nothing at all | `setFocus()` returned silently on an unknown key | unknown key now falls back to `'world'` |
| `Cannot read properties of undefined` in `sampleDots` | region colour mode never populated `d.from` / `d.to` | see #5 |

---

## Verification baselines

Measured on this machine, 2026-07-26, headless Chrome with GPU (`--use-angle=metal`).
Useful as regression detectors — a large deviation means something changed.

**Arc and dot counts at year 2021, `$1M`/dot, importer-reported:**

| Division | Arcs | Dots |
|---|---|---|
| 01 Roundwood | 667 | 19,352 |
| 05 Sawnwood | 606 | 43,623 |
| 07 Wood-based panels | 581 | 40,429 |

Sawnwood and panels carry ~2.1–2.3× the dots of roundwood. That is real, not a bug.

**Frame rate:** ~120 fps sustained at 1400×800 after warm-up. First run reads ~77 fps —
warm-up and cache effects, not a regression. Sawnwood measured 99.5 fps with 120,865 active
dots; panels 110.5 fps with 59,352.

**Latitude ceiling:** 1,437 unique routes checked across all three products, **zero**
violations of `latLimit`. Worst routes are all Canadian (`CAN→PAK`, `CAN→GBR`), peaking
exactly at 72°. `RUS→CHN` 66.7°, `CHL→CHN` −42.1°. Pixel comparison of rendered frames
above the header: sawnwood 1,359 → 0, panels 209 → 0.

**Camera:** default `zoom 1.422`, `center [3.18, 18.78]`. Three wheel-zooms → 4.047 (button
reads "617%"); reset → 1.422, centre unchanged, button disabled.

**Two-way pairs** (drawn as a mirrored lens) recompute per product: 205 / 147 / 257 for
01 / 05 / 07. Each is genuinely different — don't "fix" the inconsistency.

---

## Known gaps

- **31 of 235 countries fall outside all nine focus regions** — M49 has no group here for
  Western Asia, Northern Africa or Central Asia. They still appear on the map and in every
  total; they just can't be focused. Quantified: **3.6% of endpoint trade value**
  (67.8 bn of 1,889.3 bn USD). Largest are Egypt (23.6 bn), Türkiye (18.4 bn), Saudi
  Arabia (18.3 bn), UAE (12.2 bn). Real but modest — worth stating in a lecture, not worth
  inventing a non-standard region for.
- **Taiwan has no centroid** and therefore no dot at either end of its flows. See #9.
- **Net weight is unreliable in known windows.** Divisions 01 and 05 for 2000–2006;
  division 07 for 1996–1999 plus a transient 2007 spike. During the HS transitions several
  large reporters left net weight **null** while still reporting USD value, so those flows
  vanish from weight denominators. `value.weightCaveats` surfaces this in the UI when a
  weight measure is selected. The nulls are **deliberately not imputed** — imputing them
  erases the diagnostic signal. Prefer value measures unless weight is the point.
- **Only the top ~400–600 flows per division-year ship.** The payload is truncated by
  design (`KEEP_PER_YEAR` in the export, `arcs.topN` at render). Totals in this map are not
  world totals.

---

## Provenance

Distilled from claude-mem observations #460–#698 and sessions S88–S117, project
`trade_network_analysis`, 2026-07-25 to 2026-07-26. Those records are keyed to that
repository's path and are **not reachable from this one** — this file is the only surviving
copy.
