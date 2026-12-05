// Scaffold a new effect from the starter template:
//   npm run new-effect -- aurora "Aurora" yourGitHubName
// Creates src/demos/<id>.ts and registers it in src/effects.ts (route, home card, CI smoke test).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [id, titleArg, author] = process.argv.slice(2);

if (!id || !/^[a-z][a-z0-9-]*$/.test(id)) {
  console.error('Usage: npm run new-effect -- <id> ["Title"] [github-username]\n  <id>: lowercase letters, digits and dashes, e.g. aurora or rain-on-glass');
  process.exit(1);
}
const fn = id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
const title = titleArg || id.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const file = path.join(root, 'src/demos', `${id}.ts`);
const registry = path.join(root, 'src/effects.ts');

if (fs.existsSync(file)) { console.error(`src/demos/${id}.ts already exists`); process.exit(1); }
let reg = fs.readFileSync(registry, 'utf8');
if (reg.includes(`id: '${id}'`)) { console.error(`An effect with id "${id}" is already registered`); process.exit(1); }

const tpl = fs.readFileSync(path.join(root, 'src/demos/_template.ts'), 'utf8')
  .replace(/^\/\*\*[\s\S]*?\*\/\n/, `/**\n * ${title}${author ? ` by @${author}` : ''}.\n * Started from the Lens template (src/demos/_template.ts); see docs/CREATING_EFFECTS.md.\n */\n`)
  .replace('export function template(): Demo', `export function ${fn}(): Demo`)
  .replace("title: 'Lens',", `title: '${title.replace(/'/g, "\\'")}',`);
fs.writeFileSync(file, tpl);

const q = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const entry = `  {
    id: ${q(id)}, title: ${q(title)},${author ? ` author: ${q(author)},` : ''}
    blurb: 'TODO: what to do with your hands, and what happens.',
    load: () => import('./demos/${id}').then((m) => m.${fn}),
  },
`;
const marker = '  // new-effect: entries are added above this line';
if (!reg.includes(marker)) { console.error('Could not find the marker line in src/effects.ts'); process.exit(1); }
reg = reg.replace(marker, entry + marker);
fs.writeFileSync(registry, reg);

console.log(`Created src/demos/${id}.ts and registered it in src/effects.ts.

Next:
  npm run dev
  open http://localhost:5173/#/${id}              (webcam)
  open http://localhost:5173/?synthetic=1#/${id}  (no camera: mouse = hand)

Then write the blurb in src/effects.ts and read docs/CREATING_EFFECTS.md.`);
