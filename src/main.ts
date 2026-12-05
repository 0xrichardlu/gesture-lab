import { openCamera } from './core/camera';
import { HandWorker } from './core/tracker';
import { GestureTracker, type Frame, type Hand } from './core/gestures';
import { Stage } from './core/stage';
import { Recorder, type Clip, type Framing } from './core/recorder';
import { SyntheticCamera, PointerHands, walkIn } from './core/synthetic';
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
/** Demos with number-key modes (1..n); the current mode is kept in the URL so links reopen it. */
const MODES: Record<string, number> = { water: 3, ink: 3 };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const coarse = matchMedia('(pointer: coarse)').matches;

/** "#/ink?mode=2" -> { id: 'ink', mode: 2 } */
function parseHash() {
  const [path, q = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const mode = Number(new URLSearchParams(q).get('mode')) || 0;
  return { id: path, mode };
}
const hashFor = (id: string, mode: number) => `#/${id}${mode > 1 ? `?mode=${mode}` : ''}`;

type Source = 'camera' | 'synthetic';
let started = false;

function setLoading(text: string | null) {
  const el = $('loading');
  el.hidden = text === null;
  if (text !== null) el.textContent = text;
}

/** The landing gate: nothing asks for the camera until the visitor chooses to start. */
function gate() {
  startCardPreviews();
  $('home').hidden = false;
  document.body.dataset.demo = 'home';
  setLoading(null);
  const go = (src: Source) => { if (!started) { started = true; boot(src).catch(fail); } };
  $('start-cam').onclick = () => go('camera');
  $('start-mouse').onclick = () => go('synthetic');
  $('start-mouse').textContent = coarse ? 'No camera? Use touch' : 'No camera? Use your mouse';
  if (coarse) $('legend').textContent = 'One finger = pointing finger · Tap = pinch · Two fingers = open palm · Three = fist';
  // Choosing a card before starting starts the camera, then opens that demo
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.cards a')) {
    a.addEventListener('click', () => { if (!started) setTimeout(() => go('camera')); });
  }
  const { id } = parseHash();
  if (routes[id]) $('gate-title').textContent = `Open ${id[0].toUpperCase() + id.slice(1)}`;

  if (params.has('synthetic')) return go('synthetic');
  // Returning visitors who already granted the camera go straight in
  navigator.permissions?.query({ name: 'camera' as PermissionName })
    .then((p) => { if (p.state === 'granted') go('camera'); })
    .catch(() => {});
}

function fail(e: unknown) {
  console.error(e);
  started = false;
  const msg = (e as Error)?.message ?? String(e);
  setLoading(null);
  $('gate-error').hidden = false;
  $('gate-error').textContent = `Could not start the camera (${msg}). Check the browser's camera permission, or whether another app is using it, or try it with your ${coarse ? 'finger' : 'mouse'} instead.`;
}

