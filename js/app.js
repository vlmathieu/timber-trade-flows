/* ═══════════════════════════════════════════════════════════════════════════
   app.js — map, layers, controls, and the TWO INDEPENDENT CLOCKS.

     clock 1 (fast)  particle loop: a requestAnimationFrame loop advances
                     TripsLayer.currentTime modulo a fixed period. It never
                     stops — pausing the year does not touch it.
     clock 2 (slow)  year: dwell timer + slider that swaps the arc set and
                     morphs arc widths towards the next year.

   Edit knobs in js/config.js, not here.
   ═══════════════════════════════════════════════════════════════════════════ */

window.initTradeMap = function initTradeMap() {
  'use strict';

  const DATA = window.TRADE_FLOWS;
  const cfg = applyUrlParams(window.TRADE_CFG, new URLSearchParams(location.search));

  // ── data indexing ────────────────────────────────────────────────────────
  const NODES = DATA.nodes;                      // [iso, name, lat, lon, region]
  const PRODUCTS = DATA.meta.products;          // [{code, label, product, years}]
  if (!PRODUCTS.some((p) => p.code === cfg.product.current)) {
    cfg.product.current = PRODUCTS[0].code;
  }
  const productMeta = () => PRODUCTS.find((p) => p.code === cfg.product.current);
  const productFlows = () => DATA.flows[cfg.product.current];
  let YEARS = productMeta().years;
  // Which column is on screen can change at runtime (the measure dropdown), so
  // every table derived from it has to be rebuildable.
  let V = 0, perYear = [], globalMax = 1;
  function buildTables() {
    let idx = DATA.meta.valueFields.indexOf(cfg.value.field);
    if (idx < 0) idx = DATA.meta.valueFields.indexOf('primary_value_imp');
    V = 2 + idx;                                 // column of the chosen measure
    YEARS = productMeta().years;
    const byYear = productFlows();
    perYear = YEARS.map((y) => {
      const rows = (byYear[String(y)] || []).slice().sort((a, b) => b[V] - a[V]);
      const map = new Map();
      for (const r of rows) map.set(r[0] + '|' + r[1], r[V]);
      return { year: y, rows, map, max: rows.length ? rows[0][V] : 1 };
    });
    globalMax = Math.max(1, ...perYear.map((p) => p.max));
  }
  buildTables();

  // Reciprocity is decided ONCE over every year, not per year: a pair that is
  // two-way in 2004 and one-way in 2005 would otherwise flip its arc to the other
  // side of the chord mid-animation, which is worse than the overlap it fixes.
  let twoWayPairs = new Set();
  function computeReciprocity() {
    const directed = new Set();
    for (const y of perYear) {
      for (const r of y.rows) {
        if (window.Trips.dotCount(r[V], cfg.particles.dotUnit, cfg.particles.maxPerArc) >= 1) {
          directed.add(r[0] + '|' + r[1]);
        }
      }
    }
    twoWayPairs = new Set();
    for (const key of directed) {
      const parts = key.split('|');
      const o = +parts[0], d = +parts[1];        // numeric: pathFor compares indices
      if (directed.has(d + '|' + o)) twoWayPairs.add(o < d ? o + '|' + d : d + '|' + o);
    }
  }

  const isWeight = () => cfg.value.field.indexOf('net_wgt') === 0;
  const ladder = () => cfg.particles.dotUnits[isWeight() ? 'weight' : 'value'];

  // ── value → 0..1 ─────────────────────────────────────────────────────────
  function norm(v, yIdx) {
    const max = cfg.value.normalise === 'year' ? perYear[yIdx].max : globalMax;
    if (!(v > 0) || max <= 0) return 0;
    let n;
    if (cfg.value.scale === 'linear') n = v / max;
    else if (cfg.value.scale === 'log') n = Math.log1p(v) / Math.log1p(max);
    else n = Math.sqrt(v / max);                 // default: sqrt
    return Math.max(0, Math.min(1, n));
  }

  const lerp = (a, b, t) => a + (b - a) * t;
  const regionColor = (region) =>
    cfg.colors.by === 'fixed'
      ? cfg.colors.fixed
      : cfg.colors.region[region] || cfg.colors.region.Other || [170, 170, 170];

  // ── arc set for a year (unioned with the next year so widths can morph) ──
  const pathCache = new Map();
  function buildPath(oi, di) {
    return window.Trips.curvedPath(
      [NODES[oi][3], NODES[oi][2]],
      [NODES[di][3], NODES[di][2]],
      cfg.arcs.points, cfg.arcs.bow, cfg.arcs.stayInFrame, cfg.arcs.bowMax,
      cfg.arcs.bowGain, cfg.arcs.latLimit);
  }

  /**
   * Two-way pairs get a lens: the lower-indexed direction keeps the natural arc and
   * the other is its exact reflection about the chord, so the pair can never cross
   * and neither flow hides the other. One-way flows keep a single natural arc.
   */
  function pathFor(oi, di) {
    const key = oi + '|' + di;
    let p = pathCache.get(key);
    if (p) return p;

    const canonical = oi < di ? key : di + '|' + oi;
    if (twoWayPairs.has(canonical)) {
      let base = pathCache.get(canonical);
      if (!base) {
        const [a, b] = canonical.split('|').map(Number);
        base = buildPath(a, b);
        pathCache.set(canonical, base);
      }
      p = key === canonical ? base : window.Trips.mirrorPath(base);
    } else {
      p = buildPath(oi, di);
    }
    pathCache.set(key, p);
    return p;
  }

  function buildArcs(yIdx) {
    const cur = perYear[yIdx];
    const nxt = perYear[Math.min(yIdx + 1, perYear.length - 1)];
    const keys = new Set();
    for (const r of cur.rows.slice(0, cfg.arcs.topN)) keys.add(r[0] + '|' + r[1]);
    for (const r of nxt.rows.slice(0, cfg.arcs.topN)) keys.add(r[0] + '|' + r[1]);

    const arcs = [];
    for (const key of keys) {
      const [oi, di] = key.split('|').map(Number);
      const v0 = cur.map.get(key) || 0;
      const v1 = cfg.year.interpolate ? (nxt.map.get(key) || 0) : v0;
      arcs.push({
        key, oi, di, v0, v1,
        value: v0,                               // dot count: stepped per year
        path: pathFor(oi, di),
        norm: norm(v0, yIdx),                    // underlay opacity only
        color: regionColor(NODES[oi][4]),
      });
    }
    arcs.sort((a, b) => a.v0 - b.v0);            // biggest drawn last / on top
    return arcs;
  }

  // ── state ────────────────────────────────────────────────────────────────
  let yearIdx = Math.max(0, YEARS.indexOf(pickStartYear()));
  let frac = 0;                                  // 0..1 towards the next year
  let playing = !!(cfg.year.enabled && cfg.year.autoplay);
  // Colour ramp along the route: pale where a dot leaves, hot where it arrives.
  // In region mode both ends are the origin region's hue, i.e. no ramp.
  const rampFrom = (arc) => (cfg.colors.by === 'region' ? arc.color : cfg.colors.ramp.from);
  const rampTo = (arc) => (cfg.colors.by === 'region' ? arc.color : cfg.colors.ramp.to);
  // the ramp becomes a 256-entry table once, not a lerp per dot per frame
  const rampLut = cfg.colors.ramp.stops && cfg.colors.ramp.stops.length
    ? window.Trips.rampLut(cfg.colors.ramp.stops)
    : null;

  const markOpts = () => Object.assign({}, cfg.particles, {
    colorFrom: rampFrom,
    colorTo: rampTo,
    spread: cfg.arcs.spread,             // swarm width, fraction of each chord
    spreadMax: cfg.arcs.spreadMax,       // …capped, in degrees
    refLengthDeg: cfg.arcs.refLengthDeg, // flight time reference, fixed across years
    stayInFrame: cfg.arcs.stayInFrame,
  });

  // ── dot generations ──────────────────────────────────────────────────────
  // A generation is one year's dots, each making a single journey. While the
  // year clock runs, the next generation starts departing before the previous
  // one has landed, so a year boundary has no gap in it.
  let dotsPerYear = [];
  let busiestYear = 1;
  function recomputePacing() {
    dotsPerYear = perYear.map((y) => {
      let n = 0;
      for (const r of y.rows.slice(0, cfg.arcs.topN)) {
        n += window.Trips.dotCount(r[V], cfg.particles.dotUnit, cfg.particles.maxPerArc);
      }
      return n;
    });
    busiestYear = Math.max(1, ...dotsPerYear);
  }
  recomputePacing();
  computeReciprocity();

  let flightMs = cfg.particles.flight[cfg.particles.speed] || cfg.particles.flight.medium;
  const speedScale = () => flightMs / (cfg.particles.flight.medium || flightMs);

  /** How long a year spends launching dots. With 'data' pacing a thin year is
   *  over quickly and a heavy year takes its time — the data sets the rhythm. */
  function windowFor(idx) {
    const base = cfg.year.pacing === 'fixed'
      ? cfg.year.window
      : Math.max(cfg.year.minWindow, cfg.year.window * (dotsPerYear[idx] / busiestYear));
    return base * speedScale();
  }

  let gens = [];                 // oldest first; the last one is the current year
  let genSeq = 0;
  // route key → when its next dot is due, in absolute ms. This is what makes the
  // beat of a corridor survive a year change instead of resetting.
  const departCarry = new Map();
  function spawn(idx, startAt) {
    const genArcs = buildArcs(idx);
    const windowMs = windowFor(idx);
    const dots = window.Trips.buildDots(genArcs, Object.assign(markOpts(), {
      windowMs, startAt,
      // ?carry=0 reverts to the old per-year phase reset — kept as a debugging
      // switch, since that reset is exactly what made corridors gap at a boundary
      carry: cfg.year.carryDepartures === false ? null : departCarry,
    }));
    gens.push({
      id: 'dots-' + (genSeq++),
      yearIdx: idx, arcs: genArcs, dots, t0: startAt, windowMs,
      durationMs: window.Trips.durationMs(dots, windowMs, flightMs),
    });
    // In 'continuous' mode a new cycle starts before the previous one has landed,
    // so more than two can overlap. They are pruned on landing; the cap is only a
    // runaway guard.
    while (gens.length > (cfg.year.maxGenerations || 6)) gens.shift();
    applyFocus();
    return gens[gens.length - 1];
  }
  const current = () => gens[gens.length - 1];

  let focusTrigger = 0;
  let focusActive = false;    // false = World (or an empty set): nothing is dimmed
  function focusSet() {
    const list = cfg.focus.sets[cfg.focus.current];
    return list && list.length ? new Set(list) : null;   // null = World
  }
  function isFocused(arc, set) {
    if (!set) return true;
    return set.has(NODES[arc.oi][0]) || set.has(NODES[arc.di][0]);
  }
  /** Re-flag every dot and route for the current selection. No geometry is
   *  rebuilt and no clock is touched, so switching focus never restarts a year. */
  function applyFocus() {
    const set = focusSet();
    const dim = cfg.arcs.focusDim;
    focusActive = set !== null;
    for (const gen of gens) {
      for (let i = 0; i < gen.dots.paths.length; i++) {
        gen.dots.focus[i] = isFocused(gen.dots.arcByPath[i], set) ? 1 : dim;
      }
      for (const arc of gen.arcs) arc.focus = isFocused(arc, set) ? 1 : dim;
    }
    focusTrigger++;
  }

  function pickStartYear() {
    const wanted = cfg.year.start;
    return wanted && YEARS.includes(+wanted) ? +wanted : YEARS[0];
  }

  // handed to sampleDots() every frame — kept out of the hot loop
  const sampleOpts = {
    fadeEnds: 0, opacity: 0, stayInFrame: true, windowMs: 0, flightMs: 0, dimColor: null,
  };
  function optsFor(gen) {
    sampleOpts.fadeEnds = cfg.particles.fadeEnds;
    sampleOpts.opacity = cfg.particles.opacity;
    sampleOpts.stayInFrame = cfg.arcs.stayInFrame;
    sampleOpts.windowMs = gen.windowMs;
    sampleOpts.flightMs = flightMs;
    sampleOpts.dimColor = focusActive ? cfg.focus.dimColor : null;
    sampleOpts.lut = cfg.colors.by === 'region' ? null : rampLut;
    return sampleOpts;
  }

  // Dots are quantised, so nothing about them scales with value: the underlay's
  // opacity is the only thing that still interpolates between years.
  const liveNorm = (arc) => norm(cfg.year.interpolate ? lerp(arc.v0, arc.v1, frac) : arc.v0, yearIdx);
  const arcAlpha = (arc) =>
    Math.round(255 * lerp(cfg.arcs.opacityMin, cfg.arcs.opacityMax, liveNorm(arc))
               * (arc.focus === undefined ? 1 : arc.focus));

  // ── map ──────────────────────────────────────────────────────────────────
  const bg = cfg.map.background;
  document.body.style.background = bg;
  const plainStyle = {
    version: 8, sources: {},
    // 'transparent' is not a valid paint colour: just omit the layer instead.
    layers: bg === 'transparent'
      ? []
      : [{ id: 'bg', type: 'background', paint: { 'background-color': bg } }],
  };
  const mapOpts = {};
  if (window.maplibregl) {
    mapOpts.mapStyle = cfg.map.basemap === 'plain' ? plainStyle : cfg.map.style;
  }

  // map.zoom is calibrated for a map.refWidth-wide frame; in a narrower iframe
  // keep the same field of view instead of cropping to a corner of the world.
  const container = document.getElementById('deck');
  // a container that is hidden at init (background tab, display:none iframe) reports
  // width 0/undefined — fall back to the reference width rather than propagating NaN
  const frameWidth = container.clientWidth || cfg.map.refWidth;
  const widthAdjust = cfg.map.fitToWidth
    ? Math.log2(Math.max(240, frameWidth) / cfg.map.refWidth)
    : 0;
  const startZoom = cfg.map.zoom + widthAdjust;

  // Controlled view state: we own the camera, deck renders what we hand it. The
  // uncontrolled form ignores a later `initialViewState`, so the reset button had
  // nothing to reset — it moved the readout and left the map where it was.
  const homeView = () => ({
    longitude: cfg.map.center[0], latitude: cfg.map.center[1],
    zoom: startZoom, minZoom: cfg.map.minZoom, maxZoom: cfg.map.maxZoom,
    pitch: 0, bearing: 0,
  });
  let viewState = homeView();
  let viewDirty = false;             // set when the camera moves; see frame()

  const deckgl = new deck.DeckGL(Object.assign({
    container: container,
    viewState,
    controller: cfg.map.interactive,
    layers: [],
    onViewStateChange: ({ viewState: next }) => {
      viewState = next;
      viewDirty = true;
      liveZoom = next.zoom;
      updateScale(next.zoom, next.latitude);
      renderZoom();
    },
  }, mapOpts));

  // EarthTime contrast: land lighter than the ocean, country names at world
  // zoom. CARTO ships the opposite (land #0e0e0e, water #2C353C).
  if (mapOpts.mapStyle && cfg.map.basemap !== 'plain' && cfg.map.restyle) {
    const basemap = deckgl.getMapboxMap && deckgl.getMapboxMap();
    const restyle = () => {
      try {
        basemap.setPaintProperty('water', 'fill-color', cfg.map.water);
        basemap.setPaintProperty('background', 'background-color', cfg.map.land);
        if (cfg.map.countryLabels) {
          for (const id of ['place_country_1', 'place_country_2']) {
            if (basemap.getLayer(id)) basemap.setLayerZoomRange(id, 0, 24);
          }
        }
      } catch (err) {
        console.warn('basemap restyle skipped:', err.message);   // style ids are CARTO-specific
      }
    };
    if (basemap) {
      if (basemap.isStyleLoaded()) restyle();
      else basemap.once('load', restyle);
    }
  }

  // Distance scale, EarthTime-style: the SAME round number on both bars (2000 km
  // over 2000 mi), so the two bar lengths differ. MapLibre's ScaleControl does the
  // opposite — fixed pixel budget, whatever number falls out — hence our own.
  const scaleEl = document.getElementById('scale');
  const NICE = [1, 2, 3, 5];
  function updateScale(zoom, lat) {
    if (!scaleEl || !cfg.map.scaleBar) return;
    // metres per pixel in Web Mercator (512 px world at zoom 0)
    const mpp = (78271.5170 * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom);
    const targetM = mpp * cfg.map.scaleTargetPx;
    const targetKm = targetM / 1000;
    const pow = Math.pow(10, Math.floor(Math.log10(targetKm)));
    let km = NICE[0] * pow;
    for (const n of NICE) if (n * pow <= targetKm) km = n * pow;
    const kmPx = (km * 1000) / mpp;
    const miPx = (km * 1609.344) / mpp;               // same number, longer bar
    scaleEl.innerHTML =
      `<span class="bar" style="width:${kmPx.toFixed(1)}px">${km.toLocaleString('en')} km</span>` +
      `<span class="bar" style="width:${miPx.toFixed(1)}px">${km.toLocaleString('en')} mi</span>`;
  }
  // One radius for the whole frame, from the live zoom. Sizing in pixels keeps
  // every dot the same size wherever it is; the zoom term keeps them readable as
  // you zoom in without letting them grow at the full rate of the map.
  // Reference is the CONFIGURED default zoom (not the starting one), so a page
  // opened at ?zoom=4 gets the same dot size as one zoomed there by hand.
  const baseZoom = (window.TRADE_CFG.map.zoom || cfg.map.zoom) + widthAdjust;
  let liveZoom = startZoom;
  function dotRadiusPx() {
    const p = cfg.particles;
    const r = p.radiusPx * Math.pow(2, (liveZoom - baseZoom) * p.radiusZoomExp);
    return Math.max(p.radiusMinPx, Math.min(p.radiusMaxPx, r));
  }

  // Zoom readout + reset. 100% is the view the page opens at; one zoom level in
  // doubles it. Clicking returns to that opening view.
  const zoomEl = document.getElementById('zoomreset');
  /** "at home" means the whole camera, not just the zoom — a panned map with the
   *  same zoom still needs the button live. */
  function atHome() {
    return Math.abs(liveZoom - startZoom) < 0.01
      && Math.abs((viewState.longitude || 0) - cfg.map.center[0]) < 0.05
      && Math.abs((viewState.latitude || 0) - cfg.map.center[1]) < 0.05;
  }
  function renderZoom() {
    if (!zoomEl) return;
    const pct = Math.pow(2, liveZoom - startZoom) * 100;
    zoomEl.textContent = (pct >= 1000 ? Math.round(pct) : pct.toFixed(0)) + '%';
    zoomEl.disabled = atHome();
    zoomEl.title = atHome() ? 'Default view' : 'Back to the default view';
  }
  if (zoomEl) {
    zoomEl.addEventListener('click', () => {
      // a fresh initialViewState object is how deck.gl is told to jump back
      viewState = homeView();
      viewDirty = true;
      deckgl.setProps({ viewState });
      liveZoom = startZoom;
      updateScale(startZoom, cfg.map.center[1]);
      renderZoom();
    });
  }

  updateScale(startZoom, cfg.map.center[1]);
  renderZoom();
  if (!cfg.map.scaleBar && scaleEl) scaleEl.style.display = 'none';

  // ── layers ───────────────────────────────────────────────────────────────
  // Additive blending: where dots pile up, colour accumulates towards white —
  // this is what makes EarthTime's hubs glow. (luma.gl v9 parameter names.)
  const ADDITIVE = {
    depthTest: false,
    blend: true,
    blendColorSrcFactor: 'src-alpha',
    blendColorDstFactor: 'one',
    blendAlphaSrcFactor: 'one',
    blendAlphaDstFactor: 'one',
    blendColorOperation: 'add',
    blendAlphaOperation: 'add',
  };

  function layers(now) {
    const cur = current();
    const trigger = Math.round(frac * 20) + ':' + cur.yearIdx + ':' + focusTrigger;
    const out = [
      // whisper-faint underlay: keeps sub-dot routes from vanishing entirely
      new deck.PathLayer({
        id: 'routes',
        data: cur.arcs,
        getPath: (a) => a.path,
        getColor: (a) => [a.color[0], a.color[1], a.color[2], arcAlpha(a)],
        getWidth: cfg.arcs.width,
        widthUnits: 'pixels',
        widthMinPixels: 0.4,
        visible: cfg.arcs.opacityMax > 0,
        capRounded: true, jointRounded: true,
        parameters: { depthTest: false },
        updateTriggers: { getColor: trigger },
      }),
    ];

    // one layer per generation: during a year change two of them overlap, the
    // older one carrying dots still in flight from the previous year.
    for (const gen of gens) {
      window.Trips.sampleDots(gen.dots, now - gen.t0, optsFor(gen));
      out.push(new deck.ScatterplotLayer({
        id: gen.id,
        // positions + colours are recomputed on the CPU each frame and handed
        // over as binary attributes — no per-object accessors, one upload.
        data: {
          length: gen.dots.count,
          attributes: {
            getPosition: { value: gen.dots.positions, size: 2 },
            getFillColor: { value: gen.dots.colors, size: 4, normalized: true },
          },
        },
        positionFormat: 'XY',        // positions are lon/lat pairs, no z
        getRadius: dotRadiusPx(),    // pixels: identical for every dot in the frame
        radiusUnits: 'pixels',
        radiusMinPixels: cfg.particles.radiusMinPx,
        radiusMaxPixels: cfg.particles.radiusMaxPx,
        stroked: false,
        parameters: cfg.particles.additive ? ADDITIVE : { depthTest: false },
      }));
    }
    return out;
  }

  // ── clock 1: dots ────────────────────────────────────────────────────────
  // Each dot flies once. The dot schedule is never driven by the year clock:
  // the year advances off the schedule, not the other way round, and pausing
  // leaves the dots in the air to finish their journeys.
  function frame(now) {
    const cur = current();
    const elapsed = now - cur.t0;

    // 'continuous' hands over when the last dot DEPARTS (flows never break);
    // 'loop' and 'once' wait until the last dot has LANDED.
    const cadence = cfg.year.mode === 'continuous' ? cur.windowMs : cur.durationMs;

    if (playing && cfg.year.enabled && elapsed >= cadence) {
      let next = cur.yearIdx + 1;
      if (next > YEARS.length - 1) {
        if (cfg.year.loop) next = 0;
        else { setPlaying(false); next = -1; }
      }
      if (next >= 0) {
        spawn(next, cur.t0 + cadence);
        yearIdx = next;
        syncUI();
      }
    } else if (!playing && elapsed >= cadence) {
      if (cfg.year.mode === 'continuous') spawn(cur.yearIdx, cur.t0 + cadence);
      else if (cfg.year.mode === 'loop') cur.t0 = now;
      // 'once': stay quiet until ↻
    }

    // drop generations whose last dot has landed (never the current one)
    while (gens.length > 1 && now - gens[0].t0 > gens[0].durationMs) gens.shift();

    frac = cfg.year.interpolate ? Math.min(1, Math.max(0, elapsed / cur.windowMs)) : 0;
    if (els.replay) els.replay.disabled = playing || elapsed <= cur.durationMs;

    // deck keeps the last viewState it was given, so hand it over only when the
    // camera actually moved — re-sending it every frame costs ~30% of the frame rate
    if (viewDirty) {
      deckgl.setProps({ viewState, layers: layers(now) });
      viewDirty = false;
    } else {
      deckgl.setProps({ layers: layers(now) });
    }
    requestAnimationFrame(frame);
  }

  /** Swap flight speed without anything jumping: every generation keeps its
   *  place in its own life, re-timed to the new tempo. Year clock untouched. */
  function setSpeed(name) {
    const next = cfg.particles.flight[name];
    if (!next) return;
    const now = performance.now();
    const r = next / flightMs;
    cfg.particles.speed = name;
    flightMs = next;
    for (const gen of gens) {
      const elapsed = (now - gen.t0) * r;
      gen.windowMs *= r;
      gen.durationMs *= r;
      gen.t0 = now - elapsed;
    }
    for (const [key, at] of departCarry) departCarry.set(key, now + (at - now) * r);
    if (els.speed) els.speed.textContent = SPEED_LABEL[name];
  }
  const SPEED_ORDER = ['slow', 'medium', 'fast'];
  const SPEED_LABEL = { slow: 'Slow', medium: 'Medium', fast: 'Fast' };

  /** Run the current year's departures again from the top. */
  function replay() {
    const cur = current();
    gens = [cur];
    cur.t0 = performance.now();
  }

  const MODE_ORDER = ['continuous', 'loop', 'once'];
  const MODE_LABEL = { continuous: 'Continuous', loop: 'Loop', once: 'Once' };
  function setMode(mode) {
    cfg.year.mode = MODE_ORDER.includes(mode) ? mode : 'continuous';
    if (els.mode) els.mode.textContent = MODE_LABEL[cfg.year.mode];
    if (els.replay) els.replay.style.display = cfg.year.mode === 'once' ? '' : 'none';
  }

  /** Value per dot. Changes the pacing table too, since a year's rhythm is set
   *  by how many dots it has, then restarts the year with the new granularity. */
  function setDotUnit(u) {
    if (!(u > 0)) return;
    cfg.particles.dotUnit = u;
    computeReciprocity();
    pathCache.clear();            // reciprocity may have changed => geometry has too
    recomputePacing();
    departCarry.clear();
    const y = current() ? current().yearIdx : yearIdx;
    gens = [];
    spawn(y, performance.now());
    syncUnitControl();
    renderLegend();
  }

  /** Keep the slider, its label and the ladder in agreement. */
  function syncUnitControl() {
    const list = ladder();
    if (els.unitRange) {
      els.unitRange.max = String(list.length - 1);
      const i = list.indexOf(cfg.particles.dotUnit);
      els.unitRange.value = String(i < 0 ? list.length - 1 : i);
    }
    if (els.unitLabel) els.unitLabel.textContent = amountLabel(cfg.particles.dotUnit) + '/dot';
  }

  /** Switch product (FAO division). Everything derived from the data is rebuilt —
   *  tables, pacing, reciprocity, geometry cache — and the year restarts, because
   *  it is a different dataset, not a different view of the same one. */
  function setProduct(code) {
    if (!PRODUCTS.some((p) => p.code === code)) return;
    cfg.product.current = code;
    const perProduct = cfg.product.dotUnit && cfg.product.dotUnit[code];
    if (perProduct) cfg.particles.dotUnit = perProduct;
    buildTables();
    computeReciprocity();
    pathCache.clear();
    recomputePacing();
    departCarry.clear();
    yearIdx = Math.min(yearIdx, YEARS.length - 1);
    gens = [];
    spawn(yearIdx, performance.now());
    if (els.product) els.product.value = code;
    if (els.slider) els.slider.max = String(YEARS.length - 1);
    syncUnitControl();
    renderLegend();
    renderSubtitle();
    syncUI();
  }

  /** Switch what is measured. Everything derived from the column is rebuilt:
   *  the sorted tables, the pacing, the dot ladder, the legend and the subtitle.
   *  This deliberately restarts the year — it is a change of subject, not a tweak. */
  function setMeasure(field) {
    if (!DATA.meta.valueFields.includes(field)) return;
    cfg.value.field = field;
    buildTables();
    computeReciprocity();
    pathCache.clear();
    // move to the nearest rung of the ladder that fits this measure
    const list = ladder();
    if (!list.includes(cfg.particles.dotUnit)) {
      cfg.particles.dotUnit = list[Math.min(list.length - 1, Math.floor(list.length / 2))];
    }
    recomputePacing();
    departCarry.clear();
    const y = current() ? current().yearIdx : yearIdx;
    gens = [];
    spawn(y, performance.now());
    syncUnitControl();
    renderLegend();
    renderSubtitle();
    if (els.measure) els.measure.value = field;
  }

  function renderSubtitle() {
    if (!els.subtitle) return;
    const opt = cfg.value.options.find((o) => o.field === cfg.value.field);
    const bits = [
      cfg.ui.subtitle,
      'FAO division ' + cfg.product.current,
      opt ? opt.label : cfg.value.field,
    ];
    // the unreliable net-weight window differs by division
    const caveat = isWeight() && cfg.value.weightCaveats
      ? cfg.value.weightCaveats[cfg.product.current]
      : null;
    if (caveat) bits.push('⚠ ' + caveat);
    els.subtitle.textContent = bits.filter(Boolean).join(' · ');
  }

  function setFocus(name) {
    // an unknown name (a stale ?focus= from before the M49 regions) means World,
    // not "silently keep whatever was selected"
    if (!cfg.focus.sets.hasOwnProperty(name)) name = 'world';
    cfg.focus.current = name;
    applyFocus();
    if (els.focus) els.focus.value = name;
  }

  // ── clock 2: years ───────────────────────────────────────────────────────
  function setYear(idx) {
    if (idx > YEARS.length - 1) idx = cfg.year.loop ? 0 : YEARS.length - 1;
    if (idx < 0) idx = 0;
    yearIdx = idx;
    gens = [];
    spawn(idx, performance.now());
    frac = 0;
    syncUI();
  }

  function setPlaying(on) {
    playing = on && cfg.year.enabled;
    if (els.play) {
      els.play.textContent = playing ? '❚❚' : '▶';
      els.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    }
  }

  // ── controls ─────────────────────────────────────────────────────────────
  const els = {
    year: document.getElementById('year'),
    play: document.getElementById('play'),
    speed: document.getElementById('speed'),
    mode: document.getElementById('mode'),
    unitRange: document.getElementById('unitRange'),
    unitLabel: document.getElementById('unitLabel'),
    focus: document.getElementById('focus'),
    measure: document.getElementById('measure'),
    product: document.getElementById('product'),
    replay: document.getElementById('replay'),
    slider: document.getElementById('slider'),
    title: document.getElementById('title'),
    subtitle: document.getElementById('subtitle'),
    legend: document.getElementById('legend'),
    controls: document.getElementById('controls'),
    credit: document.getElementById('credit'),
  };

  /** Trim a number to at most one decimal, without a trailing ".0". */
  const trim = (x) => (Math.round(x * 10) / 10).toLocaleString('en');

  /** Value per dot, in whatever unit actually suits its magnitude.
   *  ($100 000 used to print as "$0 M".) */
  function amountLabel(u) {
    if (isWeight()) {                       // stored in kilograms
      const t = u / 1000;
      if (t >= 1e6) return trim(t / 1e6) + ' Mt';
      if (t >= 1e3) return trim(t / 1e3) + ' kt';
      return trim(t) + ' t';
    }
    if (u >= 1e9) return '$' + trim(u / 1e9) + ' bn';
    if (u >= 1e6) return '$' + trim(u / 1e6) + ' M';
    if (u >= 1e3) return '$' + trim(u / 1e3) + ' k';
    return '$' + trim(u);
  }

  /** "1 dot = $500 k · importer-reported" — the quantisation stated out loud. */
  function dotUnitText() {
    const side = cfg.value.field.endsWith('_imp') ? 'importer-reported' : 'exporter-reported';
    return `1 dot = ${amountLabel(cfg.particles.dotUnit)} · ${side}`;
  }

  function renderLegend() {
    if (!els.legend) return;
    if (!cfg.ui.legend) { els.legend.style.display = 'none'; return; }
    const keys = [`<span class="key"><i style="background:rgb(${
      cfg.colors.fixed.join(',')})"></i>${dotUnitText()}</span>`];
    if (cfg.colors.by === 'region') {
      const present = new Set();
      for (const y of perYear) {
        for (const r of y.rows.slice(0, cfg.arcs.topN)) present.add(NODES[r[0]][4]);
      }
      keys.length = 0;
      keys.push(`<span class="key unit">${dotUnitText()}</span>`);
      for (const reg of [...present].sort()) {
        const c = regionColor(reg);
        keys.push(`<span class="key region"><i style="background:rgb(${
          c.join(',')})"></i>${reg}</span>`);
      }
    }
    els.legend.innerHTML = keys.join('');
  }

  function syncUI() {
    if (els.year) els.year.textContent = YEARS[yearIdx];
    if (els.slider) els.slider.value = String(yearIdx);
  }

  function setupUI() {
    if (els.product) {
      els.product.innerHTML = PRODUCTS
        .map((p) => `<option value="${p.code}">${p.label} ${cfg.ui.title}</option>`).join('');
      els.product.value = cfg.product.current;
      els.product.addEventListener('change', () => setProduct(els.product.value));
    }
    els.credit.textContent = cfg.ui.credit || '';

    // year control off => fixed year, no slider (title + legend stay)
    if (!cfg.year.enabled || !cfg.year.ui) els.controls.style.display = 'none';
    if (els.slider) {
      els.slider.min = '0';
      els.slider.max = String(YEARS.length - 1);
      els.slider.addEventListener('input', () => {
        setPlaying(false);
        setYear(+els.slider.value);
      });
    }
    if (els.play) els.play.addEventListener('click', () => setPlaying(!playing));
    if (els.speed) {
      els.speed.textContent = SPEED_LABEL[cfg.particles.speed] || 'Medium';
      els.speed.addEventListener('click', () => setSpeed(
        SPEED_ORDER[(SPEED_ORDER.indexOf(cfg.particles.speed) + 1) % SPEED_ORDER.length]));
    }
    if (els.mode) {
      els.mode.addEventListener('click', () => setMode(
        MODE_ORDER[(MODE_ORDER.indexOf(cfg.year.mode) + 1) % MODE_ORDER.length]));
    }
    if (els.unitRange) {
      // label follows the drag; the rebuild waits for the release, because at
      // the fine end of the ladder it means a few hundred thousand dots
      els.unitRange.addEventListener('input', () => {
        const u = ladder()[+els.unitRange.value];
        if (els.unitLabel && u) els.unitLabel.textContent = amountLabel(u) + '/dot';
      });
      els.unitRange.addEventListener('change', () => setDotUnit(ladder()[+els.unitRange.value]));
    }
    if (els.focus) {
      els.focus.innerHTML = cfg.focus.order
        .map((k) => `<option value="${k}">${cfg.focus.labels[k]}</option>`).join('');
      els.focus.value = cfg.focus.current;
      els.focus.addEventListener('change', () => setFocus(els.focus.value));
    }
    if (els.measure) {
      els.measure.innerHTML = cfg.value.options
        .map((o) => `<option value="${o.field}">${o.label}</option>`).join('');
      els.measure.value = cfg.value.field;
      els.measure.addEventListener('change', () => setMeasure(els.measure.value));
    }
    syncUnitControl();
    renderSubtitle();
    if (els.replay) els.replay.addEventListener('click', replay);
    setMode(cfg.year.mode);
    setFocus(cfg.focus.current);
    document.addEventListener('keydown', (e) => {
      if (e.key === ' ') { e.preventDefault(); setPlaying(!playing); }
      if (e.key === 'ArrowRight') { setPlaying(false); setYear(yearIdx + 1); }
      if (e.key === 'ArrowLeft') { setPlaying(false); setYear(yearIdx - 1); }
    });

    renderLegend();

    if (!cfg.ui.show) {
      document.getElementById('overlay').style.display = 'none';
      document.body.classList.add('ui-off');       // also hides MapLibre's scale bar
    }
    setPlaying(playing);
    syncUI();
  }

  spawn(yearIdx, performance.now());
  setupUI();
  requestAnimationFrame(frame);

  // handy from the browser console during a talk
  window.tradeMap = {
    cfg, setYear, setPlaying, setSpeed, setMode, setDotUnit, setFocus, setMeasure,
    setProduct, replay,
    get products() { return PRODUCTS; },
    deck: deckgl,   // exposed so a test can read the real camera, not our label
    get carry() { return departCarry; },
    get twoWayPairs() { return twoWayPairs; },
    pathFor,
    dotUnitText, amountLabel,
    get year() { return YEARS[yearIdx]; },
    get playing() { return playing; },
    get gens() { return gens; },
    get marks() { return current().dots; },
    get arcs() { return current().arcs; },
  };
};

