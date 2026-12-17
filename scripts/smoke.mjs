// Smoke test: open every effect in no-camera mode (?synthetic=1) in headless Chromium, play with it
// using the mouse for a few seconds, and fail on any page error, console error or a stalled render loop.
// Usage: npm run build && npm run smoke        (SMOKE_URL=http://localhost:5173/ to test the dev server)
// Screenshots go to smoke-shots/ (synthetic scene only, no camera involved).
import { chromium } from 'playwright';
import { preview } from 'vite';
import fs from 'node:fs';

const shotsDir = 'smoke-shots';
fs.mkdirSync(shotsDir, { recursive: true });

let server, base = process.env.SMOKE_URL;
if (!base) {
  server = await preview({ preview: { port: 4173, strictPort: false } });
  base = server.resolvedUrls.local[0];
}

// Effect ids come straight from the registry, so new effects are tested automatically
const reg = fs.readFileSync('src/effects.ts', 'utf8');
const ids = [...reg.matchAll(/^\s+id: '([a-z0-9-]+)'/gm)].map((m) => m[1]);

const browser = await chromium.launch({
  // Local runs can use the installed Chrome; CI installs Playwright's Chromium
  channel: process.env.CI ? undefined : process.env.SMOKE_CHANNEL ?? 'chrome',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    // A fake camera (test pattern), so the real camera path can be tested too
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const problems = [];
let current = 'home';
page.on('pageerror', (e) => problems.push(`[${current}] page error: ${e.message}`));
page.on('response', (r) => { if (r.status() >= 400) problems.push(`[${current}] HTTP ${r.status()} ${r.url()}`); });
page.on('console', (m) => {
  if (m.type() === 'error' && /Failed to load resource/.test(m.text())) return; // reported with its URL above
  if (/^(INFO|WARNING|[IW]\d{4})/.test(m.text())) return; // MediaPipe logs info lines through console.error
  else if (m.type() === 'error') problems.push(`[${current}] console error: ${m.text()}`);
});

const frames = () => page.evaluate(() => new Promise((r) => {
  let n = 0; const t0 = performance.now();
  const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else r(n); };
  requestAnimationFrame(f);
}));

await page.goto(`${base}?synthetic=1#/`);
await page.waitForFunction(() => (window).__lab?.stage, null, { timeout: 30000 });
const cards = await page.locator('.cards .card').count();
console.log(`home: ${cards} cards`);
if (cards < ids.length - 1) problems.push(`[home] expected cards for the listed effects, found ${cards}`);

const results = [];
for (const id of ids) {
  current = id;
  await page.evaluate((h) => { location.hash = h; }, `#/${id}`);
  await page.waitForFunction((t) => document.body.dataset.demo === t, id, { timeout: 20000 });
  await page.waitForTimeout(800);
  const box = await page.locator('#stage').boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  // Point and draw, click (pinch), sweep an open palm (right-drag), make a fist
  await page.mouse.move(...at(0.25, 0.35));
  await page.mouse.down();
  for (let i = 0; i <= 30; i++) await page.mouse.move(...at(0.25 + i * 0.015, 0.35 + Math.sin(i / 5) * 0.12), { steps: 2 });
  await page.mouse.up();
  if (id === 'orbit') {
    // A round waits for an open palm or a click; the drag above may already have clicked
    if (await page.evaluate(() => (window).__lab?.demo?.debug?.game?.phase === 'ready')) await page.mouse.click(...at(0.5, 0.5));
    await page.waitForFunction(() => (window).__lab?.demo?.debug?.game?.phase === 'playing' && (window).__lab?.demo?.debug?.game?.shards > 0, null, { timeout: 8000 });
  }
  await page.mouse.click(...at(0.5, 0.5));
  if (id === 'orbit') {
    try {
      await page.waitForFunction(() => (window).__lab?.demo?.debug?.burstSource === 'click', null, { timeout: 5000 });
      const state = await page.evaluate(() => (window).__lab.demo.debug.game);
      if (state.shield !== 3 || state.timeLeft > 45 || state.shards < 1) problems.push(`[orbit] game did not enter the expected initial state: ${JSON.stringify(state)}`);
    } catch {
      problems.push('[orbit] canvas click did not trigger a supernova');
    }
  }
  await page.mouse.move(...at(0.3, 0.3));
  await page.mouse.down({ button: 'right' });
  for (let i = 0; i <= 20; i++) await page.mouse.move(...at(0.3 + i * 0.02, 0.3 + i * 0.01), { steps: 2 });
  await page.mouse.up({ button: 'right' });
  await page.keyboard.down('f'); await page.waitForTimeout(300); await page.keyboard.up('f');
  const fps = await frames();
  const title = await page.evaluate(() => (window).__lab.demo.title);
  await page.screenshot({ path: `${shotsDir}/${id}.png` });
  results.push({ id, title, fps });
  if (!title) problems.push(`[${id}] demo did not start`);
  if (fps < 1) problems.push(`[${id}] render loop stalled (${fps} frames in 1 s)`);
}

console.table(results);

// Camera path: start the (fake) camera, which loads the tracking workers and models, and check that
// hand detection actually runs. Mouse mode never touches the workers, so this is the only thing that
// catches a worker that a production build failed to bundle.
current = 'camera';
await page.goto(`${base}#/water`);
await page.waitForTimeout(1500);
if (await page.locator('#start-cam').isVisible()) await page.click('#start-cam'); // otherwise it started by itself (permission granted)
try {
  await page.waitForFunction(() => (window).__lab?.stage, null, { timeout: 180000 });
  await page.waitForFunction(() => (window).__lab.perf.detectHz > 0, null, { timeout: 60000 });
  const p = await page.evaluate(() => (window).__lab.perf);
  if (![p.feedbackP50, p.feedbackP95, p.syncP50, p.syncP95].every(Number.isFinite) || p.feedbackP95 < p.feedbackP50 || p.syncP95 < p.syncP50) {
    problems.push('[camera] invalid feedback/sync percentile metrics');
  }
  console.log(`camera: hand detection ${p.detectHz}/s, ${p.hands.toFixed(1)} ms · feedback p50/p95 ${p.feedbackP50.toFixed(1)}/${p.feedbackP95.toFixed(1)} ms · sync p50/p95 ${p.syncP50.toFixed(1)}/${p.syncP95.toFixed(1)} ms`);
} catch {
  problems.push(`[camera] tracking never started (stuck at: ${await page.locator('#loading').textContent().catch(() => '?')})`);
}
await browser.close();
await server?.close();
if (problems.length) {
  console.error('\nSmoke test FAILED:\n' + problems.join('\n'));
  process.exit(1);
}
console.log('Smoke test passed.');
