// Aurora Rescue — Polar Night Airlift: entry hand-in program (Node standard library only).
// The playable game is the static site under game/ (Canvas 2D, no network, no libraries).
// This program copies game/ and screenshots/ beside this file into the output directory
// (MAKEFUN_OUTPUT_DIR locally, /output in the grader) and writes dossier.json there with
// the vendored make.fun library, so the judge receives exactly the files in this repo.
//
// Local run:  mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
// Then serve game/ with any static server and open index.html in a desktop browser.

import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Caps mirror the scorer's reference gate: at most 4 screenshots of 256 KiB each,
// a bounded game/ tree, and a dossier text budget.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

// Preflight: fail loudly here, where the maker can read it, instead of
// handing the grader an entry it must refuse — index.html must exist and
// the screenshot set must be 3–4 images inside the per-file cap.
const indexHtml = join(here, 'game', 'index.html');
if (!existsSync(indexHtml)) {
  console.error('main.ts: game/index.html is missing — nothing to hand in.');
  process.exit(1);
}
const shotDir = join(here, 'screenshots');
const shots = existsSync(shotDir)
  ? readdirSync(shotDir).filter((name) => !name.startsWith('.')).sort()
  : [];
if (shots.length < 3 || shots.length > caps.screenshots.max) {
  console.error(`main.ts: screenshots/ holds ${shots.length} files; the entry needs 3–${caps.screenshots.max}.`);
  process.exit(1);
}
for (const name of shots) {
  const bytes = statSync(join(shotDir, name)).size;
  if (bytes > caps.screenshots.max_bytes) {
    console.error(`main.ts: screenshots/${name} is ${bytes} bytes, over the ${caps.screenshots.max_bytes}-byte cap.`);
    process.exit(1);
  }
}

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  // One-line hand-in summary for the local run log: cover shot first by
  // name, screenshot sizes, and the dossier size the judge will read.
  const shotSummary = shots
    .map((name) => `${name} (${Math.round(statSync(join(shotDir, name)).size / 1024)} KiB)`)
    .join(', ');
  const dossierBytes = statSync(join(out, 'dossier.json')).size;
  console.log(`Aurora Rescue: cover ${shots[0]}; screenshots: ${shotSummary}`);
  console.log(`Aurora Rescue dossier (${dossierBytes} bytes) written to`, join(out, 'dossier.json'));
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  console.error(`main.ts: no dossier.json written: ${err.message}`);
  process.exitCode = 1;
}
