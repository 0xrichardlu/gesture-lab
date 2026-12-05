import type { Stage } from '../core/stage';
import type { Frame } from '../core/gestures';

export interface DemoCtx {
  stage: Stage;
  hud: CanvasRenderingContext2D;
  video: HTMLVideoElement;
  setHint(text: string): void;
}

export interface Demo {
  title: string;
  /** Short gesture guide shown as an overlay when the demo opens. */
  guide?: [gesture: string, effect: string][];
  /** Number of looks switched with the number keys 1..n (the app passes the key to onKey and keeps it in the URL). */
  modes?: number;
  /** Set when the demo uses the person's silhouette (enables segmentation in the worker). */
  needsBody?: boolean;
  /** Optional state for debugging from the console (__lab.demo.debug). */
  readonly debug?: unknown;
  init(ctx: DemoCtx): void | Promise<void>;
  update(f: Frame): void;
  dispose?(): void;
  onKey?(e: KeyboardEvent): void;
}
