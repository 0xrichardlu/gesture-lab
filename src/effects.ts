import type { Demo } from './demos/types';

/**
 * Every effect in the lab. Adding an entry here gives it a route (#/<id>), a card on the
 * home page and a run in the CI smoke test. `npm run new-effect <name>` adds one for you.
 */
export interface EffectEntry {
  /** URL id: lowercase letters, digits and dashes */
  id: string;
  title: string;
  /** One or two sentences for the home card: what to do with your hands and what happens. */
  blurb: string;
  load: () => Promise<() => Demo>;
  /** GitHub username of the author, credited on the card and in the README. */
  author?: string;
  /** Not listed on the home page (still reachable at #/<id>). */
  hidden?: boolean;
  /** Highlighted card */
  feature?: boolean;
}

export const EFFECTS: EffectEntry[] = [
  {
    id: 'water', title: 'Water', feature: true,
    blurb: 'Step inside the water. Fingers leave ripples on the surface; pinch to let a drop fall.',
    load: () => import('./demos/water').then((m) => m.water),
  },
  {
    id: 'fireflies', title: 'Fireflies',
    blurb: 'Open your palm and wait for them to land. Make a fist and they scatter. Cup both hands to hold a lantern.',
    load: () => import('./demos/fireflies').then((m) => m.fireflies),
  },
  {
    id: 'garden', title: 'Garden',
    blurb: 'Point a finger and a vine follows it. Open your hand and the flowers bloom; close it and they fold.',
    load: () => import('./demos/garden').then((m) => m.garden),
  },
  {
    id: 'ink', title: 'Ink',
    blurb: 'Draw ink through water with a fingertip. Push a palm to stir it into swirls; pinch to drop a blob.',
    load: () => import('./demos/ink').then((m) => m.ink),
  },
  {
    id: 'sand', title: 'Sand',
    blurb: 'Sweep a palm across yourself and you crumble into sand. Make a fist and it flies back together.',
    load: () => import('./demos/sand').then((m) => m.sand),
  },
  {
    id: 'shadows', title: 'Shadows',
    blurb: 'Firelight throws your shadow on the wall. Make a rabbit, a dog or a bird with your hands; hold it and it wakes up.',
    load: () => import('./demos/shadows').then((m) => m.shadows),
  },
  {
    id: 'orbit', title: 'Orbit',
    blurb: 'Protect your silhouette in a 45-second cosmic run. Open palms catch cyan shards, fists repel void hazards, and a clap clears danger in a supernova.',
    load: () => import('./demos/orbit').then((m) => m.orbit),
  },
  {
    id: 'template', title: 'Lens', hidden: true,
    blurb: 'The starter effect: fingertips leave a glassy trail that bends the picture.',
    load: () => import('./demos/_template').then((m) => m.template),
  },
  // new-effect: entries are added above this line
];

export const effectById = (id: string) => EFFECTS.find((e) => e.id === id);
