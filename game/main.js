'use strict';
/* ============================================================================
   Aurora Rescue — Polar Night Airlift
   An original Canvas 2D flight game. No libraries, no images, no network:
   every mountain, aurora ribbon, instrument and sound is generated in code.

   You fly a ski-plane through the polar night over a frozen fjord. Stranded
   research teams light orange rescue beacons on the ice. Find each beacon,
   line up into the crosswind, and airdrop a supply crate into the marked
   ring — then land on the frozen-lake runway (heading 360) to refuel and
   repair before the next, harder sortie. Watch your airspeed: pull too
   hard at low speed and the wing stalls; watch the fuel gauge too.
   ============================================================================ */

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const W = canvas.width;   // 1280
const H = canvas.height;  // 800
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/* ---------------- deterministic random (seeded, for screenshots) -------- */
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') || '';
let seed = (parseInt(params.get('seed') || '7', 10) >>> 0) || 7;
function rnd() { // mulberry32
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const wrapAngle = (a) => { while (a > Math.PI) a -= TAU; while (a < -Math.PI) a += TAU; return a; };
const dist2d = (ax, az, bx, bz) => Math.hypot(bx - ax, bz - az);

/* ---------------- world geography ---------------------------------------
   Map coordinates are metres: x east, z north. A frozen fjord runs roughly
   north–south near x = 0; snowfields and pine forest flank it, and high
   rock ridges close in on both sides. The ice runway sits on the lake at
   the origin, aligned north (heading 360 / 180). Terrain height is a pure
   function, so rendering, collision and the radar all agree. */
const RUNWAY = { x: 0, z: 0, length: 1500, width: 90, heading: 0 }; // heading rad, 0 = north
function terrainHeight(x, z) {
  const fjord = Math.exp(-(x * x) / (2 * 620 * 620));            // 1 in the fjord channel
  const ridge = Math.pow(clamp((Math.abs(x) - 900) / 2600, 0, 1), 1.6) * 780;
  const hills = 60 * Math.sin(x * 0.0011 + z * 0.0007) + 42 * Math.sin(z * 0.0017 - x * 0.0005)
              + 26 * Math.sin((x + z) * 0.0031);
  let h = ridge + (hills + 95) * (1 - fjord);
  // Flatten the frozen lake around the runway so landings are fair.
  const lake = Math.exp(-((x * x) / (2 * 520 * 520) + (z * z) / (2 * 1500 * 1500)));
  h = lerp(h, 0, clamp(lake * 1.25, 0, 1));
  return Math.max(0, h);
}
function terrainKind(x, z, h) {
  if (h < 4) return 'ice';
  if (h < 55) return 'snow';
  if (h < 190) return 'forest';
  if (h < 430) return 'rock';
  return 'peak';
}

/* Stars and aurora control points are generated once from the seed. */
const stars = [];
for (let i = 0; i < 340; i++) stars.push({ a: rnd() * TAU, y: Math.pow(rnd(), 1.6), s: 0.6 + rnd() * 1.7, tw: rnd() * TAU });
const snowPuffs = [];
for (let i = 0; i < 130; i++) snowPuffs.push({ x: rnd(), y: rnd(), s: 0.7 + rnd() * 2.1, v: 0.25 + rnd() * 0.8 });

/* ---------------- sorties (levels) -------------------------------------- */
const SORTIES = [
  { name: 'Sortie 1 · First Light', drops: 2, wind: 4, gust: 2, fog: 0.12, fuel: 100,
    brief: 'Two beacons on the fjord ice. Gentle crosswind, clear polar night.' },
  { name: 'Sortie 2 · Crosswind', drops: 3, wind: 9, gust: 5, fog: 0.3, fuel: 92,
    brief: 'Three teams waiting. The wind is up — crab into it on the drop run.' },
  { name: 'Sortie 3 · Whiteout Edge', drops: 4, wind: 14, gust: 9, fog: 0.55, fuel: 85,
    brief: 'Four beacons, blowing snow, thin fuel. Fly the instruments home.' },
];

/* ---------------- game state -------------------------------------------- */
const G = {
  mode: 'title',           // title | flying | paused | landed | crashed | debrief
  time: 0,
  sortie: 0,
  score: 0,
  best: Number(localStorage.getItem('aurora-rescue-best') || 0),
  cratesDropped: 0, cratesHit: 0,
  message: '', messageT: 0,
  shake: 0,
  muted: false,
  shotFreeze: false,
};
const P = { // the plane
  x: 0, z: -2600, alt: 420, heading: 0, speed: 118, // knots
  pitch: 0, roll: 0, throttle: 0.62, vspeed: 0, // m/s
  fuel: 100, hull: 100, stall: false, onGround: false, prop: 0,
};
let targets = [];   // {x,z,done,flare}
let crate = null;   // falling supply crate {x,z,alt,vx,vz,vy,spin}
let particles = [];
let windNow = { dir: 0, speed: 0 }; // dir = where wind blows toward, rad

function beaconPositions(sortieIndex) {
  // Hand-placed, reachable spots on or near the fjord ice, spread by sortie.
  const spots = [
    [{ x: 260, z: 1500 }, { x: -420, z: 3400 }],
    [{ x: -520, z: 1300 }, { x: 640, z: 2900 }, { x: -180, z: 4700 }],
    [{ x: 780, z: 1100 }, { x: -860, z: 2500 }, { x: 420, z: 4100 }, { x: -300, z: 5900 }],
  ];
  return spots[sortieIndex].map((s) => ({ x: s.x, z: s.z, done: false, flare: rnd() * TAU }));
}
function activeTarget() { return targets.find((t) => !t.done) || null; }

function startSortie(index, keepScore) {
  const s = SORTIES[index];
  G.sortie = index;
  if (!keepScore) { G.score = 0; G.cratesDropped = 0; G.cratesHit = 0; }
  targets = beaconPositions(index);
  crate = null; particles = [];
  P.x = 0; P.z = -2600; P.alt = 420; P.heading = 0; P.speed = 118;
  P.pitch = 0; P.roll = 0; P.throttle = 0.62; P.vspeed = 0;
  P.fuel = s.fuel; P.hull = Math.min(100, P.hull + 55); P.onGround = false; P.stall = false;
  G.mode = 'flying';
  say(s.name + ' — ' + s.brief, 5.5);
}
function say(text, seconds) { G.message = text; G.messageT = seconds || 3.5; }
function addScore(points, why) {
  G.score += points;
  if (why) say(why + '  +' + points, 3.2);
}

/* ---------------- audio: everything synthesized ------------------------- */
let AC = null, engineOsc = null, engineGain = null, windGain = null, masterGain = null;
function initAudio() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = AC.createGain(); masterGain.gain.value = G.muted ? 0 : 0.9;
    masterGain.connect(AC.destination);
    // Engine: two detuned saws through a low-pass, pitch follows throttle.
    engineOsc = AC.createOscillator(); engineOsc.type = 'sawtooth'; engineOsc.frequency.value = 72;
    const engineOsc2 = AC.createOscillator(); engineOsc2.type = 'square'; engineOsc2.frequency.value = 37;
    const lp = AC.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 2;
    engineGain = AC.createGain(); engineGain.gain.value = 0;
    engineOsc.connect(lp); engineOsc2.connect(lp); lp.connect(engineGain); engineGain.connect(masterGain);
    engineOsc.start(); engineOsc2.start();
    // Wind: looped filtered noise, gain follows airspeed.
    const len = AC.sampleRate * 2;
    const buf = AC.createBuffer(1, len, AC.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const noise = AC.createBufferSource(); noise.buffer = buf; noise.loop = true;
    const bp = AC.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 700; bp.Q.value = 0.6;
    windGain = AC.createGain(); windGain.gain.value = 0;
    noise.connect(bp); bp.connect(windGain); windGain.connect(masterGain);
    noise.start();
  } catch (e) { AC = null; }
}
function beep(freq, dur, type, vol, slideTo) {
  if (!AC || G.muted) return;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type || 'sine'; o.frequency.value = freq;
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, AC.currentTime + dur);
  g.gain.setValueAtTime(vol || 0.16, AC.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, AC.currentTime + dur);
  o.connect(g); g.connect(masterGain);
  o.start(); o.stop(AC.currentTime + dur + 0.02);
}
const sfx = {
  drop() { beep(620, 0.35, 'sine', 0.14, 180); },
  hit() { beep(660, 0.16, 'triangle', 0.2); setTimeout(() => beep(880, 0.22, 'triangle', 0.2), 130); setTimeout(() => beep(1320, 0.3, 'triangle', 0.18), 270); },
  miss() { beep(220, 0.4, 'sine', 0.16, 130); },
  warn() { beep(980, 0.12, 'square', 0.07); },
  thud() { beep(90, 0.3, 'sine', 0.3, 45); },
  chime() { beep(1046, 0.25, 'triangle', 0.16); setTimeout(() => beep(1568, 0.35, 'triangle', 0.14), 160); },
};
function updateAudio() {
  if (!AC) return;
  const flying = G.mode === 'flying' || G.mode === 'landed';
  const t = AC.currentTime;
  if (engineOsc) engineOsc.frequency.setTargetAtTime(46 + P.throttle * 78 + P.speed * 0.12, t, 0.08);
  if (engineGain) engineGain.gain.setTargetAtTime(flying && !G.muted ? 0.028 + P.throttle * 0.05 : 0, t, 0.1);
  if (windGain) windGain.gain.setTargetAtTime(flying && !G.muted ? clamp((P.speed - 50) / 900, 0, 0.11) : 0, t, 0.15);
}

