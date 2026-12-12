import { chromium } from 'playwright';
const [out, id, ...modes] = process.argv.slice(2);
const b = await chromium.launch({ channel: 'chrome', headless: false });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(`http://localhost:5173/?synthetic=1#/${id}`);
await p.waitForFunction((id) => window.__lab?.demo && document.body.dataset.demo === id, id, { timeout: 30000 });
await p.waitForTimeout(3500);
for (const m of modes.length ? modes : ['0']) {
  if (m !== '0') await p.keyboard.press(m);
  await p.keyboard.press(' ');
  for (let i = 0; i <= 60; i++) {
    const t = i / 60;
    await p.evaluate(([t, gst]) => { const L = __lab; L.fakeHands = [L.makeHand(0, 0.15 + t * 0.6, 0.5 + 0.22 * Math.sin(t * 9), gst, L.stage.aspect, 0.16)]; }, [t, process.env.G ?? 'point']);
    await p.waitForTimeout(25);
  }
  await p.evaluate(() => (__lab.fakeHands = []));
  await p.waitForTimeout(700);
  await p.screenshot({ path: `${out}/${id}-${m}.jpg`, type: 'jpeg', quality: 85 });
  if (process.env.AFTER) { await p.waitForTimeout(+process.env.AFTER); await p.screenshot({ path: `${out}/${id}-${m}-later.jpg`, type: 'jpeg', quality: 85 }); }
}
console.log('errors', errs);
await b.close();
