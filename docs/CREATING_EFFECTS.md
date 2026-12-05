# Creating an effect

An effect is one TypeScript file that turns hands, a body silhouette and the live picture into something alive. You don't need a webcam to build one: the no-camera mode gives you a painted stand-in, and your mouse acts as a hand.

## 1. Start from the template

```bash
npm install
npm run new-effect -- aurora "Aurora" your-github-name
npm run dev
```

Open **http://localhost:5173/?synthetic=1#/aurora** (no camera) or **http://localhost:5173/#/aurora** (webcam).

`new-effect` copies [`src/demos/_template.ts`](../src/demos/_template.ts) to `src/demos/aurora.ts` and adds it to [`src/effects.ts`](../src/effects.ts). That entry gives the effect its route, a card on the home page and a run in the CI smoke test. Write the card's `blurb` there.

The template, *Lens*, is about 140 lines with comments. Fingertips leave a fading trail in a small render target, and a fullscreen shader uses the trail as a glass lens that bends the video. Where the trail crosses the person, it lights them up.

| | Mouse | Touch | Hand |
|---|---|---|---|
| | drag | one finger | pointing finger |
| | click | tap | pinch |
| | right-drag | two fingers | open palm |
| | hold `F` | three fingers | fist |

## 2. The contract

```ts
// src/demos/types.ts
interface Demo {
  title: string;
  guide?: [gesture: string, effect: string][]; // shown for 5 s when the effect opens
  modes?: number;          // number keys 1..n switch looks; the app keeps the mode in the URL
  needsBody?: boolean;     // turn on person segmentation
  init(ctx: DemoCtx): void | Promise<void>;
  update(frame: Frame): void;   // once per rendered frame, before the stage renders
  dispose?(): void;             // free render targets, geometries, materials
  onKey?(e: KeyboardEvent): void;
}
interface DemoCtx { stage: Stage; hud: CanvasRenderingContext2D; video: HTMLVideoElement; setHint(text: string): void }
```

### Frame and hands (`src/core/gestures.ts`)

`frame.t` and `frame.dt` are in seconds. `frame.hands` is an array of `Hand` objects:

| Field | Meaning |
|---|---|
| `id` | stable while the hand stays in view (`'Left'`, `'Right'`, `'P'` for the pointer) |
| `lm[21]` | landmarks in **screen coords**: `x`, `y` in 0..1, mirrored like the picture, y down. `4` thumb tip, `8` index tip, `12` middle tip, `0` wrist ([full map](https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker#models)) |
| `palm`, `pinchPt` | palm centre, midpoint of thumb and index tips |
| `gesture` | `'open' \| 'fist' \| 'point' \| 'victory' \| 'pinch' \| 'none'` |
| `pinching` | with hysteresis; detect the rising edge yourself for "on pinch" |
| `openness` | 0 = fist … 1 = fully open |
| `fingers` | index, middle, ring and pinky extended? |
| `scale` | wrist-to-knuckle length in frame heights (how close the hand is) |

Velocities aren't given. Keep the previous position per `id`, as the template does. For hold gestures use `Hold` from the same file.

### Stage (`src/core/stage.ts`)

- **`stage.newScene(dim?)`**: a fresh Three.js scene with the mirrored, graded video as background. `dim` is its brightness.
- **`stage.use(scene, camera)`**: render your own scene instead, e.g. a fullscreen shader. It still goes through bloom and the finish pass.
- **`stage.videoTex`**: the live video. In a shader, sample it at `vec2(1.0 - uv.x, uv.y)`, because the picture is mirrored on screen.
- **`stage.renderer`** and **`stage.bloom`**: the renderer, plus `strength`, `radius` and `threshold`. Only values above about 1.0 bloom, so keep most of your image below that.
- **`stage.toWorld(x, y)`**: screen coords to world coords on the z = 0 plane of the default camera. `worldW` and `worldH` give the visible size.
- **`stage.makeCutout(renderOrder)`**: redraws the person on top, so anything rendered earlier appears *behind* them.
- **`stage.onResize(fn)`**, **`stage.aspect`**, **`stage.width`**, **`stage.height`**.
- **`ctx.hud`**: a 2D canvas over everything, cleared every frame. It works for quick sketches, but effects should change the image (see below).

### Body (`src/core/body.ts`, when `needsBody: true`)

- **`stage.body.uniform`**: a texture uniform. R is the smoothed person mask and G is motion (where the silhouette just changed). It uses **video orientation**, so sample it at the same uv as the video.
- **`stage.body.present`**, **`centroid`** and **`bbox`** (screen coords).
- **`stage.body.sample(x, y)`**: the mask at screen coords, on the CPU.
- **`topAt(x)`**: the top of the silhouette in a column.
- **`edgesAt(y)`**: the outline points at a height.
- **`trace(start, dir)`**: walks along the outline.

## 3. What makes an effect feel right

1. **Change the real picture.** Refract it, light it, erode it or reveal what's behind it. Graphics drawn *on top* of a video look like stickers. Every effect in the lab bends, lights or replaces actual pixels.
2. **Answer every gesture within a frame.** Draw from fingertip segments (previous → current), not points, so fast strokes stay continuous. Make things respond to speed.
3. **Use physics, not keyframes.** Springs, fluids, flocking and noise fields keep moving after the hand stops, and that's what reads as *alive*.
4. **Know the person.** Pass behind them with `makeCutout`, react to `body` motion, light their outline.
5. **Keep it cheap.** Aim for under 4 ms per frame on a laptop iGPU. Simulate at reduced resolution (the template's trail is 320 px wide), use half-float render targets, and avoid reading pixels back from the GPU every frame.
6. **Clean up** in `dispose()`. Effects are switched often.

## 4. Before you open a pull request

- `npm run build` (type check plus build) and `npm run smoke` (headless run of every effect in no-camera mode) pass.
- Add a screenshot or a short clip from the **no-camera mode** to the PR. Press **Rec** in the app to record one. Please don't post camera footage of other people.
- If your effect has its own card preview, add a painter in `src/demos/home.ts`. Otherwise it gets a soft default.
