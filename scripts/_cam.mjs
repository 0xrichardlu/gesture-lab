// Private real-camera measurement: numbers by default; screenshots only into the given scratch dir.
import { chromium } from 'playwright';
const [, , outDir, ...ids] = process.argv;
const ctx = await chromium.launchPersistentContext('', { channel: 'chrome', headless: false, viewport: { width: 1280, height: 800 }, args: ['--window-position=0,0', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling', '--disable-features=UseEcoQoSForBackgroundProcess,CalculateNativeWinOcclusion'] });
await ctx.grantPermissions(['camera'], { origin: 'http://localhost:5173' });
const p = ctx.pages()[0] ?? await ctx.newPage(); await p.bringToFront();
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto('http://localhost:5173/?perf' + (process.env.Q ?? '') + '#/');
await p.waitForTimeout(1500);
if (await p.locator('#start-cam').isVisible()) await p.click('#start-cam');
try { await p.waitForFunction(() => window.__lab?.stage, null, { timeout: 40000 }); }
catch { console.log('STUCK', await p.locator('#loading').textContent(), '|', await p.locator('#gate-error').textContent(), errs); await ctx.close(); process.exit(1); }
for (const id of ids) {
  await p.evaluate((h) => { location.hash = h; }, '#/' + id);
  await p.waitForTimeout(+(process.env.WAIT ?? 5000));
  console.log(`== ${id}\n` + await p.locator('#perf').textContent());
  if (outDir !== '-') await p.screenshot({ path: `${outDir}/${id}.jpg`, type: 'jpeg', quality: 85 });
}
console.log('errors', errs);
await ctx.close();
