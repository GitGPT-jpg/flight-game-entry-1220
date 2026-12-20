# Aurora Rescue — Polar Night Airlift

[![make.fun bounty](https://make.fun/badge/best-flight-game-20261220-1200.svg)](https://make.fun/bounty/best-flight-game-20261220-1200)
[![rank](https://make.fun/badge/best-flight-game-20261220-1200/GitGPT-jpg/flight-game-entry-1220/rank.svg)](https://make.fun/bounty/best-flight-game-20261220-1200)
[![reward](https://make.fun/badge/best-flight-game-20261220-1200/GitGPT-jpg/flight-game-entry-1220/reward.svg)](https://make.fun/bounty/best-flight-game-20261220-1200)

![Aurora Rescue in flight over the frozen fjord](screenshots/1-flight.jpg)

A chase-view flight game set in the polar night. You fly a rescue ski-plane
over a frozen fjord under the aurora. Stranded research teams light orange
beacons on the ice: find each flare, line up into the crosswind, and airdrop
a supply crate into the marked ring — then land on the frozen-lake ice
runway (heading 360) to refuel and repair before the next, harder sortie.

Pure Canvas 2D with a self-written projected terrain mesh. No libraries, no
images, no fonts, no network requests: the aurora, mountains, instruments and
every sound (engine, wind, warnings, delivery chimes) are generated in code
with WebAudio synthesis.

## How to play

Three sorties of rising difficulty: 2, then 3, then 4 beacons, with stronger
crosswinds, gustier air, thicker blowing snow and tighter fuel. Each drop is
scored by accuracy (bullseye / ring / edge). Landing safely banks fuel and
hull bonuses. You can also put down on the runway mid-sortie to refuel, or
make a rough ski landing on flat ice — at a hull cost. Fly too slowly with
the nose up and the wing stalls; scrape terrain and the hull suffers; hit a
ridge and the polar night wins.

| Control | Action |
| --- | --- |
| ← → or A / D | Bank and turn (mouse position also steers) |
| ↑ / ↓ | Push / pull the nose |
| W / S, Shift / Ctrl, mouse wheel | Throttle up / down |
| SPACE or mouse click | Drop the supply crate |
| P | Pause |
| M | Mute |
| R | Restart the sortie |
| ENTER | Start / next sortie / play again |

The HUD shows a compass tape with an objective bug, altitude (ft MSL and
metres AGL), airspeed in knots, throttle, wind, fuel, hull, score, an
objective distance readout, an off-centre target arrow, and a radar scope
with the runway and beacons. Best score persists in `localStorage`.

## Run it

Serve `game/` with any static HTTP server and open `index.html` in a desktop
browser, e.g. `npx serve game`. It plays fully offline.

## Screenshots

`screenshots/` holds four real renders of the game's own code, captured from
the deterministic scenes in `shots.json` (`?shot=flight|title|drop|end&seed=7`,
which pose the actual game state and freeze the physics):

1. `1-flight.jpg` — cover: in flight over the fjord, runway and beacon ahead
2. `2-title.jpg` — title and controls
3. `3-drop.jpg` — a crate under parachute drifting toward the ring
4. `4-end.jpg` — all-teams-supplied debrief

## Entry layout

- `main.ts` — Node hand-in program (standard library only): copies `game/`
  and `screenshots/` to `MAKEFUN_OUTPUT_DIR` (or `/output`) and writes
  `dossier.json` via the vendored make.fun library.
- `vendor/makefun-game.ts` — the kit's dossier library, unchanged.
- `game/index.html`, `game/style.css`, `game/main.js` — the complete game.
- `screenshots/` — 4 JPEG screenshots, first by name is the cover.
- `shots.json` — the deterministic screenshot scenes.
- `.makefun/owner.json` — payout wallet binding.
- `LICENSE` — MIT.

Local check: `mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts`

## License

MIT — see [LICENSE](LICENSE).