/* ---------------- input -------------------------------------------------- */
const keys = {};
let mouseSteer = null; // {x,y} normalized -1..1 while mouse is over canvas
addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys[e.code] = true;
  initAudio();
  if (e.code === 'Enter' || e.code === 'Space') {
    if (G.mode === 'title') { P.hull = 100; startSortie(0, false); return; }
    if (G.mode === 'debrief' || G.mode === 'crashed') { P.hull = 100; startSortie(0, false); return; }
    if (G.mode === 'landed') { advanceAfterLanding(); return; }
  }
  if (e.code === 'Space' && G.mode === 'flying') dropCrate();
  if (e.code === 'KeyP' || e.code === 'Escape') {
    if (G.mode === 'flying') G.mode = 'paused';
    else if (G.mode === 'paused') G.mode = 'flying';
  }
  if (e.code === 'KeyM') {
    G.muted = !G.muted;
    if (masterGain) masterGain.gain.value = G.muted ? 0 : 0.9;
    say(G.muted ? 'Sound off' : 'Sound on', 1.4);
  }
  if (e.code === 'KeyR' && G.mode !== 'title') { P.hull = 100; startSortie(G.sortie, G.sortie > 0); }
});
addEventListener('keyup', (e) => { keys[e.code] = false; });
canvas.addEventListener('mousemove', (e) => {
  const r = canvas.getBoundingClientRect();
  mouseSteer = {
    x: clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1),
    y: clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1),
  };
});
canvas.addEventListener('mouseleave', () => { mouseSteer = null; });
canvas.addEventListener('mousedown', () => {
  initAudio();
  if (G.mode === 'title') { P.hull = 100; startSortie(0, false); }
  else if (G.mode === 'flying') dropCrate();
  else if (G.mode === 'landed') advanceAfterLanding();
  else if (G.mode === 'debrief' || G.mode === 'crashed') { P.hull = 100; startSortie(0, false); }
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (G.mode === 'flying') P.throttle = clamp(P.throttle - Math.sign(e.deltaY) * 0.06, 0, 1);
}, { passive: false });

function advanceAfterLanding() {
  if (G.sortie >= SORTIES.length - 1) {
    G.mode = 'debrief';
    if (G.score > G.best) { G.best = G.score; localStorage.setItem('aurora-rescue-best', String(G.best)); }
  } else {
    startSortie(G.sortie + 1, true);
  }
}

/* ---------------- flight model -------------------------------------------
   Arcade-honest: throttle drives speed toward a target, pitch trades speed
   for climb, banked roll turns the heading, crosswind drifts the track,
   and below stall speed the nose drops whether you like it or not. */
function dropCrate() {
  if (crate || P.onGround) return;
  const t = activeTarget();
  if (!t) { say('All beacons supplied — land on the ice runway (heading 360).', 3); return; }
  const vx = Math.sin(P.heading) * P.speed * 0.514;
  const vz = Math.cos(P.heading) * P.speed * 0.514;
  crate = { x: P.x, z: P.z, alt: P.alt - 4, vx, vz, vy: 0, spin: 0 };
  G.cratesDropped++;
  sfx.drop();
  say('Crate away!', 1.2);
}

function burst(x, z, alt, color, n, spread) {
  for (let i = 0; i < n; i++) {
    particles.push({
      x, z, alt,
      vx: (rnd() - 0.5) * spread, vz: (rnd() - 0.5) * spread, vy: rnd() * 9,
      life: 1.4 + rnd(), color, size: 2 + rnd() * 3,
    });
  }
}

let warnCooldown = 0;
function update(dt) {
  G.time += dt;
  if (G.messageT > 0) G.messageT -= dt;
  G.shake = Math.max(0, G.shake - dt * 2.2);
  warnCooldown -= dt;
  for (const p of particles) {
    p.life -= dt; p.x += p.vx * dt; p.z += p.vz * dt; p.alt += p.vy * dt; p.vy -= 6 * dt;
    if (p.alt < terrainHeight(p.x, p.z)) p.alt = terrainHeight(p.x, p.z);
  }
  particles = particles.filter((p) => p.life > 0);
  if (G.mode !== 'flying') { updateAudio(); return; }

  const s = SORTIES[G.sortie];
  // Wind: steady crosswind from the west plus slow gusts.
  const gust = Math.sin(G.time * 0.35) * 0.5 + Math.sin(G.time * 1.13 + 2) * 0.5;
  windNow.dir = Math.PI / 2 + Math.sin(G.time * 0.07) * 0.35; // blowing toward east-ish
  windNow.speed = Math.max(0, s.wind + gust * s.gust);        // knots

  // Controls: arrows / A,D bank; arrows / W,S pitch is throttle, so pitch
  // lives on ArrowUp/Down and mouse Y; throttle on W/S, Shift/Ctrl, wheel.
  let rollIn = 0, pitchIn = 0;
  if (keys.ArrowLeft || keys.KeyA) rollIn -= 1;
  if (keys.ArrowRight || keys.KeyD) rollIn += 1;
  if (keys.ArrowUp) pitchIn -= 1;    // push: nose down
  if (keys.ArrowDown) pitchIn += 1;  // pull: nose up
  if (mouseSteer && rollIn === 0 && pitchIn === 0) {
    rollIn = clamp(mouseSteer.x * 1.6, -1, 1);
    pitchIn = clamp(-mouseSteer.y * 1.3, -1, 1);
  }
  if (keys.KeyW || keys.ShiftLeft || keys.ShiftRight) P.throttle = clamp(P.throttle + dt * 0.45, 0, 1);
  if (keys.KeyS || keys.ControlLeft || keys.ControlRight) P.throttle = clamp(P.throttle - dt * 0.45, 0, 1);
  if (P.fuel <= 0) P.throttle = 0;

  // Attitude.
  const targetRoll = rollIn * 0.95;
  P.roll += (targetRoll - P.roll) * Math.min(1, dt * 3.2);
  const targetPitch = pitchIn * 0.34;
  P.pitch += (targetPitch - P.pitch) * Math.min(1, dt * 2.6);

  // Speed: engine pushes toward throttle speed, pitch trades energy.
  const engineSpeed = 34 + P.throttle * 128; // knots at full throttle ~162
  P.speed += (engineSpeed - P.speed) * dt * 0.16;
  P.speed -= Math.sin(P.pitch) * 26 * dt;    // climbing bleeds speed
  P.speed = clamp(P.speed, 0, 190);

  // Stall: too slow with the nose up — lift gives up, nose drops, sink.
  P.stall = P.speed < 58 && !P.onGround;
  if (P.stall) {
    P.pitch += (-0.22 - P.pitch) * dt * 1.8;
    if (warnCooldown <= 0) { sfx.warn(); warnCooldown = 0.55; }
  }

  // Turn rate from bank; heading wraps.
  P.heading = wrapAngle(P.heading + Math.tan(P.roll) * (P.speed * 0.514) / 260 * dt * 2.4);

  // Vertical speed from pitch and speed, minus stall sink.
  const climb = Math.sin(P.pitch) * P.speed * 0.514 * 0.82;
  P.vspeed = lerp(P.vspeed, climb - (P.stall ? 7.5 : 0), Math.min(1, dt * 2.2));
  P.alt += P.vspeed * dt;
  P.alt = Math.min(P.alt, 1500);

  // Ground track: air velocity plus wind drift.
  const airVx = Math.sin(P.heading) * P.speed * 0.514;
  const airVz = Math.cos(P.heading) * P.speed * 0.514;
  const windVx = Math.sin(windNow.dir) * windNow.speed * 0.514;
  const windVz = Math.cos(windNow.dir) * windNow.speed * 0.514;
  if (!P.onGround) { P.x += (airVx + windVx) * dt; P.z += (airVz + windVz) * dt; }
  P.prop += dt * (6 + P.throttle * 46);

  // Fuel burn.
  P.fuel = Math.max(0, P.fuel - dt * (0.16 + P.throttle * 0.5));
  if (P.fuel < 18 && P.fuel > 0 && warnCooldown <= 0) { sfx.warn(); warnCooldown = 1.6; }

  // Soft world edge: nudge the pilot back toward the fjord.
  const fromHome = dist2d(P.x, P.z, 0, 1500);
  if (fromHome > 9500) say('Turn back — the beacons are over the fjord.', 2);

  updateCrate(dt);
  checkGroundContact(dt);
  updateAudio();
}