async function boot(source: Source) {
  $('gate').hidden = true;
  setLoading(source === 'camera' ? 'Asking for the camera…' : 'Setting the scene…');

  let video: HTMLVideoElement, width: number, height: number;
  let syn: SyntheticCamera | null = null;
  if (source === 'camera') {
    video = document.createElement('video');
    let cam;
    try { cam = await openCamera(video); } catch (e) { $('gate').hidden = false; throw e; }
    console.info('[camera]', cam);
    ({ width, height } = cam);
    const sel = $<HTMLSelectElement>('cam-select');
    for (const c of cam.cams) sel.add(new Option(c.label || c.deviceId.slice(0, 8), c.deviceId, false, c.deviceId === cam.deviceId));
    sel.onchange = async () => {
      await openCamera(video, sel.value);
      location.reload(); // resolution / aspect ratio may have changed; reloading is simplest
    };
  } else {
    syn = new SyntheticCamera();
    await syn.start();
    video = syn.video;
    ({ width, height } = syn);
    document.body.classList.add('synthetic');
  }

  const aspect = width / height;
  const stage = new Stage($('stage'), video, aspect);
  const gestures = new GestureTracker(aspect);
  // The palm detector only takes 192-224 px input, so a 640-wide frame is plenty.
  const detW = 640, detH = Math.round(640 / aspect);
  let hands: HandWorker | null = null;
  if (source === 'camera') {
    setLoading('Loading the hand-tracking model…');
    const handsDelegate = params.get('hands')?.toUpperCase() === 'CPU' ? 'CPU' : 'GPU';
    hands = await HandWorker.create(handsDelegate);
    console.info('[hands] worker delegate =', hands.delegate);
  }
  const pointer = syn ? new PointerHands($('stage'), aspect) : null;

  // Timings in ms (exponential average); detectHz = detections per second.
  const perf = { hands: 0, seg: 0, detectHz: 0, demo: 0, render: 0, frame: 0 };
  const tick = (k: keyof typeof perf, t0: number) => (perf[k] = perf[k] * 0.9 + (performance.now() - t0) * 0.1);
  // Console debugging: __lab.perf, __lab.hands, and __lab.fakeHands to inject scripted hands.
  // __lab.fakeBody = true replaces the segmentation mask with a synthetic moving silhouette.
  const lab = { get hands() { return lastHands; }, get demo() { return demo; }, stage, perf, pointer, recorder: null as Recorder | null, fakeHands: null as Hand[] | null, fakeBody: !!syn };
  Object.assign(window, { __lab: lab });
  setLoading(null);

  const ctx: DemoCtx = { stage, hud: stage.hud, video, setHint: (t) => ($('hint').textContent = t) };
  let demo: Demo = home();
  let demoId = '';
  let mode = 1;
  let ready = false; // don't call update() before init() has finished
  let debug = false;
  let switching = 0;
  let guideUntil = 0;
  let routedAt = 0, enteredAt = 0;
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
    const { id: rawId, mode: m } = parseHash();
    const id = routes[rawId] ? rawId : '';
    const token = ++switching;
    const factory = id ? await routes[id]() : home;
    if (token !== switching) return;
    ready = false;
    demo.dispose?.();
    demo = factory();
    demoId = id;
    mode = 1;
    $('home').hidden = !!id;
    $('demo-name').textContent = demo.title;
    document.body.dataset.demo = id || 'home';
    stage.body.setEnabled(!!demo.needsBody);
    hands?.setBody(!!demo.needsBody);
    await demo.init(ctx);
    if (MODES[id] && m > 1 && m <= MODES[id]) setMode(m);
    showGuide(demo);
    routedAt = enteredAt = performance.now();
    if (token === switching) ready = true;
  }
  function setMode(m: number) {
    mode = m;
    demo.onKey?.(new KeyboardEvent('keydown', { key: String(m) }));
    history.replaceState(null, '', hashFor(demoId, m));
  }
  addEventListener('hashchange', route);
  await route();

  // ---- Recording: countdown, a fixed-length clip, then a share sheet
  const recBtn = $<HTMLButtonElement>('rec');
  const frameSel = $<HTMLSelectElement>('rec-frame');
  if (aspect < 1) frameSel.querySelector<HTMLOptionElement>('option[value="tall"]')!.remove(); // portrait camera: "full" is already vertical
  const countEl = $('countdown');
  let countdown = 0;
  const recorder = new Recorder([stage.renderer.domElement, stage.hudCanvas], showShare);
  const toggleRec = () => {
    if (countdown) { clearInterval(countdown); countdown = 0; countEl.hidden = true; recBtn.classList.remove('arm'); return; }
    if (recorder.active) { recorder.stop(); return; }
    let n = 3;
    countEl.hidden = false;
    countEl.textContent = String(n);
    recBtn.classList.add('arm');
    countdown = window.setInterval(() => {
      if (--n > 0) { countEl.textContent = String(n); return; }
      clearInterval(countdown); countdown = 0;
      countEl.hidden = true;
      recBtn.classList.remove('arm');
      recorder.start(frameSel.value as Framing);
    }, 800);
  };
  recBtn.onclick = toggleRec;
  lab.recorder = recorder;

  const share = $('share');
  let clip: Clip | null = null;
  function caption() {
    const url = location.origin + location.pathname + hashFor(demoId, mode);
    return { url, text: `Made with my hands, in the browser: ${demo.title || 'Gesture Lab'} ✋ ${url}` };
  }
  function showShare(c: Clip) {
    if (clip) URL.revokeObjectURL(clip.url);
    clip = c;
    const v = $<HTMLVideoElement>('share-video');
    v.src = c.url;
    v.play().catch(() => {});
    share.dataset.framing = c.framing;
    const file = new File([c.blob], `gesture-lab-${demoId || 'clip'}.${c.ext}`, { type: c.blob.type });
    $('share-native').hidden = !navigator.canShare?.({ files: [file] });
    $('share-native').onclick = () => navigator.share({ files: [file], text: caption().text }).catch(() => {});
    $('share-dl').onclick = () => {
      const a = document.createElement('a');
      a.href = c.url; a.download = file.name; a.click();
    };
    $('share-caption').textContent = caption().text;
    share.hidden = false;
  }
  $('share-copy').onclick = async () => {
    await navigator.clipboard.writeText(caption().text).catch(() => {});
    $('share-copy').textContent = 'Copied';
    setTimeout(() => ($('share-copy').textContent = 'Copy caption + link'), 1500);
  };
  $('share-close').onclick = () => { share.hidden = true; $<HTMLVideoElement>('share-video').pause(); };

  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLSelectElement || e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 'd') debug = !debug;
    else if (k === 'r') toggleRec();
    else if (k === 'escape') { if (!share.hidden) $('share-close').click(); else location.hash = '#/'; }
    else if (MODES[demoId] && /^[1-9]$/.test(k) && +k <= MODES[demoId]) setMode(+k);
    else demo.onKey?.(e);
  });

  // ---- Adaptive quality: if a demo can't hold ~40 fps, render fewer pixels (phones, integrated GPUs)
  const ratios = [Math.min(devicePixelRatio, 1.5), 1, 0.75, 0.6].filter((r, i, a) => i === 0 || r < a[0]);
  let ratioIdx = 0, slowSince = 0;
  function adapt(now: number) {
    if (!ready || !demoId || now - routedAt < 2500 || ratioIdx >= ratios.length - 1) { slowSince = 0; return; }
    if (fps >= 40) { slowSince = 0; return; }
    if (!slowSince) slowSince = now;
    if (now - slowSince > 2000) {
      stage.renderer.setPixelRatio(ratios[++ratioIdx]);
      stage.resize();
      console.info('[quality] pixel ratio ->', ratios[ratioIdx]);
      slowSince = 0;
      routedAt = now;
    }
  }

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

    let frame: Frame;
    if (hands) {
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
      frame = { t: now / 1000, dt, fps, hands: (lastHands = gestures.extrapolate(now / 1000)) };
      if (video.currentTime !== lastVideoTime && !hands.busy) {
        lastVideoTime = video.currentTime;
        hands.send(video, detW, detH, now);
      }
    } else {
      syn!.paint(now / 1000, walkIn((now - enteredAt) / 1000));
      frame = { t: now / 1000, dt, fps, hands: (lastHands = pointer!.hands(now)) };
    }
    if (lab.fakeHands) frame.hands = lab.fakeHands; // debugging: scripted hands replace the camera
    if (stage.body.enabled) {
      stage.body.fake(lab.fakeBody ? now / 1000 : null, syn ? walkIn((now - enteredAt) / 1000) : 0);
      stage.body.step(dt);
      if (stage.body.present) recorder.focusX = recorder.focusX * 0.95 + stage.body.centroid.x * 0.05;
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
    recBtn.classList.toggle('on', recorder.active);
    recBtn.style.setProperty('--p', String(recorder.progress));
    adapt(now);
    tick('frame', now);
  }
  loop();
  setInterval(() => (fpsEl.textContent = `${fps.toFixed(0)} fps`), 500);
}

gate();
