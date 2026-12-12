import { chromium } from 'playwright';
const URL = 'https://0xrichardlu.github.io/gesture-lab/';
const ctx = await chromium.launchPersistentContext('', { channel: 'chrome', headless: false, viewport: { width: 1280, height: 800 }, args: ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
await ctx.grantPermissions(['camera'], { origin: 'https://0xrichardlu.github.io' });
const p = ctx.pages()[0]; await p.bringToFront();
const errs = []; p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => (m.type() === 'error' || m.type() === 'warning' || /[(hands|seg|camera)]/.test(m.text())) && errs.push(m.type() + ': ' + m.text().slice(0, 200))); p.on('requestfailed', (r) => errs.push('FAILED ' + r.url()));
const mode = process.argv[2] ?? 'synthetic';
await p.goto(URL + (mode === 'synthetic' ? '?synthetic=1&perf' : '?perf') + '#/', { waitUntil: 'networkidle' });
await p.waitForTimeout(1500);
if (mode !== 'synthetic' && await p.locator('#start-cam').isVisible()) await p.click('#start-cam');
try { await p.waitForFunction(() => window.__lab?.stage, null, { timeout: 60000 }); } catch { console.log('STUCK', await p.locator('#loading').textContent().catch(() => ''), JSON.stringify(errs)); const net = []; await ctx.close(); process.exit(1); }
for (const id of ['water', 'fireflies', 'garden', 'ink', 'sand', 'shadows']) {
  await p.evaluate((id) => (location.hash = '#/' + id), id);
  await p.mouse.move(500, 400); await p.mouse.down(); for (let i = 0; i < 20; i++) await p.mouse.move(500 + i * 15, 400 + Math.sin(i) * 60); await p.mouse.up();
  await p.waitForTimeout(3000);
  console.log(id.padEnd(10), (await p.locator('#perf').textContent()).split('\n').slice(0, 2).join(' | '));
}
console.log('errors', JSON.stringify(errs));
await ctx.close();