function updateCrate(dt) {
  if (!crate) return;
  crate.vy -= 9.8 * dt * 0.55;                 // parachute: gentle descent
  crate.vy = Math.max(crate.vy, -11);
  crate.vx = lerp(crate.vx, Math.sin(windNow.dir) * windNow.speed * 0.514, dt * 0.5);
  crate.vz = lerp(crate.vz, Math.cos(windNow.dir) * windNow.speed * 0.514, dt * 0.5);
  crate.x += crate.vx * dt; crate.z += crate.vz * dt; crate.alt += crate.vy * dt;
  crate.spin += dt * 1.4;
  const ground = terrainHeight(crate.x, crate.z);
  if (crate.alt <= ground + 1) {
    const t = activeTarget();
    if (t) {
      const d = dist2d(crate.x, crate.z, t.x, t.z);
      if (d <= 130) {
        t.done = true; G.cratesHit++;
        const pts = d <= 45 ? 500 : d <= 85 ? 350 : 220;
        addScore(pts, d <= 45 ? 'Bullseye! The team has its supplies.' : 'Crate delivered to the beacon.');
        burst(t.x, t.z, ground + 6, '#ffb347', 42, 26);
        sfx.hit();
        if (!activeTarget()) say('All beacons supplied! Land on the ice runway — heading 360, slow and gentle.', 5);
      } else {
        say('Crate down ' + Math.round(d) + ' m from the ring — lead the target and mind the wind.', 3.6);
        burst(crate.x, crate.z, ground + 4, '#cfe8ff', 22, 16);
        sfx.miss();
      }
    }
    crate = null;
  }
}

function onRunway(x, z) {
  return Math.abs(x - RUNWAY.x) < RUNWAY.width / 2 + 26 && Math.abs(z - RUNWAY.z) < RUNWAY.length / 2;
}
function checkGroundContact(dt) {
  const ground = terrainHeight(P.x, P.z);
  if (P.alt > ground + 2.2) { P.onGround = false; return; }
  // Touching the surface.
  const headingErr = Math.min(Math.abs(wrapAngle(P.heading)), Math.abs(wrapAngle(P.heading - Math.PI)));
  const gentle = P.vspeed > -6.5 && Math.abs(P.roll) < 0.35;
  if (onRunway(P.x, P.z) && headingErr < 0.42 && P.speed < 108 && gentle) {
    P.alt = ground + 2.2; P.onGround = true;
    P.speed = Math.max(0, P.speed - dt * 55);
    P.pitch = lerp(P.pitch, 0, dt * 4); P.roll = lerp(P.roll, 0, dt * 4);
    if (P.speed < 14) {
      const remaining = targets.filter((t) => !t.done).length;
      if (remaining === 0) {
        const fuelBonus = Math.round(P.fuel) * 3;
        const hullBonus = Math.round(P.hull) * 2;
        addScore(400 + fuelBonus + hullBonus, 'Safe on the ice. Fuel and hull bonuses banked.');
        sfx.chime();
        G.mode = 'landed';
      } else {
        P.fuel = SORTIES[G.sortie].fuel; P.hull = Math.min(100, P.hull + 40);
        say('Refuelled and patched. ' + remaining + ' beacon(s) still waiting — throttle up (W) to take off.', 4.5);
        sfx.chime();
        P.speed = 15; // keep rolling so takeoff is possible
      }
    }
    return;
  }
  if (ground < 6 && P.speed < 96 && gentle && Math.abs(P.roll) < 0.3) {
    // A rough ski landing on flat ice: survivable, costly, and you can leave.
    P.alt = ground + 2.2; P.onGround = true;
    if (P.speed > 30) { P.hull -= dt * 7; G.shake = Math.min(1, G.shake + dt * 2); }
    P.speed = Math.max(0, P.speed - dt * 40);
    if (P.speed < 12) { say('Down on the ice. Throttle up (W) and pull gently to lift off again.', 3.5); P.speed = 13; }
    if (P.hull <= 0) crash('The skis tore away on rough ice.');
    return;
  }
  // Anything else is a crash or a damaging scrape.
  if (P.vspeed < -13 || Math.abs(P.roll) > 0.85 || ground >= 120) {
    crash(ground >= 120 ? 'You flew into the ridge in the dark.' : 'Hard impact on the ice.');
  } else {
    P.hull -= 26; G.shake = 1; sfx.thud();
    P.alt = ground + 26; P.vspeed = 4; P.speed = Math.max(72, P.speed);
    say('Scraped the surface! Hull at ' + Math.max(0, Math.round(P.hull)) + '%. Climb away.', 3.4);
    if (P.hull <= 0) crash('The airframe gave up.');
  }
}
function crash(reason) {
  G.mode = 'crashed';
  G.crashReason = reason;
  G.shake = 1;
  sfx.thud();
  if (G.score > G.best) { G.best = G.score; localStorage.setItem('aurora-rescue-best', String(G.best)); }
  burst(P.x, P.z, P.alt, '#ff9a5c', 60, 34);
}

/* ---------------- rendering ----------------------------------------------
   Chase camera behind and above the ski-plane. The ground is a projected
   mesh sampled from terrainHeight(), so the fjord, ice lake, forest and
   ridges you see are exactly the surface the physics collides with. */
const CAM = { back: 95, up: 30, fov: 760 };
function camera() {
  return {
    x: P.x - Math.sin(P.heading) * CAM.back,
    z: P.z - Math.cos(P.heading) * CAM.back,
    alt: P.alt + CAM.up - P.pitch * 60,
  };
}
/* Project a world point to screen. Returns null behind the camera. */
function project(wx, wz, walt, cam) {
  const dx = wx - cam.x, dz = wz - cam.z;
  const sin = Math.sin(P.heading), cos = Math.cos(P.heading);
  const fwd = dx * sin + dz * cos;          // along heading
  const right = dx * cos - dz * sin;        // starboard
  if (fwd < 12) return null;
  const horizon = H * 0.42 + P.pitch * 210;
  return {
    x: W / 2 + (right / fwd) * CAM.fov - P.roll * 60,
    y: horizon - ((walt - cam.alt) / fwd) * CAM.fov,
    fwd, scale: CAM.fov / fwd,
  };
}

