<p align="right"><b>English</b> · <a href="README_zh.md">中文</a></p>

# Gesture Lab · Living Light

**Play with water, fireflies, a living garden, ink, sand, shadow puppets and a cosmic gravity field using only your hands.** Real-time hand and body tracking plus GPU simulations, entirely in your browser. Nothing is uploaded.

<p>
  <a href="https://0xrichardlu.github.io/gesture-lab/"><img alt="Live demo" src="https://img.shields.io/badge/live%20demo-open%20in%20browser-e9d9a8?style=flat-square"></a>
  <img alt="MIT" src="https://img.shields.io/badge/license-MIT-b9d99a?style=flat-square">
  <img alt="Runs locally" src="https://img.shields.io/badge/camera-never%20leaves%20your%20device-9fd3e6?style=flat-square">
  <a href="https://github.com/0xrichardlu/gesture-lab/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/0xrichardlu/gesture-lab?style=flat-square&color=ffb2a8"></a>
</p>

[![Gesture Lab](public/social.jpg)](https://0xrichardlu.github.io/gesture-lab/)

### ▶ [Try it in 5 seconds](https://0xrichardlu.github.io/gesture-lab/)
Open the link, press **Start camera** and raise a hand. No webcam? Press **Use your mouse** and play with a painted stand-in. In Sand, step out of the frame for a moment first so it can see the room behind you. Press **Rec** for a clip of up to 30 seconds (MP4, full, square or vertical; press again to stop early) that you can share straight from the page.

Best in desktop Chrome or Edge; works on recent phones too.

| Water | Fireflies | Garden |
|---|---|---|
| ![Water](docs/water.jpg) | ![Fireflies](docs/fireflies.jpg) | ![Garden](docs/garden.jpg) |

| Ink | Sand | Shadows |
|---|---|---|
| ![Ink](docs/ink.jpg) | ![Sand](docs/sand.jpg) | ![Shadows](docs/shadows.jpg) |

The idea behind every demo: **the effect should change the real camera image, not sit on top of it.** The water refracts your picture, the fireflies light up your hand and your room, and the plants are lit by the colors of your scene and cast shadows onto it.

The demos also know where **your body** is. A person-segmentation model gives each frame a silhouette, so effects can pass behind you, circle around you and react when you move.

## Demos

### Water
A 2D wave equation is solved on the GPU, and the normals of the height field refract the live video. Chromatic dispersion, Fresnel reflection of a blurred "sky", caustics and sharp two-light specular edges make it read as a real liquid surface.

| Gesture | Effect |
|---|---|
| Sweep a finger | leaves a wake; faster sweeps cut deeper |
| Pinch | a drop falls and sends out a ring |
| Push an open palm | a broad wave |
| Move your body | waves follow your silhouette; caustic light plays over you |
| Fast strokes, pinches | bubbles rise and refract the scene, then pop on the surface |
| Hand enters the frame | a small touch ring |
| `1` `2` `3` | clear water · syrup (amber, heavy) · jelly (cool, springy) |
| `Space` | calm the surface |

### Fireflies
350 fireflies fly as a flock (boids), and their flashes gradually synchronize through Kuramoto coupling, like real fireflies. Their glow is also rendered into a low-resolution light buffer that brightens the video, so they actually light up whatever they fly past. Fireflies near the lens blur into bokeh.

| Gesture | Effect |
|---|---|
| Open palm, keep still | they come and land on your fingertips one by one |
| Make a fist | they startle, flash together and scatter |
| Point | a small group follows your fingertip |
| Cup both hands | they gather into a glowing lantern |
| Stay still | a group circles you, passing behind your head and shoulders and lighting your outline; after a moment some land on your head and shoulders, and fly off when you move |
| Swipe a hand | a gust of wind blows them away along the swipe |
| Clap | a wave of synchronized flashes spreads out from your hands |

### Orbit
A ring of glass planets circles you in your own, untouched room. Every orb is a small ball lens that shows the real room behind it upside down and magnified; the near side of the ring passes in front of you and casts soft shadows on you, the far side passes behind you. Your hand is solid among them: fingers and palm bat and push the glass with the hand's own speed, and every touch rings with light. Open a palm and a handful gathers into a loose pile in front of it; close the hand or flick it and they are thrown, then drift back to the ring. A clap sends a refraction ripple through the room. On top runs Stardust Guard, a 45-second game that starts when you hold up an open palm (or click) and pauses when you step out of view. Guard the dashed core on your chest: smoky obsidian orbs flash at the edge of the frame, then home in on it. Swat them with any part of your hand (your hands and arms never cost a shield) and knock them out of the frame for +15; one that reaches the core costs one of three shields. Catch gold orbs with an open palm for 10 x combo (up to x5); every four gold charge a supernova (start with one, hold up to two), which a clap or click spends to clear nearby obsidian for +25 each. Three waves, each faster and busier.

| Gesture | Effect |
|---|---|
| Move your hand through the ring | fingers and palm bat the glass orbs away, with a flash on contact |
| Open palm | gathers a handful into a pile in front of the palm; catches gold orbs |
| Close the hand, or flick it | throws the handful |
| Any part of the hand on obsidian | swats it away from your chest; out of the frame = +15 |
| Bring both hands together | spends a supernova charge: a ripple through the room that scatters orbs and clears nearby obsidian |
| Mouse mode: drag / right-drag / hold `F` / click | bat / gather / throw / supernova; click to start or restart a round |

### Garden
Your fingertip draws a vine that grows along the path, sprouting leaves, curling tendrils and flowers: five-petal cups, spiralling roses and daisies. Leaves come in ovate, heart and lance shapes, folded along the midrib, with veins and backlit translucency. Petals are curved meshes with veins, translucency and a velvety sheen. Everything picks up the ambient color of your scene and casts soft shadows onto the video. Nothing is keyframed: each vine has a spring skeleton that sways in a moving wind field and bends away when your hand brushes through, leaves and flower heads swing on their own springs, leaves unfurl as the tip grows past, flowers start as buds, and wilting leaves drift down.

| Gesture | Effect |
|---|---|
| Point a finger | a vine grows along your path; lift the finger and the tip curls up |
| Open your other hand | the flowers bloom |
| Close it into a fist | they fold back into buds |
| Brush a hand through the plants | they bend aside and spring back |
| Hold both palms open for a second | vines climb up along your outline and bloom around you |
| Hold a V sign (or press `C`) | the garden wilts and the petals fall |

### Ink
A real-time fluid simulation. Your fingertips drag ink through water. It curls into eddies, slowly sinks in hanging plumes, and keeps drifting after you stop. The inks are real pigments: indigo, carmine, viridian and gamboge. They absorb light like pigments do, so they mix the way paint does (indigo and gamboge make a deep green), thin wisps stay vivid and dense cores go dark. Each hand has its own pair of inks and switches with every stroke.

| Gesture | Effect |
|---|---|
| Sweep a finger | drag ink through the water (each new stroke switches to that hand's other ink) |
| Push an open palm | stir everything into big swirls |
| Pinch | drop a blob of ink; it sinks and rolls up into a mushroom plume |
| Move your body | the water moves around you |
| No hands for a few seconds | a slow current keeps the ink curling |
| `1` `2` `3` | ink in water · smoke (rises, lit from one side) · light (glowing) |
| `Space` | clear |

### Sand
Sweep a hand across yourself and that part of you crumbles into sand and blows away, leaving the room behind you visible. Fresh breaks glow for a moment. The sand carries your real colours, in three kinds: fine dust that floats far, grains that streak, and flakes that tumble and glint. Make a fist and it spirals back; each piece of you locks back in, with a brief flash, when its sand arrives.

| Gesture | Effect |
|---|---|
| Step aside for a second | it learns what the room behind you looks like |
| Sweep an open palm across yourself | you crumble into sand along the sweep |
| Make a fist (or press `Space`) | the sand flies back and you re-form |
| Stand still | a few grains slip from your head and shoulders |
| Wait | after about 10 s you come back by yourself |

### Shadows
A campfire below the frame lights the room, and your hands and body throw shadows onto the wall behind you. The light flickers and sways, so the shadows tremble, and closer hands cast softer shadows. Make one of the classic hand-shadow animals and hold it: the shadow opens its eyes. Let go and it jumps off your hand and runs away across the wall, behind you, and flees from your hands.

| Gesture | Effect |
|---|---|
| V sign (index and middle finger up) | a rabbit: the two fingers are its ears |
| Hand sideways, fingers together, thumb up | a dog: lower your little finger to open its mouth |
| Two open hands, wrists together | a bird: your fingers are the wings |
| Hold the pose for a moment | the shadow opens its eyes |
| Let go | it jumps off and hops, trots or flies away |
| Chase it with a hand | it runs from you |
| `1` `2` `3` | call a rabbit, a dog or a bird · `Space` clears them |

### Global keys
`R` records a clip of up to 30 s (3-2-1 countdown first, `R` again stops early; choose Full / Square / Vertical next to the button) · `D` shows the hand landmarks · `Esc` goes back to the home page. Switch cameras from the drop-down in the top-right corner.

### Links
Each demo has its own link, including its mode, e.g. [`#/ink?mode=3`](https://0xrichardlu.github.io/gesture-lab/#/ink?mode=3) opens Ink in light mode. Add `?synthetic=1` to run without a camera (mouse or touch as the hand).

### No camera
| Mouse | Touch | Hand gesture |
|---|---|---|
| drag | one finger | pointing finger |
| click | tap | pinch |
| right-drag | two fingers | open palm |
| hold `F` | three fingers | fist |

## Make your own effect

Every effect is one TypeScript file. Start from a working template, build without a webcam (your mouse is the hand), and your effect gets a card on the home page with your name on it.

```bash
npm install
npm run new-effect -- aurora "Aurora" your-github-name
npm run dev    # then open http://localhost:5173/?synthetic=1#/aurora
```

- **Guide:** [docs/CREATING_EFFECTS.md](docs/CREATING_EFFECTS.md) covers the hand, body and stage API, and what makes an effect feel alive.
- **Ideas waiting for someone:** [`good first effect`](https://github.com/0xrichardlu/gesture-lab/labels/good%20first%20effect) issues.
- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md). CI builds every pull request and plays each effect headless in the no-camera mode.

### Effects and authors

| Effect | Author |
|---|---|
| Water, Fireflies, Garden, Ink, Sand, Shadows | [@0xrichardlu](https://github.com/0xrichardlu) |
| *yours here* | |

## Run locally

```bash
npm install        # also copies the MediaPipe wasm runtime into public/wasm
npm run dev        # http://localhost:5173
npm run build      # static build in dist/
npm run smoke      # headless run of every effect in no-camera mode (uses your installed Chrome; SMOKE_CHANNEL=chromium for Playwright's)
```

Keep the browser window in the foreground: background tabs are throttled to a few frames per second. `http://localhost:5173/?synthetic=1` runs every demo without a camera.

## How it works

- **Tracking off the main thread.** MediaPipe's HandLandmarker runs in a module Web Worker (`src/core/trackWorker.ts`). Each frame the main thread sends a 640-px-wide `ImageBitmap` (one frame in flight at a time) and keeps rendering at display rate while detection takes about 30 ms.
- **Low-latency smoothing.** Landmarks go through a One-Euro filter. Between detections they are extrapolated from their velocity (at most 40 ms), so the visuals stay attached to your hand (`src/core/gestures.ts`).
- **Gestures.** Open / fist / point / V / pinch are classified from finger extension and the thumb-to-index distance, with hysteresis on the pinch.
- **Water** (`src/demos/water.ts`). Ping-pong half-float render targets hold the current and previous heights, updated as `next = (sum of 4 neighbours / 2 − previous) × damping`. Fingertips inject line segments, so fast strokes leave continuous wakes. The final pass shades the refracted video; only the specular highlights exceed 1.0 and reach the bloom pass.
- **Fireflies** (`src/demos/fireflies.ts`). Boids plus Kuramoto phase coupling. A second render of the same points (bigger and softer, at ¼ resolution) becomes the light buffer, and the background shader computes `video × (ambient + light)`.
- **Orbit** (`src/demos/orbit.ts`, `orbit-glass.ts`). Each tracked hand is a collider (its 20 bones are capsules, the palm a disc) that moves with per-landmark velocity, so orbs bounce off it with the hand's speed. Grip uses the continuous openness with hysteresis and a 0.3 s grace for lost tracking, so a misread finger never drops the pile. Held orbs are springs with palm-velocity feed-forward (no lag) and collide with each other; a release keeps their velocity, and the ring spring fades back in over 0.8 s, so throws read as throws. Orbs a hand is playing with always draw in front of the person cutout. Orbs are point sprites sorted far to near and split around the person cutout; each samples the camera picture as a ball lens (inverted, magnified, dispersion, Fresnel, speculars, caustic). Near orbs cast a multiplied shadow on the silhouette; the clap ripple is a UV warp added to the background through `Stage.setBgHooks`.
- **Body awareness** (`src/core/body.ts`). The worker also runs MediaPipe's selfie segmenter on a 256×144 copy of every other frame and sends back a 320×180 mask. On the GPU it becomes a temporally smoothed mask plus a "motion" field (where the silhouette just changed). A CPU copy is used for geometry: the centroid, the body width at each height and an outline tracer. A *person cutout* redraws you from the video with the same shader as the background, so anything rendered before it appears behind you.
- **Ink** (`src/demos/ink.ts`). Stable fluids on the GPU:
  - The velocity grid is 256 wide; the dye grid is 640 wide.
  - Each frame runs these passes: curl, vorticity confinement (puts back the small eddies numerical diffusion removes) plus buoyancy, divergence, 20 Jacobi pressure iterations, gradient subtraction, then advection.
  - Velocity is advected semi-Lagrangian. The dye uses MacCormack advection (a forward and a backward step plus a clamped correction), so thin filaments stay sharp.
  - The dye stores per-channel *absorbance*, not colour. Rendering is Beer–Lambert, `video × exp(−absorbance)`, so overlapping inks mix subtractively. The density gradient refracts the picture slightly and darkens filament edges.
  - Ink is slightly heavier than water. That buoyancy makes falling plumes with fingered, mushroom-shaped tips appear by themselves.
  - Fingertips splat velocity and dye along line segments.
  - A pinch is two slightly unequal downward jets. An outward push would do nothing, because the pressure projection removes any divergence. The jets roll up into a vortex pair, the mushroom shape of a real ink drop.
- **Sand** (`src/demos/sand.ts`):
  - A *clean plate* of the room is learned from every frame wherever the segmentation says you aren't, stored premultiplied with a "known" alpha.
  - Spots never seen are filled from the mip chain (push-pull): the shader takes the finest mip level that is mostly known.
  - A 160×90 erosion grid decides which parts of you are gone; there the plate is shown instead of you.
  - The grid is upsampled with a cubic B-spline and thresholded against 4 octaves of noise. A band of per-grain random dissolve sits ahead of the break, so the edge disintegrates instead of being cut.
  - Breaking cells emit dust, streaking grains and tumbling flakes, drawn as instanced quads and coloured from a 320×180 copy of the video at their exact spot. The air is curl noise (divergence-free), so the sand swirls without bunching up.
  - On a fist, grains spiral home (a stiffening spring plus a decaying swirl). Each cell heals when its grains arrive.
- **Shadows** (`src/demos/shadows.ts`, `critters.ts`). A point P casts onto the wall at L + (P − L) × K, with the light L below the frame. Hands are drawn crisply from their landmarks into a 2D shadow canvas (R = shadow, G = eyes, B = embers); the body's shadow is the segmentation mask sampled through the inverse projection. The shadow blocks only the warm fire light, so shadowed wall keeps a cool ambient tint, and it never falls on you. Poses are recognised from finger extension and hand orientation; free creatures are procedural silhouettes with gait cycles.
- **Clips.** The recorder composites the WebGL and HUD canvases, crops to the chosen framing around the person, burns in a small watermark with the link, and records H.264 MP4 where the browser supports it (WebM otherwise).
- **Adaptive quality.** If a demo can't hold about 40 fps, the render resolution steps down.
- **Finish.** A final pass rolls off highlights softly, then adds a slight vignette and fine film grain.
- **Garden** (`src/demos/garden.ts`, `flower.ts`, `foliage.ts`):
  - Vines are dynamic ribbons, shaded in the fragment shader as if they were cylinders.
  - Leaves and petals are subdivided planes bent into shape on the CPU, then lit by custom shaders: wrapped diffuse, translucency, sheen and procedural veins.
  - The ambient color is sampled from the video every 0.4 s.

```
src/
  main.ts            app shell: camera, worker, router, render loop
  core/              camera, hand + body worker, gesture tracker, body field, Three.js stage, recorder,
                     synthetic camera + pointer hands (no-camera mode)
  effects.ts         the effect registry: routes, home cards, smoke test
  demos/             water, fireflies, garden (+ flower, foliage), ink, sand, shadows (+ critters), home, _template (Lens)
scripts/             new-effect scaffolder, smoke test, wasm copy
```

## Privacy

Everything runs locally. The camera feed is processed in your browser and is never uploaded anywhere.

## Credits

- [MediaPipe Tasks Vision](https://developers.google.com/mediapipe): hand landmark model `hand_landmarker.task` and person segmentation model `selfie_segmenter.tflite`, Apache License 2.0.
- [Three.js](https://threejs.org/): MIT License.

## License

[MIT](LICENSE)
