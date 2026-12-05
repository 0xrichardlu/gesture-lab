# Gesture Lab · Living Light

Hand-gesture interactive visuals that run entirely in the browser. Point your webcam at yourself and play with water, fireflies and a living garden using only your hands.

**Live demo:** https://0xrichardlu.github.io/gesture-lab/ (needs a webcam; best in desktop Chrome or Edge)

| Water | Fireflies | Garden |
|---|---|---|
| ![Water](docs/water.jpg) | ![Fireflies](docs/fireflies.jpg) | ![Garden](docs/garden.jpg) |

The idea behind every demo: **the effect should change the real camera image, not sit on top of it.** The water refracts your picture, the fireflies light up your hand and your room, and the plants are lit by the colors of your scene and cast shadows onto it.

## Demos

### Water
A 2D wave equation is solved on the GPU, and the normals of the height field refract the live video. Chromatic dispersion, Fresnel reflection of a blurred "sky", caustics and sharp two-light specular edges make it read as a real liquid surface.

| Gesture | Effect |
|---|---|
| Sweep a finger | leaves a wake; faster sweeps cut deeper |
| Pinch | a drop falls and sends out a ring |
| Push an open palm | a broad wave |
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

### Garden
Your fingertip draws a vine that grows along the path, sprouting leaves, curling tendrils and flowers: five-petal cups, spiralling roses and daisies. Leaves come in ovate, heart and lance shapes, folded along the midrib, with veins and backlit translucency. Petals are curved meshes with veins, translucency and a velvety sheen. Everything picks up the ambient color of your scene and casts soft shadows onto the video.

| Gesture | Effect |
|---|---|
| Point a finger | a vine grows along your path; lift the finger and the tip curls up |
| Open your other hand | the flowers bloom |
| Close it into a fist | they fold back into buds |
| Hold a V sign (or press `C`) | the garden wilts and the petals fall |

### Global keys
`D` shows the hand landmarks · `R` records the canvas to a `.webm` file · `Esc` goes back to the home page. Switch cameras from the drop-down in the top-right corner.

## Run locally

```bash
npm install        # also copies the MediaPipe wasm runtime into public/wasm
npm run dev        # http://localhost:5173
npm run build      # static build in dist/
```

Keep the browser window in the foreground: background tabs are throttled to a few frames per second.

## How it works

- **Tracking off the main thread.** MediaPipe's HandLandmarker runs in a module Web Worker (`src/core/trackWorker.ts`). Each frame the main thread sends a 640-px-wide `ImageBitmap` (one frame in flight at a time) and keeps rendering at display rate while detection takes about 30 ms.
- **Low-latency smoothing.** Landmarks go through a One-Euro filter. Between detections they are extrapolated from their velocity (at most 40 ms), so the visuals stay attached to your hand (`src/core/gestures.ts`).
- **Gestures.** Open / fist / point / V / pinch are classified from finger extension and the thumb-to-index distance, with hysteresis on the pinch.
- **Water** (`src/demos/water.ts`). Ping-pong half-float render targets hold the current and previous heights, updated as `next = (sum of 4 neighbours / 2 − previous) × damping`. Fingertips inject line segments, so fast strokes leave continuous wakes. The final pass shades the refracted video; only the specular highlights exceed 1.0 and reach the bloom pass.
- **Fireflies** (`src/demos/fireflies.ts`). Boids plus Kuramoto phase coupling. A second render of the same points (bigger and softer, at ¼ resolution) becomes the light buffer, and the background shader computes `video × (ambient + light)`.
- **Garden** (`src/demos/garden.ts`, `flower.ts`, `foliage.ts`):
  - Vines are dynamic ribbons, shaded in the fragment shader as if they were cylinders.
  - Leaves and petals are subdivided planes bent into shape on the CPU, then lit by custom shaders: wrapped diffuse, translucency, sheen and procedural veins.
  - The ambient color is sampled from the video every 0.4 s.

```
src/
  main.ts            app shell: camera, worker, router, render loop
  core/              camera, hand worker, gesture tracker, Three.js stage, recorder
  demos/             water, fireflies, garden (+ flower, foliage), home
```

## Privacy

Everything runs locally. The camera feed is processed in your browser and is never uploaded anywhere.

## Credits

- [MediaPipe Tasks Vision](https://developers.google.com/mediapipe): hand landmark model `hand_landmarker.task`, Apache License 2.0.
- [Three.js](https://threejs.org/): MIT License.

## License

[MIT](LICENSE)