/* ── URL parameters ────────────────────────────────────────────────────────
   Small, explicit mapping — see the table at the bottom of js/config.js.     */
function applyUrlParams(base, q) {
  const cfg = JSON.parse(JSON.stringify(base));
  cfg.ui.show = true;
  const num = (k, f) => { if (q.has(k)) { const v = +q.get(k); if (!isNaN(v)) f(v); } };
  const str = (k, f) => { if (q.has(k)) f(q.get(k)); };
  const bool = (k) => ['1', 'true', 'yes'].includes((q.get(k) || '').toLowerCase());

  str('value', (v) => (cfg.value.field = v));
  str('measure', (v) => (cfg.value.field = v));
  str('product', (v) => (cfg.product.current = v));
  str('scale', (v) => (cfg.value.scale = v));
  str('normalise', (v) => (cfg.value.normalise = v));
  num('topn', (v) => (cfg.arcs.topN = v));
  num('bow', (v) => (cfg.arcs.bow = v));
  num('spread', (v) => (cfg.arcs.spread = v));
  num('bowmax', (v) => (cfg.arcs.bowMax = v));
  num('zoom', (v) => (cfg.map.zoom = v));
  num('bowgain', (v) => (cfg.arcs.bowGain = v));
  num('latlimit', (v) => (cfg.arcs.latLimit = v));
  num('dotradius', (v) => (cfg.particles.radiusPx = v));
  str('speed', (v) => (cfg.particles.speed = v));
  num('flight', (v) => (cfg.particles.flight[cfg.particles.speed] = v));
  str('pacing', (v) => (cfg.year.pacing = v));
  str('mode', (v) => (cfg.year.mode = v));
  if (q.has('carry')) cfg.year.carryDepartures = bool('carry');
  str('focus', (v) => (cfg.focus.current = v));
  num('spreadmax', (v) => (cfg.arcs.spreadMax = v));
  num('window', (v) => (cfg.year.window = v));
  num('dotunit', (v) => (cfg.particles.dotUnit = v));
  str('colors', (v) => (cfg.colors.by = v));
  num('fadeends', (v) => (cfg.particles.fadeEnds = v));
  if (q.has('restyle')) cfg.map.restyle = bool('restyle');
  if (q.has('additive')) cfg.particles.additive = bool('additive');
  if (q.has('inframe')) cfg.arcs.stayInFrame = bool('inframe');
  num('year', (v) => (cfg.year.start = v));
  if (q.has('autoplay')) cfg.year.autoplay = bool('autoplay');
  if (q.has('years')) cfg.year.enabled = bool('years');
  if (q.has('ui')) { cfg.ui.show = bool('ui'); cfg.year.ui = cfg.ui.show; }
  str('basemap', (v) => (cfg.map.basemap = v));
  str('bg', (v) => (cfg.map.background = v === 'transparent' ? 'transparent' : v));
  if (q.has('interactive')) cfg.map.interactive = bool('interactive');
  return cfg;
}
