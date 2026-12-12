import { chromium } from 'playwright';
import fs from 'node:fs';
const img = 'data:image/jpeg;base64,' + fs.readFileSync(process.argv[2]).toString('base64');
const b = await chromium.launch({ channel: 'chrome', headless: false, args: ['--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
const p = await b.newPage();
await p.goto('http://localhost:5173/bench.html'); await p.waitForFunction(() => window.run);
p.evaluate((d) => window.run(d), img);
await p.waitForFunction(() => document.getElementById('o').textContent.includes('DONE'), null, { timeout: 150000 });
console.log(await p.locator('#o').textContent()); await b.close();
