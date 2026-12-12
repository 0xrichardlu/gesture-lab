import { chromium } from 'playwright';
const id = process.argv[2];
const b = await chromium.launch({ channel: 'chrome', headless: false });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
await p.goto(`http://localhost:5173/?synthetic=1&perf#/${id}`);
await p.waitForFunction((id) => window.__lab?.demo && document.body.dataset.demo === id, id, { timeout: 30000 });
await p.waitForTimeout(3500);
const samples = [];
for (let r = 0; r < 3; r++) {
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    await p.evaluate(([t, r]) => { const L = __lab; L.fakeHands = [L.makeHand(0, r % 2 ? 0.8 - t * 0.6 : 0.2 + t * 0.6, 0.35 + r * 0.15, 'open', L.stage.aspect, 0.16)]; }, [t, r]);
    await p.waitForTimeout(25);
  }
  await p.evaluate(() => (__lab.fakeHands = []));
  await p.waitForTimeout(600);
  samples.push(await p.evaluate(() => ({ fps: Math.round(1000 / __lab.perf.frame) , ...Object.fromEntries(['demo', 'render', 'frame'].map((k) => [k, +__lab.perf[k].toFixed(2)])), dbg: JSON.stringify(__lab.demo.debug).slice(0, 90) })));
}
console.log(samples);
await b.close();
