/* ═══════════════════════════════════════════════════════════════════════════
   trips.js — geometry + the dot schedule. Pure functions, no DOM, no deck.gl.

   Each dot makes ONE journey per year: it departs at its own moment inside the
   year's departure window, flies its route once, and is gone. A route worth 400
   dots keeps launching across the whole window; a route worth 2 dots is finished
   almost immediately — which is why small flows fall quiet early while the big
   corridors keep firing.

   Times are stored normalised (`depart01` as a fraction of the window,
   `flight01` as a fraction of the longest flight) so changing speed is a matter
   of handing `sampleDots()` different scalars — no rebuild, no jump.
   ═══════════════════════════════════════════════════════════════════════════ */

window.Trips = (function () {
  'use strict';

  const RAD = Math.PI / 180;
  const DEG = 180 / Math.PI;

  /** Deterministic 0..1 from a string — a route keeps its rhythm across years. */
  function hash01(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 100000) / 100000;
  }

  /** Great-circle (slerp) interpolation, longitudes unwrapped so consecutive
   *  steps stay shorter than half the globe. May leave [-180, 180]. */
  function gcPoints(lon1, lat1, lon2, lat2, n) {
    const φ1 = lat1 * RAD, λ1 = lon1 * RAD;
    const φ2 = lat2 * RAD, λ2 = lon2 * RAD;
    const dφ = φ2 - φ1, dλ = λ2 - λ1;
    const h = Math.sin(dφ / 2) ** 2 +
              Math.cos(φ1) * Math.cos(φ2) * Math.sin(dλ / 2) ** 2;
    const d = 2 * Math.asin(Math.min(1, Math.sqrt(h)));
    const path = [];
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1);
      let lon, lat;
      if (d < 1e-9) {
        lon = lon1 + (lon2 - lon1) * f;
        lat = lat1 + (lat2 - lat1) * f;
      } else {
        const A = Math.sin((1 - f) * d) / Math.sin(d);
        const B = Math.sin(f * d) / Math.sin(d);
        const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
        const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
        const z = A * Math.sin(φ1) + B * Math.sin(φ2);
        lat = Math.atan2(z, Math.sqrt(x * x + y * y)) * DEG;
        lon = Math.atan2(y, x) * DEG;
      }
      if (i > 0) {
        const prev = path[i - 1][0];
        while (lon - prev > 180) lon -= 360;
        while (lon - prev < -180) lon += 360;
      }
      path.push([lon, lat]);
    }
    return path;
  }

  /** Plain interpolation: the route that stays between the two longitudes. */
  function flatPoints(lon1, lat1, lon2, lat2, n) {
    const path = [];
    for (let i = 0; i < n; i++) {
      const f = i / (n - 1);
      path.push([lon1 + (lon2 - lon1) * f, lat1 + (lat2 - lat1) * f]);
    }
    return path;
  }

  /**
   * Densified path from [lon,lat] a to [lon,lat] b.
   *
   * `bowMax` caps the bulge (degrees, soft/tanh saturation).
   *
   * With `stayInFrame` (default) no path leaves the map rectangle: if the great
   * circle would cross the antimeridian — the short way from New Zealand to
   * Chile — the pair is drawn the long way round instead. Wrong ocean, but every
   * flow stays on screen. Set it false for true great circles.
   */
  function curvedPath(a, b, points, bow, stayInFrame, bowMax, bowGain, latLimit) {
    const n = Math.max(2, points | 0);
    const [lon1, lat1] = a;
    const [lon2, lat2] = b;
    const cap = bowMax > 0 ? bowMax : Infinity;
    const soften = (v) => (cap === Infinity ? v : Math.sign(v) * cap * Math.tanh(Math.abs(v) / cap));

    let path = gcPoints(lon1, lat1, lon2, lat2, n);
    let flat = false;
    if (stayInFrame !== false && path.some((p) => p[0] < -180 || p[0] > 180)) {
      path = flatPoints(lon1, lat1, lon2, lat2, n);
      flat = true;
    }

    if (!flat && bowGain > 0) {
      // A great circle on Web Mercator already arches poleward — north for a
      // northern pair, south for a southern one — and is asymmetric whenever the
      // endpoints sit at different latitudes. Exaggerating its own deviation from
      // the straight chord keeps that sign and that asymmetry; adding a fixed-sign
      // bow (what we did before) threw both away.
      const A = path[0], B = path[n - 1];
      for (let i = 1; i < n - 1; i++) {
        const f = i / (n - 1);
        const cx = A[0] + (B[0] - A[0]) * f;
        const cy = A[1] + (B[1] - A[1]) * f;
        path[i][0] = cx + (path[i][0] - cx) * (1 + bowGain);
        path[i][1] = cy + (path[i][1] - cy) * (1 + bowGain);
      }
    }

    // A poleward-signed bow on top. The geodesic exaggeration above supplies the
    // asymmetry but almost nothing on short routes (a 5° hop barely deviates from
    // its chord), and the long-way fallbacks have no geodesic at all — this gives
    // both a visible, hemisphere-consistent curve.
    if (bow) {
      const [x0, y0] = path[0];
      const [x1, y1] = path[n - 1];
      const dx = x1 - x0, dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        let px = -dy / len, py = dx / len;
        const northern = (lat1 + lat2) / 2 >= 0;
        if ((py > 0) !== northern) { px = -px; py = -py; }   // point it poleward
        // Soft cap: short and medium routes keep the full sagitta ÷ chord ratio,
        // long ones saturate instead of ballooning off the viewport. USA→Japan is
        // drawn the long way round (in-frame routing), so its chord is ~236° and
        // an uncapped bow would bulge ~80° — clean off the top of the map.
        const amp = bow * len;
        for (let i = 0; i < n; i++) {
          const s = Math.sin(Math.PI * (i / (n - 1)));
          path[i][0] += px * amp * s;
          path[i][1] += py * amp * s;
        }
        if (stayInFrame !== false) {
          for (const p of path) p[0] = Math.max(-180, Math.min(180, p[0]));
        }
      }
    }

    // One cap for the COMBINED bulge. Softening each component separately let the
    // two stack to twice `bowMax` and pushed arcs off the top of the viewport.
    if (cap !== Infinity) {
      const A = path[0], B = path[n - 1];
      const dx = B[0] - A[0], dy = B[1] - A[1];
      const L = Math.hypot(dx, dy);
      if (L > 1e-9) {
        let peak = 0;
        for (let i = 1; i < n - 1; i++) {
          const dev = Math.abs((path[i][0] - A[0]) * dy - (path[i][1] - A[1]) * dx) / L;
          if (dev > peak) peak = dev;
        }
        if (peak > 0) {
          const scale = (cap * Math.tanh(peak / cap)) / peak;
          if (scale < 1) {
            for (let i = 1; i < n - 1; i++) {
              const f = i / (n - 1);
              const cx = A[0] + dx * f, cy = A[1] + dy * f;
              path[i][0] = cx + (path[i][0] - cx) * scale;
              path[i][1] = cy + (path[i][1] - cy) * scale;
            }
          }
        }
      }
    }

    // Latitude ceiling. `bowMax` caps how far an arc bulges, but not where it ends
    // up: a route that already sits at 60°N (Canada, Russia) plus a 26° bulge lands
    // at 86°N, far outside the visible map. Scale the whole deviation down until the
    // worst point sits inside the limit — linear in the deviation, so the shape is
    // preserved, just flatter. Same on the southern side (Chile).
    if (latLimit > 0) {
      const A = path[0], B = path[n - 1];
      let worst = 1;
      for (let i = 1; i < n - 1; i++) {
        const f = i / (n - 1);
        const chordLat = A[1] + (B[1] - A[1]) * f;
        const lat = path[i][1];
        if (Math.abs(lat) <= latLimit) continue;
        const room = (lat > 0 ? latLimit : -latLimit) - chordLat;
        const reach = lat - chordLat;
        // chord itself already past the limit => flatten this point entirely
        const f2 = Math.abs(reach) < 1e-9 ? 0 : Math.max(0, room / reach);
        if (f2 < worst) worst = f2;
      }
      if (worst < 1) {
        const dx = B[0] - A[0], dy = B[1] - A[1];
        for (let i = 1; i < n - 1; i++) {
          const f = i / (n - 1);
          const cx = A[0] + dx * f, cy = A[1] + dy * f;
          path[i][0] = cx + (path[i][0] - cx) * worst;
          path[i][1] = cy + (path[i][1] - cy) * worst;
        }
      }
    }

    for (const p of path) p[1] = Math.max(-84, Math.min(84, p[1]));
    return path;
  }

  /**
   * Mirror a path about its own chord, reversed so it runs destination → origin.
   *
   * This is how a two-way pair gets its lens: the reverse direction is the exact
   * reflection of the forward one, so the two arcs meet only at the endpoints and
   * cannot cross — whatever shape the forward arc has, including its asymmetry.
   */
  function mirrorPath(path) {
    const n = path.length;
    const A = path[0], B = path[n - 1];
    const dx = B[0] - A[0], dy = B[1] - A[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return path.map((p) => [p[0], p[1]]).reverse();
    const ux = dx / len, uy = dy / len;          // unit vector along the chord
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      const vx = path[i][0] - A[0], vy = path[i][1] - A[1];
      const along = vx * ux + vy * uy;           // component parallel to the chord
      const perp = vx * uy - vy * ux;            // signed distance from the chord
      // rebuild with the perpendicular component negated: same distance along the
      // chord, opposite side of it
      out[n - 1 - i] = [
        A[0] + ux * along - uy * perp,
        A[1] + uy * along + ux * perp,
      ];
    }
    return out;
  }

  /** Rough on-screen length of a path, in degrees. */
  function pathLength(path) {
    let len = 0;
    for (let i = 1; i < path.length; i++) {
      len += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    }
    return len;
  }

  /** How many dots a route is worth: one per `dotUnit` of trade, rounded. */
  function dotCount(value, dotUnit, maxPerArc) {
    if (!(value > 0) || !(dotUnit > 0)) return 0;
    return Math.max(0, Math.min(maxPerArc | 0, Math.round(value / dotUnit)));
  }

  /**
   * One year's dots, as flat typed arrays.
   *
   * @param opts {dotUnit, maxPerArc, uniformSpeed, spread, spreadMax, colorFrom, colorTo,
   *              windowMs, startAt, carry}
   *
   * `carry` (Map routeKey → next departure, absolute ms) is what keeps a route's
   * rhythm unbroken across a year boundary: its interval changes when its trade
   * changes, but its phase is carried over instead of being reset from the hash.
   * Without it the big corridors visibly gap or double up every time the year
   * flips.
   *
   * `depart01` — when the dot leaves, as a fraction of the departure window.
   * `flight01` — how long it flies, as a fraction of the longest route's flight
   *              (with `uniformSpeed`, proportional to route length, so every dot
   *              crosses the map at the same speed).
   * `amp`      — signed lateral offset at mid-route: the swarm.
   */
  function buildDots(arcs, opts) {
    const uniform = opts.uniformSpeed !== false;
    const windowMs = opts.windowMs > 0 ? opts.windowMs : 1;
    const startAt = opts.startAt || 0;
    const carry = opts.carry || null;

    const refLen = opts.refLengthDeg > 0 ? opts.refLengthDeg : 270;
    const lens = new Map();
    for (const arc of arcs) lens.set(arc, pathLength(arc.path));

    let count = 0;
    for (const arc of arcs) count += dotCount(arc.value, opts.dotUnit, opts.maxPerArc);

    const d = {
      count,
      paths: [],
      arcByPath: [],                   // arc behind each path, parallel to `paths`
      focus: null,                     // per-path alpha multiplier, set by setFocus()
      pathIdx: new Int32Array(count),
      depart01: new Float32Array(count),
      flight01: new Float32Array(count),
      amp: new Float32Array(count),
      from: new Uint8Array(count * 3),
      to: new Uint8Array(count * 3),
      positions: new Float32Array(count * 2),
      colors: new Uint8Array(count * 4),
      span01: 1,                       // max(depart01 + flight01), set below
    };

    let k = 0;
    let span = 0;
    for (const arc of arcs) {
      const n = dotCount(arc.value, opts.dotUnit, opts.maxPerArc);
      if (n < 1) continue;
      const pathIndex = d.paths.push(arc.path) - 1;
      d.arcByPath.push(arc);                 // lets focus be re-flagged without a rebuild

      // how far this route's dots may stray sideways: a fraction of its own
      // chord, so a Baltic hop doesn't spread as wide as a Pacific crossing
      const p0 = arc.path[0], p1 = arc.path[arc.path.length - 1];
      const chord = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      // …but capped: without a ceiling an ocean crossing spreads several times
      // wider than anything in the reference does.
      const cap = opts.spreadMax > 0 ? opts.spreadMax : Infinity;
      const maxAmp = Math.min((opts.spread || 0) * chord, cap);

      // Normalised against a FIXED reference, never against this generation's
      // longest path: otherwise a route's speed changes when some *other* long
      // route enters or leaves the year's set, and old and new dots travel the
      // same corridor at different speeds — the seam at every year boundary.
      const flight = uniform
        ? Math.max(0.08, Math.min(1, lens.get(arc) / refLen))
        : 1;

      // departures are a steady beat for this route: one every `interval`.
      const interval = windowMs / n;
      let first;
      if (carry && carry.has(arc.key)) {
        // resume the beat: keep the phase, expressed in the new interval
        const rel = (((carry.get(arc.key) - startAt) % interval) + interval) % interval;
        first = startAt + rel;
      } else {
        first = startAt + hash01(arc.key) * interval;   // new route: arbitrary but stable
      }
      if (carry) carry.set(arc.key, first + n * interval);
      const cFrom = opts.colorFrom(arc);
      const cTo = opts.colorTo(arc);

      for (let i = 0; i < n; i++, k++) {
        d.pathIdx[k] = pathIndex;
        d.depart01[k] = (first + i * interval - startAt) / windowMs;
        d.flight01[k] = flight;
        d.amp[k] = maxAmp * (hash01(arc.key + ':' + i) * 2 - 1);
        d.from[k * 3] = cFrom[0]; d.from[k * 3 + 1] = cFrom[1]; d.from[k * 3 + 2] = cFrom[2];
        d.to[k * 3] = cTo[0]; d.to[k * 3 + 1] = cTo[1]; d.to[k * 3 + 2] = cTo[2];
        if (d.depart01[k] + flight > span) span = d.depart01[k] + flight;
      }
    }
    d.span01 = span || 1;
    d.focus = new Float32Array(d.paths.length).fill(1);
    return d;
  }

  /** When the last dot of this set lands, in ms after the set started. */
  function durationMs(d, windowMs, flightMs) {
    let last = 0;
    for (let k = 0; k < d.count; k++) {
      const t = d.depart01[k] * windowMs + d.flight01[k] * flightMs;
      if (t > last) last = t;
    }
    return last;
  }

  /**
   * Refill `positions` and `colors` for a moment in this set's life.
   *
   * @param elapsedMs  ms since the set started departing (may exceed its duration)
   * @param opts {windowMs, flightMs, fadeEnds, opacity, stayInFrame, dimColor}
   * @returns number of dots currently in flight
   *
   * A dot that has not left yet, or has already landed, gets alpha 0 rather than
   * being removed — the buffers stay a fixed size for the whole year.
   */
  function sampleDots(d, elapsedMs, opts) {
    const fade = opts.fadeEnds > 0 ? opts.fadeEnds : 0;
    const alpha = opts.opacity;
    const windowMs = opts.windowMs;
    const flightMs = opts.flightMs;
    const dim = opts.dimColor || null;
    const lut = opts.lut || null;             // 256×3 ramp, built by rampLut()
    let flying = 0;

    for (let k = 0; k < d.count; k++) {
      const c = k * 4;
      const flight = d.flight01[k] * flightMs;
      const p = flight > 0 ? (elapsedMs - d.depart01[k] * windowMs) / flight : 2;
      if (p < 0 || p > 1) { d.colors[c + 3] = 0; continue; }   // not yet, or landed
      flying++;

      const path = d.paths[d.pathIdx[k]];
      const last = path.length - 1;
      const x = p * last;
      const i0 = x < last ? x | 0 : last;
      const i1 = i0 < last ? i0 + 1 : last;
      const f = x - i0;
      const a = path[i0], b = path[i1];
      let lon = a[0] + (b[0] - a[0]) * f;
      let lat = a[1] + (b[1] - a[1]) * f;

      // swarm: sideways offset that vanishes at both endpoints and peaks
      // mid-route — a spindle around the corridor, not a single thread.
      const amp = d.amp[k];
      if (amp) {
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-9) {
          const off = amp * Math.sin(Math.PI * p);
          lon += (-dy / len) * off;
          lat += (dx / len) * off;
        }
      }
      if (opts.stayInFrame !== false) {
        if (lon > 180) lon = 180; else if (lon < -180) lon = -180;
      }
      if (lat > 84) lat = 84; else if (lat < -84) lat = -84;
      d.positions[k * 2] = lon;
      d.positions[k * 2 + 1] = lat;

      // focus: routes outside the selection keep flying — cooler and fainter,
      // never invisible. Emphasis, not a filter.
      const fm = d.focus[d.pathIdx[k]];
      const g = k * 3;
      if (fm < 1 && dim) {
        d.colors[c] = dim[0]; d.colors[c + 1] = dim[1]; d.colors[c + 2] = dim[2];
      } else if (lut) {
        const li = (p * 255) | 0, l3 = li * 3;
        d.colors[c] = lut[l3]; d.colors[c + 1] = lut[l3 + 1]; d.colors[c + 2] = lut[l3 + 2];
      } else {
        d.colors[c] = d.from[g] + (d.to[g] - d.from[g]) * p;
        d.colors[c + 1] = d.from[g + 1] + (d.to[g + 1] - d.from[g + 1]) * p;
        d.colors[c + 2] = d.from[g + 2] + (d.to[g + 2] - d.from[g + 2]) * p;
      }
      const e = fade ? Math.min(1, p / fade, (1 - p) / fade) : 1;
      d.colors[c + 3] = alpha * (e > 0 ? e : 0) * fm;
    }
    return flying;
  }

  /** Build a 256-entry colour table from ordered [t, [r,g,b]] stops, so a dot's
   *  colour is a table lookup rather than a two-colour lerp. */
  function rampLut(stops) {
    const lut = new Uint8Array(256 * 3);
    const s = stops.slice().sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let a = s[0], b = s[s.length - 1];
      for (let j = 0; j < s.length - 1; j++) {
        if (t >= s[j][0] && t <= s[j + 1][0]) { a = s[j]; b = s[j + 1]; break; }
      }
      const span = b[0] - a[0];
      const f = span > 0 ? (t - a[0]) / span : 0;
      for (let ch = 0; ch < 3; ch++) lut[i * 3 + ch] = a[1][ch] + (b[1][ch] - a[1][ch]) * f;
    }
    return lut;
  }

  return { hash01, curvedPath, mirrorPath, pathLength, dotCount, buildDots, sampleDots,
           durationMs, rampLut };
})();
