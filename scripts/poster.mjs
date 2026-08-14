// Capture the poster PNG: images/poster.png.
//
//   node scripts/poster.mjs                    # the committed poster, as-is
//   node scripts/poster.mjs '?product=05&year=2018&focus=world&dotunit=500000&ui=0' out.png
//
// Needs Chrome and macOS `sips`. Nothing else — node's own WebSocket drives the
// DevTools protocol, so there is no puppeteer and no node_modules.
//
// ⭐ WHY THIS IS NOT `chrome --headless --screenshot`
// That flag needs `--virtual-time-budget` to let the animation run, and under
// virtual time MapLibre never paints: the fast-forwarded clock starves its tile
// pipeline, so the basemap comes out pure black while deck.gl's dots render
// fine. The picture looks plausible and has no continents in it. Driving Chrome
// over CDP and waiting real seconds is the whole fix.

import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9222;

// ⭐ THE POSTER. 2021 is dense on purpose — 2022 is the collapse, which makes a
//    sparse image; that year belongs in a deep link, not on the poster.
const QUERY = process.argv[2] || '?product=01&year=2021&focus=world&dotunit=500000&ui=0';
const OUT = resolve(process.argv[3] || 'images/poster.png');

// ⭐ Departures spread over year.window (4500 ms) and the longest flight takes
//    particles.flight.medium (6000 ms), so the swarm is fully established well
//    before this. Later is not better: it just picks a different frame.
const WAIT_MS = Number(process.env.POSTER_WAIT || 15000);
const WIDTH = 1600, HEIGHT = 900;

const page = 'file://' + resolve('index.html') + QUERY;
const profile = mkdtempSync(join(tmpdir(), 'poster-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--use-angle=metal', '--enable-gpu',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const cdp = async (ws, method, params = {}) => {
  const id = ++cdp.n;
  const reply = new Promise((done) => {
    const on = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === id) { ws.removeEventListener('message', on); done(msg.result); }
    };
    ws.addEventListener('message', on);
  });
  ws.send(JSON.stringify({ id, method, params }));
  return reply;
};
cdp.n = 0;

try {
  // Chrome needs a moment before the debugging port answers.
  for (let i = 0; ; i++) {
    try { await fetch(`http://127.0.0.1:${PORT}/json/version`); break; }
    catch { if (i > 40) throw new Error('Chrome never opened its debugging port');
            await new Promise((r) => setTimeout(r, 250)); }
  }

  const target = await (await fetch(
    `http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(page)}`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));

  // deviceScaleFactor 2 captures at 3200x1800; downscaling that to 1600x900
  // antialiases far better than rendering at 1600 directly.
  await cdp(ws, 'Emulation.setDeviceMetricsOverride',
    { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  await cdp(ws, 'Page.enable');
  await cdp(ws, 'Page.navigate', { url: page });
  await new Promise((r) => setTimeout(r, WAIT_MS));

  const shot = await cdp(ws, 'Page.captureScreenshot', { format: 'png', fromSurface: true });
  const master = join(profile, 'master.png');
  writeFileSync(master, Buffer.from(shot.data, 'base64'));
  execFileSync('sips', ['--resampleWidth', String(WIDTH), master, '--out', OUT], { stdio: 'ignore' });
  console.log(`${OUT} — ${WIDTH}x${HEIGHT}, captured ${WAIT_MS}ms in`);
} finally {
  chrome.kill();
}
process.exit(0);
