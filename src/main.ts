import { openCamera } from './core/camera';
import { HandWorker } from './core/tracker';
import { GestureTracker, type Frame, type Hand } from './core/gestures';
import { Stage } from './core/stage';
import { Recorder } from './core/recorder';
import { drawDebug } from './core/draw';
import type { Demo, DemoCtx } from './demos/types';
import { home, startCardPreviews } from './demos/home';

const routes: Record<string, () => Promise<() => Demo>> = {
  water: () => import('./demos/water').then((m) => m.water),
  fireflies: () => import('./demos/fireflies').then((m) => m.fireflies),
  garden: () => import('./demos/garden').then((m) => m.garden),
  ink: () => import('./demos/ink').then((m) => m.ink),
  sand: () => import('./demos/sand').then((m) => m.sand),
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

async function boot() {
  startCardPreviews();
  const video = document.createElement('video');
  const cam = await openCamera(video);
  console.info('[camera]', cam);

  const sel = $<HTMLSelectElement>('cam-select');
  for (const c of cam.cams) {
    sel.add(new Option(c.label || c.deviceId.slice(0, 8), c.deviceId, false, c.deviceId === cam.deviceId));
  }
  sel.onchange = async () => {
    await openCamera(video, sel.value);
    location.reload(); // resolution / aspect ratio may have changed; reloading is simplest
  };

  const aspect = cam.width / cam.height;
  const stage = new Stage($('stage'), video, aspect);
  const gestures = new GestureTracker(aspect);
  const handsDelegate = new URLSearchParams(location.search).get('hands')?.toUpperCase() === 'CPU' ? 'CPU' : 'GPU';
  // The palm detector only takes 192-224 px input, so a 640-wide frame is plenty.
  const detW = 640, detH = Math.round(640 / aspect);
  const hands = await HandWorker.create(handsDelegate);
  console.info('[hands] worker delegate =', hands.delegate);
  // Timings in ms (exponential average); detectHz = detections per second.
  const perf = { hands: 0, seg: 0, detectHz: 0, demo: 0, render: 0, frame: 0 };
  const tick = (k: keyof typeof perf, t0: number) => (perf[k] = perf[k] * 0.9 + (performance.now() - t0) * 0.1);
  // Console debugging: __lab.perf, __lab.hands, and __lab.fakeHands to inject scripted hands.
  // __lab.fakeBody = true replaces the segmentation mask with a synthetic moving silhouette.
  const lab = { get hands() { return lastHands; }, get demo() { return demo; }, stage, perf, fakeHands: null as Hand[] | null, fakeBody: false };
  Object.assign(window, { __lab: lab });
  const recorder = new Recorder([stage.renderer.domElement, stage.hudCanvas]);
  $('loading').hidden = true;

  const ctx: DemoCtx = { stage, hud: stage.hud, video, setHint: (t) => ($('hint').textContent = t) };
  let demo: Demo = home();
  let ready = false; // don't call update() before init() has finished
  let debug = false;
  let switching = 0;
  let guideUntil = 0;
  const guideEl = $('guide');

  function showGuide(d: Demo) {
    if (!d.guide) { guideEl.hidden = true; return; }
    guideEl.innerHTML = `<h3>${d.title}</h3>` + d.guide.map(([g, e]) => `<div><b>${g}</b><span>${e}</span></div>`).join('');
    guideEl.hidden = false;
    guideEl.classList.remove('out');
    guideUntil = performance.now() + 5000;
  }
  const hideGuide = () => { if (!guideEl.hidden && guideUntil) { guideUntil = 0; guideEl.classList.add('out'); } };

  async function route() {
    const id = location.hash.replace(/^#\/?/, '');
    const token = ++switching;
    const factory = routes[id] ? await routes[id]() : home;
    if (token !== switching) return;
    ready = false;
    demo.dispose?.();
    demo = factory();
    $('home').hidden = !!routes[id];
    $('demo-name').textContent = demo.title;
    document.body.dataset.demo = id || 'home';
    stage.body.setEnabled(!!demo.needsBody);
    hands.setBody(!!demo.needsBody);
    await demo.init(ctx);
    showGuide(demo);
    if (token === switching) ready = true;
  }
  addEventListener('hashchange', route);
  await route();

  const recBtn = $<HTMLButtonElement>('rec');
  const toggleRec = () => {
    const on = recorder.toggle();
    recBtn.classList.toggle('on', on);
    recBtn.textContent = on ? '● Stop' : '● Rec';
  };
  recBtn.onclick = toggleRec;

  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement) return;
    const k = e.key.toLowerCase();
    if (k === 'd') debug = !debug;
    else if (k === 'r') toggleRec();
    else if (k === 'escape') location.hash = '#/';
    else demo.onKey?.(e);
  });

  let lastVideoTime = -1;
  let lastHands: Hand[] = [];
  let last = performance.now();
  let fps = 0;
  let detections = 0;
  setInterval(() => { perf.detectHz = detections; detections = 0; }, 1000);
  const fpsEl = $('fps');

  function loop() {
    requestAnimationFrame(loop);
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    fps = fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;

    // Detection runs asynchronously in the worker: send a frame whenever there is a new
    // video frame and the worker is idle; apply results as they come back.
    const res = hands.take();
    if (res) {
      gestures.update(res, res.ts / 1000);
      perf.hands = perf.hands * 0.9 + res.ms * 0.1;
      perf.seg = perf.seg * 0.9 + res.segMs * 0.1;
      if (res.mask) stage.body.push(res.mask);
      detections++;
    }
    const frame: Frame = { t: now / 1000, dt, fps, hands: (lastHands = gestures.extrapolate(now / 1000)) };
    if (video.currentTime !== lastVideoTime && !hands.busy) {
      lastVideoTime = video.currentTime;
      hands.send(video, detW, detH, now);
    }
    if (lab.fakeHands) frame.hands = lab.fakeHands; // debugging: scripted hands replace the camera
    if (stage.body.enabled) {
      stage.body.fake(lab.fakeBody ? now / 1000 : null);
      stage.body.step(dt);
    }
    if (frame.hands.length || (guideUntil && now > guideUntil)) hideGuide();

    stage.hud.clearRect(0, 0, stage.width, stage.height);
    let t1 = performance.now();
    if (ready) demo.update(frame);
    tick('demo', t1);
    t1 = performance.now();
    stage.render();
    tick('render', t1);
    if (debug && demo.title) drawDebug(stage.hud, frame.hands, stage.width, stage.height);
    recorder.capture();
    tick('frame', now);
  }
  loop();
  setInterval(() => (fpsEl.textContent = `${fps.toFixed(0)} fps`), 500);
}

boot().catch((e) => {
  console.error(e);
  $('loading').textContent = 'Could not start: ' + (e?.message ?? e) + ' — check camera permission, or whether another app is using the camera.';
});