function drawSky() {
  const g = ctx.createLinearGradient(0, 0, 0, H * 0.62);
  g.addColorStop(0, '#020914');
  g.addColorStop(0.45, '#07203c');
  g.addColorStop(0.78, '#0d3350');
  g.addColorStop(1, '#16425e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // Stars (parallax with heading).
  for (const st of stars) {
    const rel = wrapAngle(st.a - P.heading);
    if (Math.abs(rel) > 1.25) continue;
    const x = W / 2 + rel * 640;
    const y = 14 + st.y * H * 0.4;
    const tw = 0.55 + 0.45 * Math.sin(G.time * 2 + st.tw);
    ctx.fillStyle = 'rgba(220,238,255,' + (0.75 * tw).toFixed(3) + ')';
    ctx.fillRect(x, y, st.s, st.s);
  }
  // Moon with halo, fixed to the north-east sky.
  const moonRel = wrapAngle(0.7 - P.heading);
  if (Math.abs(moonRel) < 1.3) {
    const mx = W / 2 + moonRel * 640, my = 92;
    const halo = ctx.createRadialGradient(mx, my, 8, mx, my, 95);
    halo.addColorStop(0, 'rgba(210,230,255,0.5)');
    halo.addColorStop(1, 'rgba(210,230,255,0)');
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(mx, my, 95, 0, TAU); ctx.fill();
    ctx.fillStyle = '#e8f2ff';
    ctx.beginPath(); ctx.arc(mx, my, 24, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(170,195,225,0.55)';
    ctx.beginPath(); ctx.arc(mx - 8, my - 5, 5, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(mx + 7, my + 8, 4, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(mx + 3, my - 11, 3, 0, TAU); ctx.fill();
  }
  drawAurora();
}

function drawAurora() {
  // Three translucent ribbons, sine curtains drifting with time and heading.
  const ribbons = [
    { base: 58, amp: 26, hue: '64,255,176', alpha: 0.2, len: 128, speed: 0.16, phase: 0 },
    { base: 96, amp: 34, hue: '64,220,255', alpha: 0.13, len: 150, speed: 0.11, phase: 2.1 },
    { base: 40, amp: 20, hue: '178,120,255', alpha: 0.1, len: 96, speed: 0.2, phase: 4.4 },
  ];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const r of ribbons) {
    ctx.beginPath();
    const steps = 46;
    for (let i = 0; i <= steps; i++) {
      const fx = i / steps;
      const x = -60 + fx * (W + 120);
      const wave = Math.sin(fx * 6.2 + G.time * r.speed + r.phase - P.heading * 1.4)
                 + 0.55 * Math.sin(fx * 13.7 - G.time * r.speed * 1.7 + r.phase);
      const y = r.base + wave * r.amp * 0.55 + Math.sin(fx * Math.PI) * -18;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    for (let i = steps; i >= 0; i--) {
      const fx = i / steps;
      const x = -60 + fx * (W + 120);
      const wave = Math.sin(fx * 6.2 + G.time * r.speed + r.phase - P.heading * 1.4)
                 + 0.55 * Math.sin(fx * 13.7 - G.time * r.speed * 1.7 + r.phase);
      const y = r.base + wave * r.amp * 0.55 + Math.sin(fx * Math.PI) * -18;
      const curtain = r.len * (0.72 + 0.28 * Math.sin(fx * 21 + G.time * 0.5 + r.phase));
      ctx.lineTo(x + 14, y + curtain);
    }
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, r.base - 30, 0, r.base + r.len);
    grad.addColorStop(0, 'rgba(' + r.hue + ',' + r.alpha + ')');
    grad.addColorStop(0.55, 'rgba(' + r.hue + ',' + (r.alpha * 0.45) + ')');
    grad.addColorStop(1, 'rgba(' + r.hue + ',0)');
    ctx.fillStyle = grad;
    ctx.fill();
    // Vertical curtain streaks so the ribbon reads as aurora, not hills.
    ctx.save();
    ctx.clip();
    for (let i = 0; i < 90; i++) {
      const fx = i / 90;
      const x = -60 + fx * (W + 120);
      const wave = Math.sin(fx * 6.2 + G.time * r.speed + r.phase - P.heading * 1.4)
                 + 0.55 * Math.sin(fx * 13.7 - G.time * r.speed * 1.7 + r.phase);
      const y = r.base + wave * r.amp * 0.55 + Math.sin(fx * Math.PI) * -18;
      const shimmer = 0.5 + 0.5 * Math.sin(fx * 90 + G.time * 1.3 + r.phase * 3);
      ctx.strokeStyle = 'rgba(' + r.hue + ',' + (r.alpha * 0.5 * shimmer).toFixed(3) + ')';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 16, y + r.len * (0.75 + 0.25 * shimmer));
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

/* Continuous elevation ramp: frozen fjord ice → snowfield → snowy pine
   forest → rock → bright peaks. Interpolating by height (instead of flat
   per-kind bands) keeps the mesh from reading as a checkerboard. */
const RAMP = [
  [0,   [148, 205, 232]],  // lake / fjord ice
  [26,  [196, 226, 244]],  // snow-covered ice edge
  [70,  [222, 238, 250]],  // snowfield
  [140, [92, 138, 122]],   // pine forest dusted with snow
  [260, [74, 96, 116]],    // rock
  [440, [168, 192, 214]],  // high snow
  [700, [238, 246, 253]],  // peaks
];
function shadeFor(kind, h, fwd, fog, wx, wz) {
  let i = 0;
  while (i < RAMP.length - 2 && h > RAMP[i + 1][0]) i++;
  const [h0, c0] = RAMP[i], [h1, c1] = RAMP[i + 1];
  const t = clamp((h - h0) / Math.max(1, h1 - h0), 0, 1);
  // Subtle large-scale mottling so big flat areas are not dead flat.
  const mottle = 0.96 + 0.07 * Math.sin(wx * 0.004 + wz * 0.0027) * Math.sin(wz * 0.0034 - wx * 0.0018);
  let r = lerp(c0[0], c1[0], t) * mottle;
  let g = lerp(c0[1], c1[1], t) * mottle;
  let b = lerp(c0[2], c1[2], t) * mottle;
  // Night shading: high ground catches moonlight, the fjord stays deep.
  const light = 0.82 + clamp(h / 900, 0, 0.3);
  r *= light; g *= light; b *= light;
  if (fog > 0.02) {
    const ft = clamp(fog * clamp(fwd / 5200, 0, 1), 0, 0.82);
    r = lerp(r, 26, ft); g = lerp(g, 52, ft); b = lerp(b, 78, ft);
  }
  return 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ')';
}

function drawTerrain(cam) {
  const fog = SORTIES[G.sortie].fog;
  const sin = Math.sin(P.heading), cos = Math.cos(P.heading);
  const rows = 36, cols = 56;
  // Precompute projected grid, far row first for painter's order.
  const grid = [];
  for (let r = 0; r <= rows; r++) {
    const fwd = 60 * Math.pow(1.235, r);              // 60 m .. ~6.5 km
    const halfWidth = 260 + fwd * 1.55;
    const rowPts = [];
    for (let c = 0; c <= cols; c++) {
      const right = -halfWidth + (2 * halfWidth * c) / cols;
      const wx = cam.x + sin * fwd + cos * right;
      const wz = cam.z + cos * fwd - sin * right;
      const h = terrainHeight(wx, wz);
      rowPts.push({ wx, wz, h, p: project(wx, wz, h, cam) });
    }
    grid.push(rowPts);
  }
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = 0; c < cols; c++) {
      const a = grid[r][c], b = grid[r][c + 1], d = grid[r + 1][c + 1], e = grid[r + 1][c];
      if (!a.p || !b.p || !d.p || !e.p) continue;
      const h = (a.h + b.h + d.h + e.h) / 4;
      const kind = terrainKind((a.wx + d.wx) / 2, (a.wz + d.wz) / 2, h);
      ctx.fillStyle = shadeFor(kind, h, a.p.fwd, fog, (a.wx + d.wx) / 2, (a.wz + d.wz) / 2);
      ctx.beginPath();
      ctx.moveTo(a.p.x, a.p.y); ctx.lineTo(b.p.x, b.p.y);
      ctx.lineTo(d.p.x, d.p.y); ctx.lineTo(e.p.x, e.p.y);
      ctx.closePath(); ctx.fill();
      // Ice cracks / sparkle on the frozen fjord near the camera.
      if (kind === 'ice' && a.p.fwd < 1500 && ((r * 7 + c * 13) % 9 === 0)) {
        ctx.strokeStyle = 'rgba(240,252,255,0.5)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(a.p.x, a.p.y);
        ctx.lineTo((a.p.x + d.p.x) / 2 + 6, (a.p.y + d.p.y) / 2);
        ctx.lineTo(d.p.x, d.p.y);
        ctx.stroke();
      }
    }
  }
  drawRunway(cam);
  drawVillageLights(cam);
}

function drawRunway(cam) {
  const hw = RUNWAY.width / 2, hl = RUNWAY.length / 2;
  const corners = [
    [RUNWAY.x - hw, RUNWAY.z - hl], [RUNWAY.x + hw, RUNWAY.z - hl],
    [RUNWAY.x + hw, RUNWAY.z + hl], [RUNWAY.x - hw, RUNWAY.z + hl],
  ].map(([x, z]) => project(x, z, 1.2, cam));
  if (corners.some((p) => !p)) {
    // Partly behind us: still draw edge lights that are in front.
  } else {
    ctx.fillStyle = '#2c4a63';
    ctx.beginPath();
    corners.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(190,230,255,0.85)';
    ctx.lineWidth = 2; ctx.stroke();
    // Centreline dashes.
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    for (let z = -hl + 70; z < hl - 40; z += 130) {
      const a = project(RUNWAY.x, RUNWAY.z + z, 1.6, cam);
      const b = project(RUNWAY.x, RUNWAY.z + z + 62, 1.6, cam);
      if (!a || !b) continue;
      ctx.lineWidth = clamp(a.scale * 3.2, 1, 7);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    // Threshold "36" hint: two white bars at the south end.
    for (const dx of [-22, 22]) {
      const a = project(RUNWAY.x + dx, RUNWAY.z - hl + 26, 1.6, cam);
      const b = project(RUNWAY.x + dx, RUNWAY.z - hl + 96, 1.6, cam);
      if (!a || !b) continue;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = clamp(a.scale * 7, 1.5, 12);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
  }
  // Amber edge lights + green threshold lights, with glow.
  for (let z = -hl; z <= hl; z += 150) {
    for (const dx of [-hw - 7, hw + 7]) {
      const p = project(RUNWAY.x + dx, RUNWAY.z + z, 2.5, cam);
      if (!p || p.x < -30 || p.x > W + 30 || p.y > H + 30) continue;
      const r = clamp(p.scale * 2.6, 1.4, 6);
      const glow = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r * 4);
      glow.addColorStop(0, 'rgba(255,196,86,0.85)');
      glow.addColorStop(1, 'rgba(255,196,86,0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(p.x, p.y, r * 4, 0, TAU); ctx.fill();
      ctx.fillStyle = '#ffd98a';
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
    }
  }
  // Approach light bar south of the threshold, guiding final approach.
  for (let i = 1; i <= 5; i++) {
    const p = project(RUNWAY.x, RUNWAY.z - hl - i * 95, 2.5, cam);
    if (!p) continue;
    const r = clamp(p.scale * 3, 1.6, 7);
    ctx.fillStyle = i % 2 ? '#7dffb0' : '#eafff0';
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fill();
  }
}

function drawVillageLights(cam) {
  // A tiny research station west of the runway: warm windows in the dark.
  const baseX = -430, baseZ = -260;
  for (let i = 0; i < 7; i++) {
    const x = baseX + (i % 3) * 68, z = baseZ + Math.floor(i / 3) * 74;
    const h = terrainHeight(x, z);
    const p = project(x, z, h + 9, cam);
    if (!p || p.x < -40 || p.x > W + 40 || p.y < 0 || p.y > H) continue;
    const s = clamp(p.scale * 15, 2, 26);
    ctx.fillStyle = '#20344a';
    ctx.fillRect(p.x - s / 2, p.y - s * 0.55, s, s * 0.55);
    ctx.fillStyle = '#5a2e22';
    ctx.beginPath();
    ctx.moveTo(p.x - s * 0.62, p.y - s * 0.55);
    ctx.lineTo(p.x, p.y - s * 0.95);
    ctx.lineTo(p.x + s * 0.62, p.y - s * 0.55);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffd98a';
    ctx.fillRect(p.x - s * 0.28, p.y - s * 0.42, s * 0.18, s * 0.2);
    ctx.fillRect(p.x + s * 0.1, p.y - s * 0.42, s * 0.18, s * 0.2);
  }
}

function drawTargets(cam) {
  for (const t of targets) {
    const ground = terrainHeight(t.x, t.z);
    const centre = project(t.x, t.z, ground + 2, cam);
    // Light pillar so beacons read from kilometres away.
    const top = project(t.x, t.z, ground + 260, cam);
    if (centre && top) {
      const grad = ctx.createLinearGradient(0, top.y, 0, centre.y);
      const col = t.done ? '120,255,170' : '255,150,60';
      grad.addColorStop(0, 'rgba(' + col + ',0)');
      grad.addColorStop(1, 'rgba(' + col + ',0.4)');
      ctx.fillStyle = grad;
      const wdt = clamp(centre.scale * 15, 3, 46);
      ctx.fillRect(centre.x - wdt / 2, top.y, wdt, centre.y - top.y);
    }
    if (!centre || centre.x < -160 || centre.x > W + 160 || centre.y > H + 120) continue;
    // Drop ring (130 m radius) as a projected ellipse-ish polygon.
    ctx.beginPath();
    for (let i = 0; i <= 28; i++) {
      const a = (i / 28) * TAU;
      const p = project(t.x + Math.sin(a) * 130, t.z + Math.cos(a) * 130, ground + 2.5, cam);
      if (!p) continue;
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
    ctx.strokeStyle = t.done ? 'rgba(120,255,170,0.9)' : 'rgba(255,170,70,0.95)';
    ctx.lineWidth = clamp(centre.scale * 4.5, 1.6, 8);
    ctx.setLineDash([14, 9]);
    ctx.stroke();
    ctx.setLineDash([]);
    // Inner bullseye ring.
    ctx.beginPath();
    for (let i = 0; i <= 22; i++) {
      const a = (i / 22) * TAU;
      const p = project(t.x + Math.sin(a) * 45, t.z + Math.cos(a) * 45, ground + 2.5, cam);
      if (!p) continue;
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
    ctx.strokeStyle = 'rgba(255,230,180,0.8)';
    ctx.lineWidth = clamp(centre.scale * 2.6, 1.2, 5);
    ctx.stroke();
    // Flare + tent cluster at the centre.
    const flare = 0.72 + 0.28 * Math.sin(G.time * 7 + t.flare);
    const fr = clamp(centre.scale * 11, 3, 22) * flare;
    const glow = ctx.createRadialGradient(centre.x, centre.y, 0, centre.x, centre.y, fr * 4.2);
    glow.addColorStop(0, t.done ? 'rgba(140,255,190,0.9)' : 'rgba(255,160,70,0.95)');
    glow.addColorStop(1, 'rgba(255,140,50,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(centre.x, centre.y, fr * 4.2, 0, TAU); ctx.fill();
    ctx.fillStyle = '#fff3d6';
    ctx.beginPath(); ctx.arc(centre.x, centre.y, fr * 0.45, 0, TAU); ctx.fill();
    const ts = clamp(centre.scale * 22, 3, 40);
    ctx.fillStyle = t.done ? '#2e7d5b' : '#b5502a';
    ctx.beginPath();
    ctx.moveTo(centre.x - ts, centre.y + ts * 0.32);
    ctx.lineTo(centre.x - ts * 0.25, centre.y - ts * 0.5);
    ctx.lineTo(centre.x + ts * 0.5, centre.y + ts * 0.32);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffd98a';
    ctx.fillRect(centre.x + ts * 0.42, centre.y - ts * 0.05, ts * 0.3, ts * 0.3);
  }
  // Falling crate with parachute.
  if (crate) {
    const p = project(crate.x, crate.z, crate.alt, cam);
    if (p) {
      const s = clamp(p.scale * 15, 5, 44);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 1.6;
      for (const dx of [-1, -0.4, 0.4, 1]) {
        ctx.beginPath();
        ctx.moveTo(p.x + dx * s * 1.15, p.y - s * 1.5);
        ctx.lineTo(p.x, p.y - s * 0.2);
        ctx.stroke();
      }
      ctx.fillStyle = '#ff8c42';
      ctx.beginPath();
      ctx.arc(p.x, p.y - s * 1.45, s * 1.2, Math.PI, 0);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(p.x, p.y - s * 1.45, s * 0.62, Math.PI, 0);
      ctx.closePath(); ctx.fill();
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.sin(crate.spin) * 0.16);
      ctx.fillStyle = '#8a5a2b';
      ctx.fillRect(-s * 0.55, -s * 0.3, s * 1.1, s * 0.85);
      ctx.strokeStyle = '#5e3c1a'; ctx.lineWidth = 2;
      ctx.strokeRect(-s * 0.55, -s * 0.3, s * 1.1, s * 0.85);
      ctx.beginPath();
      ctx.moveTo(-s * 0.55, -s * 0.3); ctx.lineTo(s * 0.55, s * 0.55);
      ctx.moveTo(s * 0.55, -s * 0.3); ctx.lineTo(-s * 0.55, s * 0.55);
      ctx.stroke();
      ctx.restore();
    }
  }
  // Particles (snow burst, delivery celebration, crash).
  for (const p of particles) {
    const pr = project(p.x, p.z, p.alt, cam);
    if (!pr) continue;
    ctx.globalAlpha = clamp(p.life, 0, 1);
    ctx.fillStyle = p.color;
    const r = clamp(pr.scale * p.size, 1, 7);
    ctx.beginPath(); ctx.arc(pr.x, pr.y, r, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawPlane() {
  // Chase view: the ski-plane sits lower-centre, banking and pitching with
  // the flight model. Drawn back-to-front: tail, wings, fuselage, prop arc.
  const cx = W / 2 + Math.sin(G.time * 31) * G.shake * 7;
  const cy = H * 0.63 - P.pitch * 120 + Math.sin(G.time * 27) * G.shake * 6;
  const s = 1.38; // overall scale
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-P.roll * 0.82);
  ctx.scale(s, s * (1 - Math.abs(P.pitch) * 0.18));

  // Soft shadow glow under the aircraft (landing light pool).
  const pool = ctx.createRadialGradient(0, 66, 6, 0, 66, 190);
  pool.addColorStop(0, 'rgba(255,240,200,0.20)');
  pool.addColorStop(1, 'rgba(255,240,200,0)');
  ctx.fillStyle = pool;
  ctx.beginPath(); ctx.ellipse(0, 66, 190, 44, 0, 0, TAU); ctx.fill();

  // Wings (high wing, rescue orange tips) — drawn first, behind fuselage.
  const wingGrad = ctx.createLinearGradient(-215, 0, 215, 0);
  wingGrad.addColorStop(0, '#d94f26');
  wingGrad.addColorStop(0.16, '#f3f6f8');
  wingGrad.addColorStop(0.5, '#dfe9ef');
  wingGrad.addColorStop(0.84, '#f3f6f8');
  wingGrad.addColorStop(1, '#d94f26');
  ctx.fillStyle = wingGrad;
  ctx.beginPath();
  ctx.moveTo(-218, -6); ctx.lineTo(-34, -20); ctx.lineTo(34, -20); ctx.lineTo(218, -6);
  ctx.lineTo(206, 12); ctx.lineTo(30, 4); ctx.lineTo(-30, 4); ctx.lineTo(-206, 12);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(30,50,70,0.55)'; ctx.lineWidth = 2; ctx.stroke();
  // Aileron lines + wing struts.
  ctx.strokeStyle = 'rgba(30,50,70,0.4)'; ctx.lineWidth = 1.6;
  for (const dir of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(dir * 120, -13); ctx.lineTo(dir * 118, 8); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(dir * 168, -10); ctx.lineTo(dir * 166, 10); ctx.stroke();
    ctx.strokeStyle = '#8fa5b5'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(dir * 26, 34); ctx.lineTo(dir * 96, -8); ctx.stroke();
    ctx.strokeStyle = 'rgba(30,50,70,0.4)'; ctx.lineWidth = 1.6;
  }
  // Navigation lights: red port, green starboard, white tail strobe.
  const strobe = (G.time % 1.1) < 0.07;
  ctx.fillStyle = '#ff3b30';
  ctx.beginPath(); ctx.arc(-214, 2, 5, 0, TAU); ctx.fill();
  ctx.fillStyle = '#2eff7a';
  ctx.beginPath(); ctx.arc(214, 2, 5, 0, TAU); ctx.fill();
  if (strobe) {
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath(); ctx.arc(-214, 2, 9, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(214, 2, 9, 0, TAU); ctx.fill();
  }

  // Tailplane + fin (closest to camera, below the wing line).
  ctx.fillStyle = '#eef4f8';
  ctx.beginPath();
  ctx.moveTo(-92, 58); ctx.lineTo(92, 58); ctx.lineTo(78, 76); ctx.lineTo(-78, 76);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(30,50,70,0.5)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#d94f26';
  ctx.beginPath();
  ctx.moveTo(-7, 30); ctx.lineTo(7, 30); ctx.lineTo(10, 84); ctx.lineTo(-10, 84);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 15px Arial';
  ctx.textAlign = 'center';
  ctx.fillText('AR', 0, 66);

  // Fuselage: tapered body from tail (near) to cowling (far).
  const bodyGrad = ctx.createLinearGradient(0, -34, 0, 46);
  bodyGrad.addColorStop(0, '#ffffff');
  bodyGrad.addColorStop(0.55, '#e6eef4');
  bodyGrad.addColorStop(1, '#b9cbd8');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(-30, 40);
  ctx.quadraticCurveTo(-38, -6, -24, -30);
  ctx.quadraticCurveTo(0, -42, 24, -30);
  ctx.quadraticCurveTo(38, -6, 30, 40);
  ctx.quadraticCurveTo(0, 54, -30, 40);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(30,50,70,0.55)'; ctx.lineWidth = 2; ctx.stroke();
  // Rescue cheatline.
  ctx.fillStyle = '#d94f26';
  ctx.beginPath();
  ctx.moveTo(-33, 16); ctx.quadraticCurveTo(0, 26, 33, 16);
  ctx.lineTo(31, 30); ctx.quadraticCurveTo(0, 40, -31, 30);
  ctx.closePath(); ctx.fill();
  // Cabin windows glowing warm.
  ctx.fillStyle = '#ffd98a';
  for (const dx of [-17, 0, 17]) {
    ctx.beginPath();
    ctx.ellipse(dx, -16, dx === 0 ? 11 : 8, 12, 0, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = 'rgba(30,50,70,0.6)'; ctx.lineWidth = 1.6;
  for (const dx of [-17, 0, 17]) {
    ctx.beginPath(); ctx.ellipse(dx, -16, dx === 0 ? 11 : 8, 12, 0, 0, TAU); ctx.stroke();
  }
  // Exhaust + beacon on top.
  ctx.fillStyle = '#5a6b7a';
  ctx.fillRect(-34, 22, 9, 5);
  const beacon = 0.5 + 0.5 * Math.sin(G.time * 6);
  ctx.fillStyle = 'rgba(255,60,50,' + (0.35 + beacon * 0.65).toFixed(2) + ')';
  ctx.beginPath(); ctx.arc(0, -40, 4.5, 0, TAU); ctx.fill();

  // Skis on struts (this is a polar ski-plane, not a floatplane).
  ctx.strokeStyle = '#7d93a6'; ctx.lineWidth = 5;
  for (const dir of [-1, 1]) {
    ctx.beginPath(); ctx.moveTo(dir * 20, 38); ctx.lineTo(dir * 44, 74); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(dir * 8, 44); ctx.lineTo(dir * 44, 74); ctx.stroke();
  }
  ctx.fillStyle = '#c33d1c';
  for (const dir of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(dir * 44 - 52, 82);
    ctx.lineTo(dir * 44 + 46, 82);
    ctx.quadraticCurveTo(dir * 44 + 62, 78, dir * 44 + 58, 68);
    ctx.lineTo(dir * 44 + 40, 74);
    ctx.lineTo(dir * 44 - 52, 74);
    ctx.closePath(); ctx.fill();
  }

  // Propeller arc above/behind the cowling line (seen from behind-above).
  ctx.save();
  ctx.translate(0, -34);
  ctx.globalAlpha = 0.16 + P.throttle * 0.2;
  ctx.fillStyle = '#dfeeff';
  ctx.beginPath(); ctx.ellipse(0, 0, 88, 17, 0, 0, TAU); ctx.fill();
  ctx.globalAlpha = 0.35;
  ctx.strokeStyle = '#eaf6ff';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.ellipse(0, 0, 88, 17, 0, 0, TAU); ctx.stroke();
  ctx.restore();
  ctx.fillStyle = '#d94f26';
  ctx.beginPath(); ctx.arc(0, -34, 7, 0, TAU); ctx.fill();

  ctx.restore();
}

function drawSnowfall() {
  const fog = SORTIES[G.sortie].fog;
  if (fog < 0.18) return;
  ctx.fillStyle = 'rgba(235,246,255,0.75)';
  const n = Math.floor(40 + fog * 160);
  for (let i = 0; i < n && i < snowPuffs.length; i++) {
    const f = snowPuffs[i];
    const x = ((f.x + G.time * 0.03 * f.v + windNow.speed * 0.0016 * G.time) % 1) * W;
    const y = ((f.y + G.time * 0.09 * f.v) % 1) * H;
    ctx.globalAlpha = 0.25 + fog * 0.6;
    ctx.beginPath(); ctx.arc(x, y, f.s, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Fog wash toward the horizon.
  const g = ctx.createLinearGradient(0, H * 0.3, 0, H * 0.72);
  g.addColorStop(0, 'rgba(120,160,200,0)');
  g.addColorStop(0.55, 'rgba(120,160,200,' + (fog * 0.34).toFixed(3) + ')');
  g.addColorStop(1, 'rgba(120,160,200,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, H * 0.3, W, H * 0.42);
}

/* ---------------- HUD ---------------------------------------------------- */
function panel(x, y, w, h, alpha) {
  ctx.fillStyle = 'rgba(4,22,38,' + (alpha || 0.72) + ')';
  ctx.strokeStyle = 'rgba(130,210,255,0.45)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 10);
  ctx.fill(); ctx.stroke();
}
function hudText(text, x, y, size, color, align, bold) {
  ctx.font = (bold ? 'bold ' : '') + size + 'px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = align || 'left';
  ctx.fillStyle = color || '#eaf6ff';
  ctx.fillText(text, x, y);
}
function headingDeg() { return ((P.heading / DEG) % 360 + 360) % 360; }

function drawHUD() {
  const ground = terrainHeight(P.x, P.z);
  const agl = Math.max(0, P.alt - ground);
  // Compass tape across the top.
  panel(W / 2 - 270, 14, 540, 46);
  ctx.save();
  ctx.beginPath(); ctx.roundRect(W / 2 - 270, 14, 540, 46, 10); ctx.clip();
  const hd = headingDeg();
  for (let d = -70; d <= 70; d += 5) {
    const deg = Math.round((hd + d) / 5) * 5;
    const x = W / 2 + (deg - hd) * 3.6;
    const norm = ((deg % 360) + 360) % 360;
    ctx.strokeStyle = 'rgba(190,230,255,0.8)';
    ctx.lineWidth = norm % 30 === 0 ? 2.2 : 1.2;
    ctx.beginPath();
    ctx.moveTo(x, 46); ctx.lineTo(x, norm % 30 === 0 ? 32 : 38);
    ctx.stroke();
    if (norm % 30 === 0) {
      const label = norm === 0 ? 'N' : norm === 90 ? 'E' : norm === 180 ? 'S' : norm === 270 ? 'W' : String(norm / 10).padStart(2, '0');
      hudText(label, x, 28, 15, norm % 90 === 0 ? '#ffd98a' : '#cfeaff', 'center', true);
    }
  }
  // Target bug on the compass.
  const t = activeTarget();
  const goal = t || RUNWAY;
  const bearing = Math.atan2(goal.x - P.x, goal.z - P.z) / DEG;
  let rel = ((bearing - hd + 540) % 360) - 180;
  if (Math.abs(rel) <= 72) {
    const x = W / 2 + rel * 3.6;
    ctx.fillStyle = t ? '#ffb347' : '#7dffb0';
    ctx.beginPath();
    ctx.moveTo(x, 58); ctx.lineTo(x - 7, 47); ctx.lineTo(x + 7, 47);
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  ctx.fillStyle = '#ffd98a';
  ctx.beginPath();
  ctx.moveTo(W / 2, 62); ctx.lineTo(W / 2 - 8, 50); ctx.lineTo(W / 2 + 8, 50);
  ctx.closePath(); ctx.fill();
  hudText(String(Math.round(hd)).padStart(3, '0') + '°', W / 2, 82, 17, '#ffd98a', 'center', true);

  // Left: altitude + vertical speed.
  panel(18, 150, 148, 196);
  hudText('ALTITUDE', 34, 178, 13, '#8fd0ff', 'left', true);
  hudText(Math.round(P.alt * 3.281).toLocaleString('en-US'), 34, 214, 34, '#ffffff', 'left', true);
  hudText('ft MSL', 34, 234, 13, '#a9cdea');
  hudText(Math.round(agl) + ' m AGL', 34, 262, 17, agl < 90 ? '#ffb347' : '#cfeaff', 'left', true);
  const vs = Math.round(P.vspeed * 196.85);
  hudText((vs >= 0 ? '▲ ' : '▼ ') + Math.abs(vs) + ' ft/min', 34, 290, 15, vs < -700 ? '#ff9a7a' : '#a9cdea');
  hudText('ground ' + Math.round(ground) + ' m', 34, 316, 13, '#7fa8c8');

  // Right: airspeed + throttle.
  panel(W - 166, 150, 148, 196);
  hudText('AIRSPEED', W - 150, 178, 13, '#8fd0ff', 'left', true);
  hudText(String(Math.round(P.speed)), W - 150, 214, 34, P.stall ? '#ff6b5e' : '#ffffff', 'left', true);
  hudText('knots', W - 150, 234, 13, '#a9cdea');
  hudText('THROTTLE ' + Math.round(P.throttle * 100) + '%', W - 150, 262, 14, '#cfeaff', 'left', true);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.fillRect(W - 150, 272, 116, 12);
  ctx.fillStyle = '#ffb347';
  ctx.fillRect(W - 150, 272, 116 * P.throttle, 12);
  hudText('wind ' + Math.round(windNow.speed) + ' kt →E', W - 150, 312, 14, '#a9cdea');

  // Bottom-left: fuel + hull.
  panel(18, H - 118, 252, 100);
  hudText('FUEL', 34, H - 88, 13, '#8fd0ff', 'left', true);
  ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(88, H - 100, 160, 14);
  ctx.fillStyle = P.fuel < 18 ? '#ff6b5e' : '#57d9a3';
  ctx.fillRect(88, H - 100, 160 * clamp(P.fuel / 100, 0, 1), 14);
  hudText(Math.round(P.fuel) + '%', 34, H - 62, 15, '#ffffff', 'left', true);
  hudText('HULL', 96, H - 62, 13, '#8fd0ff', 'left', true);
  ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(142, H - 74, 106, 14);
  ctx.fillStyle = P.hull < 35 ? '#ff6b5e' : '#7fc4ff';
  ctx.fillRect(142, H - 74, 106 * clamp(P.hull / 100, 0, 1), 14);
  hudText(Math.round(Math.max(0, P.hull)) + '%', 96, H - 36, 15, '#ffffff', 'left', true);
  hudText(G.muted ? 'M sound off' : 'M sound on', 170, H - 36, 12, '#7fa8c8');

  // Bottom-centre: objective + score.
  panel(W / 2 - 300, H - 118, 600, 100);
  const goalDist = Math.round(dist2d(P.x, P.z, goal.x, goal.z));
  const goalName = t ? 'RESCUE BEACON ' + (targets.filter((x) => x.done).length + 1) + ' / ' + targets.length
                     : 'ICE RUNWAY — LAND HEADING 360';
  hudText(goalName, W / 2, H - 86, 19, t ? '#ffb347' : '#7dffb0', 'center', true);
  hudText(goalDist.toLocaleString('en-US') + ' m   ·   ' + (t ? 'SPACE / click: drop crate' : 'slow < 108 kt, gentle sink'),
    W / 2, H - 58, 16, '#eaf6ff', 'center');
  hudText('SCORE ' + G.score.toLocaleString('en-US') + '    BEST ' + Math.max(G.best, G.score).toLocaleString('en-US') +
          '    ' + SORTIES[G.sortie].name, W / 2, H - 32, 15, '#a9cdea', 'center', true);

  drawRadar();
  drawTargetArrow(goal, t);

  // Warnings.
  let warn = '';
  if (P.stall) warn = '⚠ STALL — nose down, add throttle';
  else if (P.fuel <= 0) warn = '⚠ FUEL EMPTY — glide to the ice';
  else if (P.fuel < 18) warn = '⚠ LOW FUEL — land on the runway to refuel';
  else if (agl < 70 && P.vspeed < -6) warn = '⚠ SINK RATE — flare!';
  else if (agl < 55 && ground > 60) warn = '⚠ TERRAIN — climb!';
  if (warn && (G.time % 0.9) < 0.65) {
    panel(W / 2 - 260, 104, 520, 44, 0.82);
    hudText(warn, W / 2, 133, 20, '#ff8a7a', 'center', true);
  }
  if (G.messageT > 0 && G.message) {
    ctx.font = '600 19px "Segoe UI", Arial, sans-serif';
    const wdt = Math.min(W - 80, ctx.measureText(G.message).width + 44);
    panel(W / 2 - wdt / 2, 152, wdt, 42, 0.8);
    hudText(G.message, W / 2, 180, 19, '#fff3d6', 'center');
  }
}

function drawRadar() {
  const cx = W - 112, cy = H - 112, r = 86, range = 6500;
  ctx.fillStyle = 'rgba(4,22,38,0.78)';
  ctx.strokeStyle = 'rgba(130,210,255,0.5)';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = 'rgba(130,210,255,0.22)';
  for (const rr of [r * 0.45, r * 0.75]) { ctx.beginPath(); ctx.arc(cx, cy, rr, 0, TAU); ctx.stroke(); }
  hudText('N', cx, cy - r + 16, 14, '#ffd98a', 'center', true);
  const plot = (x, z) => {
    let dx = (x - P.x) / range * r, dz = (z - P.z) / range * r;
    const d = Math.hypot(dx, dz);
    if (d > r - 8) { dx *= (r - 8) / d; dz *= (r - 8) / d; }
    return [cx + dx, cy - dz];
  };
  // Runway tick.
  const [rx, ry] = plot(RUNWAY.x, RUNWAY.z);
  ctx.fillStyle = '#7dffb0';
  ctx.fillRect(rx - 3, ry - 10, 6, 20);
  for (const t of targets) {
    const [tx, ty] = plot(t.x, t.z);
    ctx.fillStyle = t.done ? '#57d9a3' : '#ffb347';
    ctx.beginPath(); ctx.arc(tx, ty, t.done ? 4 : 6, 0, TAU); ctx.fill();
    if (!t.done && (G.time % 1.2) < 0.6) {
      ctx.strokeStyle = 'rgba(255,179,71,0.8)';
      ctx.beginPath(); ctx.arc(tx, ty, 11, 0, TAU); ctx.stroke();
    }
  }
  // Own ship triangle rotated to heading.
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(P.heading);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -11); ctx.lineTo(7, 8); ctx.lineTo(0, 4); ctx.lineTo(-7, 8);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

function drawTargetArrow(goal, t) {
  // Edge arrow pointing toward the objective when it is off-centre.
  const bearing = Math.atan2(goal.x - P.x, goal.z - P.z);
  const rel = wrapAngle(bearing - P.heading);
  const dist = dist2d(P.x, P.z, goal.x, goal.z);
  if (Math.abs(rel) < 0.16 && dist < 2600) return; // already in front of us
  const ax = W / 2 + Math.sin(rel) * 330;
  const ay = 190 + (1 - Math.cos(rel)) * 60;
  ctx.save();
  ctx.translate(ax, ay);
  ctx.rotate(rel);
  ctx.fillStyle = t ? 'rgba(255,179,71,0.95)' : 'rgba(125,255,176,0.95)';
  ctx.beginPath();
  ctx.moveTo(0, -20); ctx.lineTo(13, 12); ctx.lineTo(0, 4); ctx.lineTo(-13, 12);
  ctx.closePath(); ctx.fill();
  ctx.restore();
  hudText((dist >= 1000 ? (dist / 1000).toFixed(1) + ' km' : Math.round(dist) + ' m'),
    ax, ay + 40, 15, '#fff3d6', 'center', true);
}

/* ---------------- screens ------------------------------------------------ */
function dim(alpha) { ctx.fillStyle = 'rgba(2,10,22,' + alpha + ')'; ctx.fillRect(0, 0, W, H); }

function drawTitle() {
  dim(0.34);
  panel(W / 2 - 430, 92, 860, 600, 0.82);
  hudText('AURORA RESCUE', W / 2, 176, 64, '#ffffff', 'center', true);
  hudText('P O L A R   N I G H T   A I R L I F T', W / 2, 214, 22, '#7dffc8', 'center', true);
  hudText('Stranded research teams are lighting beacons on the fjord ice.', W / 2, 262, 20, '#eaf6ff', 'center');
  hudText('Find each orange flare, drop a supply crate into the ring,', W / 2, 292, 20, '#eaf6ff', 'center');
  hudText('then land on the frozen-lake runway to refuel for the next sortie.', W / 2, 322, 20, '#eaf6ff', 'center');
  const lines = [
    ['← →  or  A / D', 'bank & turn        (mouse also steers)'],
    ['↑ / ↓', 'push / pull the nose — mind the stall'],
    ['W / S  or  wheel', 'throttle up / down'],
    ['SPACE  or  click', 'drop the supply crate'],
    ['P pause · M mute · R restart', ''],
  ];
  let y = 378;
  for (const [key, what] of lines) {
    hudText(key, W / 2 - 330, y, 19, '#ffd98a', 'left', true);
    hudText(what, W / 2 - 30, y, 19, '#cfeaff', 'left');
    y += 36;
  }
  hudText('Land heading 360, under 108 kt, gentle sink. Three sorties, rising wind.', W / 2, y + 14, 18, '#ffb347', 'center', true);
  const pulse = 0.72 + 0.28 * Math.sin(G.time * 3.4);
  ctx.globalAlpha = pulse;
  hudText('Press ENTER or click to take off', W / 2, 652, 26, '#7dffb0', 'center', true);
  ctx.globalAlpha = 1;
  if (G.best > 0) hudText('Best score: ' + G.best.toLocaleString('en-US'), W / 2, 682, 16, '#a9cdea', 'center');
}

function drawPaused() {
  dim(0.45);
  panel(W / 2 - 300, 250, 600, 290, 0.88);
  hudText('PAUSED', W / 2, 330, 46, '#ffffff', 'center', true);
  hudText('The aurora waits for no one — but it will wait for you.', W / 2, 372, 18, '#cfeaff', 'center');
  hudText('←→/A,D bank · ↑↓ pitch · W/S throttle', W / 2, 424, 18, '#ffd98a', 'center');
  hudText('SPACE drop crate · land heading 360 on the ice runway', W / 2, 452, 18, '#ffd98a', 'center');
  hudText('Press P to resume', W / 2, 502, 21, '#7dffb0', 'center', true);
}

function drawLanded() {
  dim(0.3);
  panel(W / 2 - 380, 190, 760, 400, 0.88);
  hudText('SAFE ON THE ICE', W / 2, 272, 44, '#7dffb0', 'center', true);
  hudText(SORTIES[G.sortie].name + ' complete.', W / 2, 316, 21, '#eaf6ff', 'center');
  hudText('Crates delivered: ' + G.cratesHit + ' / ' + G.cratesDropped + ' dropped', W / 2, 368, 20, '#cfeaff', 'center');
  hudText('Fuel remaining: ' + Math.round(P.fuel) + '%   ·   Hull: ' + Math.round(P.hull) + '%', W / 2, 402, 20, '#cfeaff', 'center');
  hudText('SCORE  ' + G.score.toLocaleString('en-US'), W / 2, 456, 32, '#ffd98a', 'center', true);
  if (G.sortie < SORTIES.length - 1) {
    hudText('Next: ' + SORTIES[G.sortie + 1].name, W / 2, 502, 19, '#ffb347', 'center', true);
    hudText(SORTIES[G.sortie + 1].brief, W / 2, 532, 17, '#a9cdea', 'center');
    hudText('Press ENTER to fly the next sortie', W / 2, 570, 21, '#7dffb0', 'center', true);
  }
}

function drawDebrief() {
  dim(0.34);
  panel(W / 2 - 410, 150, 820, 500, 0.9);
  hudText('ALL TEAMS SUPPLIED', W / 2, 238, 48, '#7dffb0', 'center', true);
  hudText('Every beacon answered. The station kettle is on, pilot.', W / 2, 282, 20, '#eaf6ff', 'center');
  hudText('Crates on target: ' + G.cratesHit + ' of ' + G.cratesDropped + ' dropped', W / 2, 348, 21, '#cfeaff', 'center');
  hudText('Final hull: ' + Math.round(Math.max(0, P.hull)) + '%', W / 2, 384, 21, '#cfeaff', 'center');
  hudText('FINAL SCORE', W / 2, 452, 18, '#8fd0ff', 'center', true);
  hudText(G.score.toLocaleString('en-US'), W / 2, 510, 58, '#ffd98a', 'center', true);
  hudText('Best: ' + Math.max(G.best, G.score).toLocaleString('en-US'), W / 2, 550, 19, '#a9cdea', 'center');
  hudText('Press ENTER to fly the polar night again', W / 2, 608, 22, '#7dffb0', 'center', true);
}

function drawCrashed() {
  dim(0.42);
  panel(W / 2 - 380, 200, 760, 380, 0.9);
  hudText('DOWN ON THE ICE', W / 2, 284, 46, '#ff8a7a', 'center', true);
  hudText(G.crashReason || 'The polar night wins this round.', W / 2, 330, 20, '#eaf6ff', 'center');
  hudText('Crates delivered: ' + G.cratesHit + '   ·   Score: ' + G.score.toLocaleString('en-US'), W / 2, 392, 20, '#cfeaff', 'center');
  hudText('Best: ' + Math.max(G.best, G.score).toLocaleString('en-US'), W / 2, 428, 18, '#a9cdea', 'center');
  hudText('Slow is smooth: under 108 kt, wings level, gentle sink.', W / 2, 478, 18, '#ffb347', 'center');
  hudText('Press ENTER to try again', W / 2, 536, 22, '#7dffb0', 'center', true);
}

function render() {
  ctx.save();
  if (G.shake > 0) ctx.translate((rnd() - 0.5) * G.shake * 10, (rnd() - 0.5) * G.shake * 8);
  drawSky();
  const cam = camera();
  drawTerrain(cam);
  drawTargets(cam);
  drawSnowfall();
  drawPlane();
  ctx.restore();
  if (G.mode === 'title') drawTitle();
  else {
    drawHUD();
    if (G.mode === 'paused') drawPaused();
    else if (G.mode === 'landed') drawLanded();
    else if (G.mode === 'debrief') drawDebrief();
    else if (G.mode === 'crashed') drawCrashed();
  }
}

/* ---------------- deterministic screenshot scenes ------------------------
   ?shot=flight|title|drop|end&seed=7 poses the real game for screenshots:
   the same renderer, the same HUD, a fixed scenic state, physics frozen. */
function poseShot(name) {
  G.shotFreeze = true;
  G.time = 14.6;
  if (name === 'title') {
    targets = beaconPositions(0);
    P.x = -160; P.z = -1900; P.alt = 380; P.heading = 0.06; P.speed = 122;
    P.roll = -0.16; P.pitch = 0.03; P.throttle = 0.68; P.fuel = 96; P.hull = 100;
    G.mode = 'title';
  } else if (name === 'drop') {
    targets = beaconPositions(1);
    G.sortie = 1; G.score = 1250; G.cratesDropped = 2; G.cratesHit = 1;
    const t = targets[0];
    P.x = t.x - 330; P.z = t.z - 700; P.alt = 265; P.heading = 0.42; P.speed = 104;
    P.roll = 0.24; P.pitch = -0.02; P.throttle = 0.55; P.fuel = 71; P.hull = 92;
    crate = { x: t.x - 95, z: t.z - 235, alt: 205, vx: 4, vz: 22, vy: -10, spin: 2.2 };
    windNow = { dir: Math.PI / 2, speed: 9 };
    G.mode = 'flying';
    say('Crate away — drifting with the crosswind…', 99);
  } else if (name === 'end') {
    targets = beaconPositions(2).map((t) => ({ ...t, done: true }));
    G.sortie = 2; G.score = 4850; G.best = 4850; G.cratesDropped = 10; G.cratesHit = 9;
    P.x = 0; P.z = -120; P.alt = 130; P.heading = 0; P.speed = 92;
    P.roll = 0.05; P.pitch = 0.02; P.throttle = 0.4; P.fuel = 34; P.hull = 88;
    G.mode = 'debrief';
  } else { // flight — the cover: aurora, ice runway ahead, beacon beyond
    targets = beaconPositions(0);
    G.sortie = 0; G.score = 0; G.cratesDropped = 0; G.cratesHit = 0;
    P.x = -430; P.z = -2050; P.alt = 330; P.heading = 0.1; P.speed = 124;
    P.roll = -0.18; P.pitch = 0.04; P.throttle = 0.72; P.fuel = 96; P.hull = 100;
    windNow = { dir: Math.PI / 2, speed: 5 };
    G.mode = 'flying';
    say('Ice runway ahead — rescue beacon beyond, under the aurora.', 99);
  }
  render();
}

/* ---------------- main loop ---------------------------------------------- */
targets = beaconPositions(0);
P.x = -160; P.z = -1900; P.alt = 380; P.heading = 0.06; P.speed = 122; P.roll = -0.16;
let last = performance.now();
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  if (!G.shotFreeze) update(dt);
  render();
  requestAnimationFrame(frame);
}
if (SHOT) poseShot(SHOT);
requestAnimationFrame(frame);
