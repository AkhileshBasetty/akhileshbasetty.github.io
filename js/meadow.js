/*
 * Meadow: an interactive grass strip along the bottom of the hero, tended by a
 * small robot arm. Hover to brush the grass; click/tap to have the arm plant a flower.
 * Plain canvas + requestAnimationFrame, no dependencies.
 *
 * Tweak the CONFIG block below. Meadow height lives in CSS (--meadow-h in index.html).
 */
(() => {
  'use strict';

  const CONFIG = {
    seed: 7,                     // change for a different (but stable) grass layout

    // Grass
    grassDensity: 0.34,          // blades per CSS pixel of width (desktop)
    grassDensityMobile: 0.17,    // blades per CSS pixel on small screens
    mobileBreakpoint: 620,       // px; at or below this width, use mobile density
    maxBlades: 900,
    frontLayerShare: 0.42,       // fraction of blades drawn in front of the arm/flowers
    backHeight: [0.30, 0.68],    // back-layer blade height, as a fraction of meadow height
    frontHeight: [0.16, 0.40],   // front-layer blade height
    bladeWidth: [2.4, 4.6],      // px at the base
    stiffness: 42,               // spring constant: higher = snappier spring-back
    damping: 4.2,                // lower = more wobble

    // Wind
    windStrength: 1.0,           // master multiplier for breeze and gusts
    breeze: 0.07,                // steady lean in radians
    gustEvery: [3.5, 8],         // seconds between gusts
    gustStrength: [0.14, 0.32],  // radians
    gustSpeed: [260, 480],       // px/s travelling across the meadow
    gustWidth: [160, 340],       // px

    // Cursor brushing
    cursorRadius: 90,            // px
    cursorPush: 22,              // force from simply hovering
    cursorSpeedBoost: 0.016,     // extra force per px/s of cursor speed

    // Growth on load
    growDuration: 1.3,           // seconds per blade
    growStagger: 1.1,            // seconds spread from the arm outward

    // Robot arm
    arm: {
      side: 'right',             // 'right' or 'left' corner of the content column
      links: [0.60, 0.50, 0.30], // link lengths as fractions of meadow height
      scale: 1.0,                // overall arm size multiplier
      speed: 560,                // px/s when reaching
      maxQueue: 6,               // queued plant requests
    },

    // Flowers
    maxFlowers: 40,
    flowerColorsLight: ['#c9785f', '#d6a73a', '#a77aa6', '#7f9cc0', '#d98f9b'],
    flowerColorsDark:  ['#e3967d', '#e9c45f', '#c79cc6', '#9fbadc', '#eaa9b3'],

    // Palette blending (colors themselves come from the site's CSS variables)
    backFade:  { light: 0.42, dark: 0.55 },  // how much back grass blends into the page background
    frontFade: { light: 0.10, dark: 0.36 },

    // Night (dark mode)
    nightLight: { radius: 140, intensity: 0.6, color: '255, 226, 160' },
    fireflies: 7,
  };

  const canvas = document.querySelector('canvas.meadow');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');

  const mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const mqDark = window.matchMedia('(prefers-color-scheme: dark)');
  let reduced = mqReduce.matches;

  const TONES = 4;
  let W = 0, H = 0, DPR = 1, ground = 0, S = 1;
  let time = 0;
  let blades = [];
  let buckets = [];
  let flowers = [];
  let seeds = [];
  let puffs = [];
  let gusts = [];
  let nextGust = 2;
  let fireflies = [];
  const P = {};               // palette
  const pointer = { x: 0, y: 0, vx: 0, active: false, t: 0, type: 'mouse' };
  const light = { x: 0, y: 0, amt: 0 };

  // ---------- utils ----------
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const easeInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeOut = t => 1 - Math.pow(1 - t, 3);
  const easeOutBack = t => { const c = 1.5; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
  const rand01 = () => Math.random();
  const range = (r, f = Math.random) => lerp(r[0], r[1], f());

  function mulberry32(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function parseColor(str) {
    str = (str || '').trim();
    if (str[0] === '#') {
      let h = str.slice(1);
      if (h.length === 3) h = h.split('').map(c => c + c).join('');
      const n = parseInt(h.slice(0, 6), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = str.match(/[\d.]+/g);
    return m ? [+m[0], +m[1], +m[2]] : [128, 128, 128];
  }
  const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const rgb = c => `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;

  // ---------- palette ----------
  function readPalette() {
    const cs = getComputedStyle(document.documentElement);
    const v = n => parseColor(cs.getPropertyValue(n));
    const paper = v('--paper'), ink = v('--ink'), inkSoft = v('--ink-soft');
    const accent = v('--accent'), topo = v('--topo'), signal = v('--signal');
    const dark = mqDark.matches;
    P.dark = dark;
    P.grass = [];
    for (let layer = 0; layer < 2; layer++) {
      const fade = layer === 0 ? CONFIG.backFade : CONFIG.frontFade;
      for (let j = 0; j < TONES; j++) {
        const base = mix(topo, accent, j / (TONES - 1));
        P.grass.push(rgb(mix(base, paper, dark ? fade.dark : fade.light)));
      }
    }
    P.stem = rgb(mix(accent, paper, dark ? 0.3 : 0.08));
    P.leaf = rgb(mix(topo, paper, dark ? 0.35 : 0.15));
    P.arm = rgb(mix(inkSoft, ink, dark ? 0.25 : 0.45));
    P.paper = rgb(paper);
    P.accent = rgb(accent);
    P.signal = rgb(signal);
    P.flowers = dark ? CONFIG.flowerColorsDark : CONFIG.flowerColorsLight;
    P.center = dark ? '#f1d784' : '#6b4f2a';
    P.seed = dark ? '#cfa86e' : '#7a5a34';
  }

  // ---------- grass ----------
  function buildBlades() {
    const rnd = mulberry32(CONFIG.seed);
    const small = W <= CONFIG.mobileBreakpoint;
    const n = Math.min(CONFIG.maxBlades, Math.round(W * (small ? CONFIG.grassDensityMobile : CONFIG.grassDensity)));
    const maxDist = Math.max(arm.base.x, W - arm.base.x) || 1;
    blades = [];
    buckets = Array.from({ length: TONES * 2 }, () => []);
    for (let i = 0; i < n; i++) {
      const layer = rnd() < CONFIG.frontLayerShare ? 1 : 0;
      const x = ((i + rnd()) / n) * (W + 20) - 10;
      const hr = layer ? CONFIG.frontHeight : CONFIG.backHeight;
      const h = H * lerp(hr[0], hr[1], Math.pow(rnd(), 1.3));
      const b = {
        x, h, layer,
        w: range(CONFIG.bladeWidth, rnd) * (small ? 0.9 : 1),
        tone: Math.floor(rnd() * TONES),
        lean: (rnd() - 0.5) * 0.32,
        phase: rnd() * Math.PI * 2,
        k: CONFIG.stiffness * lerp(0.75, 1.25, rnd()) * clamp((H * 0.45) / h, 0.6, 1.6),
        bend: 0, vel: 0, grow: 0,
        delay: CONFIG.growStagger * (0.75 * Math.abs(x - arm.base.x) / maxDist + 0.25 * rnd()),
      };
      b.bend = b.lean;
      blades.push(b);
      buckets[layer * TONES + b.tone].push(b);
    }
  }

  function windAt(x, phase) {
    const ws = CONFIG.windStrength;
    let w = CONFIG.breeze * ws * (0.55 + 0.45 * Math.sin(time * 0.9 + x * 0.012 + phase * 0.3));
    w += 0.03 * ws * Math.sin(time * 2.3 + phase);
    for (let i = 0; i < gusts.length; i++) {
      const g = gusts[i];
      const d = (x - g.x) / g.w;
      if (d > -3 && d < 3) w += g.s * ws * Math.exp(-d * d);
    }
    return w;
  }

  function updateGusts(dt) {
    nextGust -= dt;
    if (nextGust <= 0) {
      const w = range(CONFIG.gustWidth);
      gusts.push({ x: -w * 2, w, s: range(CONFIG.gustStrength), v: range(CONFIG.gustSpeed) });
      nextGust = range(CONFIG.gustEvery);
    }
    for (let i = gusts.length - 1; i >= 0; i--) {
      gusts[i].x += gusts[i].v * dt;
      if (gusts[i].x > W + gusts[i].w * 3) gusts.splice(i, 1);
    }
  }

  // Shared spring step for blades and flower stems.
  function stepSpring(o, dt, k, windScale, tipY) {
    const target = o.lean + windAt(o.x, o.phase) * windScale;
    let f = -k * (o.bend - target) - CONFIG.damping * o.vel;
    if (pointer.active) {
      const dx = o.x - pointer.x;
      const R = CONFIG.cursorRadius * (pointer.type === 'touch' ? 1.3 : 1);
      if (dx > -R && dx < R) {
        const vf = clamp((pointer.y - (tipY - 24)) / 40, 0, 1);
        if (vf > 0) {
          const fall = 1 - Math.abs(dx) / R;
          const fall2 = fall * fall;
          f += (Math.sign(dx) * CONFIG.cursorPush + pointer.vx * CONFIG.cursorSpeedBoost) * fall2 * vf;
        }
      }
    }
    o.vel += f * dt;
    o.bend = clamp(o.bend + o.vel * dt, -1.25, 1.25);
  }

  function updateBlades(dt) {
    for (let i = 0; i < blades.length; i++) {
      const b = blades[i];
      if (b.grow < 1) b.grow = easeOutBack(clamp((time - b.delay) / CONFIG.growDuration, 0, 1));
      stepSpring(b, dt, b.k, (b.h / H) * 1.7, ground - b.h * b.grow);
    }
  }

  // Trace a tapered, curving blade into the current path.
  const SEGS = 5;
  const LX = new Float32Array(SEGS + 1), LY = new Float32Array(SEGS + 1);
  const RX = new Float32Array(SEGS + 1), RY = new Float32Array(SEGS + 1);
  function traceBlade(x0, y0, len, bend, width) {
    const seg = len / SEGS;
    let x = x0, y = y0;
    for (let i = 0; i <= SEGS; i++) {
      const s = i / SEGS;
      const a = bend * Math.pow(s, 1.2) * 1.15;
      const hw = width * 0.5 * Math.pow(1 - s, 0.85);
      const nx = Math.cos(a), ny = Math.sin(a);
      LX[i] = x - nx * hw; LY[i] = y - ny * hw;
      RX[i] = x + nx * hw; RY[i] = y + ny * hw;
      const am = bend * Math.pow((i + 0.5) / SEGS, 1.2) * 1.15;
      x += Math.sin(am) * seg; y -= Math.cos(am) * seg;
    }
    ctx.moveTo(LX[0], LY[0]);
    for (let i = 1; i <= SEGS; i++) ctx.lineTo(LX[i], LY[i]);
    for (let i = SEGS - 1; i >= 0; i--) ctx.lineTo(RX[i], RY[i]);
    ctx.closePath();
  }

  function drawGrass(layer) {
    for (let j = 0; j < TONES; j++) {
      const list = buckets[layer * TONES + j];
      if (!list.length) continue;
      ctx.beginPath();
      for (let i = 0; i < list.length; i++) {
        const b = list[i];
        const len = b.h * b.grow;
        if (len > 0.5) traceBlade(b.x, ground + 2, len, b.bend, b.w);
      }
      ctx.fillStyle = P.grass[layer * TONES + j];
      ctx.fill();
    }
  }

  // ---------- flowers ----------
  function addFlower(x, h, instant) {
    if (flowers.length >= CONFIG.maxFlowers) flowers.shift();
    flowers.push({
      fx: x / W, x, h,
      type: Math.floor(Math.random() * 3),
      colorIdx: Math.floor(Math.random() * 5),
      size: lerp(5.5, 8, Math.random()) * Math.max(0.8, S),
      petals: 5 + Math.floor(Math.random() * 4),
      lean: (Math.random() - 0.5) * 0.2,
      phase: Math.random() * 6.28,
      bend: 0, vel: 0,
      t0: instant ? -1e9 : time,
      grow: instant ? 1 : 0, bloom: instant ? 1 : 0,
    });
  }

  function updateFlowers(dt) {
    for (const f of flowers) {
      const age = time - f.t0;
      f.grow = easeOut(clamp(age / 0.9, 0, 1));
      f.bloom = easeOutBack(clamp((age - 0.55) / 0.7, 0, 1));
      stepSpring(f, dt, 30, 0.6 * (f.h / H) * 1.7, ground - f.h * f.grow);
    }
  }

  function drawFlower(f) {
    const len = f.h * f.grow;
    if (len < 1) return;
    // stem: walk the same curve as a blade, stroke it
    const seg = len / SEGS;
    let x = f.x, y = ground + 2, a = 0;
    ctx.beginPath();
    ctx.moveTo(x, y);
    let lx = 0, ly = 0, la = 0;
    for (let i = 0; i < SEGS; i++) {
      a = f.bend * Math.pow((i + 0.5) / SEGS, 1.2) * 1.15;
      x += Math.sin(a) * seg; y -= Math.cos(a) * seg;
      ctx.lineTo(x, y);
      if (i === 1) { lx = x; ly = y; la = a; }
    }
    ctx.strokeStyle = P.stem;
    ctx.lineWidth = 1.6 * Math.max(0.8, S);
    ctx.lineCap = 'round';
    ctx.stroke();
    // leaf
    if (f.grow > 0.5) {
      const ls = (f.grow - 0.5) * 2;
      ctx.beginPath();
      ctx.ellipse(lx + Math.cos(la) * 4 * ls, ly + Math.sin(la) * 4 * ls, 5 * ls * S + 1, 2 * ls * S + 0.5, la + 0.6, 0, Math.PI * 2);
      ctx.fillStyle = P.leaf;
      ctx.fill();
    }
    if (f.bloom <= 0) return;
    const r = f.size * f.bloom;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    ctx.fillStyle = P.flowers[f.colorIdx % P.flowers.length];
    if (f.type === 0) {            // daisy
      for (let i = 0; i < f.petals + 2; i++) {
        const t = (i / (f.petals + 2)) * Math.PI * 2;
        ctx.beginPath();
        ctx.ellipse(Math.sin(t) * r * 0.75, -Math.cos(t) * r * 0.75, r * 0.32, r * 0.7, t, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath(); ctx.arc(0, 0, r * 0.38, 0, Math.PI * 2);
      ctx.fillStyle = P.center; ctx.fill();
    } else if (f.type === 1) {     // tulip
      ctx.beginPath(); ctx.ellipse(-r * 0.36, -r * 0.55, r * 0.42, r * 0.78, -0.3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(r * 0.36, -r * 0.55, r * 0.42, r * 0.78, 0.3, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 0.85;
      ctx.beginPath(); ctx.ellipse(0, -r * 0.7, r * 0.4, r * 0.85, 0, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    } else {                       // round five-petal
      for (let i = 0; i < 5; i++) {
        const t = (i / 5) * Math.PI * 2;
        ctx.beginPath(); ctx.arc(Math.sin(t) * r * 0.55, -Math.cos(t) * r * 0.55, r * 0.48, 0, Math.PI * 2); ctx.fill();
      }
      ctx.beginPath(); ctx.arc(0, 0, r * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = P.center; ctx.fill();
    }
    ctx.restore();
  }

  // ---------- robot arm ----------
  const arm = {
    base: { x: 0, y: 0 }, L: [], total: 0,
    joints: [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }],
    target: { x: 0, y: 0 }, rest: { x: 0, y: 0 },
    seq: [], seg: null, tasks: [],
    grip: 0.35, gripTarget: 0.35, holding: false, booted: false,
  };

  function contentEdge() {
    const wrapW = Math.min(W, 1000);
    const pad = W <= CONFIG.mobileBreakpoint ? 16 : 24;
    return CONFIG.arm.side === 'right' ? (W + wrapW) / 2 - pad : (W - wrapW) / 2 + pad;
  }

  function layoutArm() {
    const m = CONFIG.arm.side === 'right' ? 1 : -1;
    arm.L = CONFIG.arm.links.map(f => f * H * CONFIG.arm.scale);
    arm.total = arm.L.reduce((a, b) => a + b, 0);
    const edge = contentEdge();
    arm.base.x = m > 0 ? Math.min(W - 28 * S, edge - 14 * S) : Math.max(28 * S, edge + 14 * S);
    arm.base.y = ground - 13 * S;
    const dirs = [[-0.18 * m, -0.98], [-0.97 * m, -0.24], [-0.5 * m, 0.87]];
    arm.joints[0].x = arm.base.x; arm.joints[0].y = arm.base.y;
    for (let i = 0; i < 3; i++) {
      const d = Math.hypot(dirs[i][0], dirs[i][1]);
      arm.joints[i + 1].x = arm.joints[i].x + (dirs[i][0] / d) * arm.L[i];
      arm.joints[i + 1].y = arm.joints[i].y + (dirs[i][1] / d) * arm.L[i];
    }
    arm.rest.x = arm.joints[3].x; arm.rest.y = arm.joints[3].y;
    arm.seq = []; arm.seg = null; arm.holding = false;
    if (!arm.booted && !reduced) {
      // start folded down; the idle follow unfolds it on load
      arm.target.x = arm.base.x - 30 * S * m; arm.target.y = ground - 8 * S;
      solveIK(arm.target, 20);
    } else {
      arm.target.x = arm.rest.x; arm.target.y = arm.rest.y;
    }
    arm.booted = true;
  }

  // FABRIK with warm start, an "elbow-up" bias, and ground/ceiling limits.
  function solveIK(t, iters = 8) {
    const J = arm.joints, L = arm.L, b = arm.base;
    J[1].y -= 1.2 * S; J[2].y -= 0.8 * S;     // pole bias keeps the elbows up
    const dx = t.x - b.x, dy = t.y - b.y, d = Math.hypot(dx, dy);
    if (d >= arm.total) {
      J[0].x = b.x; J[0].y = b.y;
      for (let i = 1; i < 4; i++) {
        J[i].x = J[i - 1].x + (dx / d) * L[i - 1];
        J[i].y = J[i - 1].y + (dy / d) * L[i - 1];
      }
      return;
    }
    const floor = ground - 3 * S;
    for (let k = 0; k < iters; k++) {
      J[3].x = t.x; J[3].y = t.y;
      for (let i = 2; i >= 0; i--) {
        const ex = J[i].x - J[i + 1].x, ey = J[i].y - J[i + 1].y, el = Math.hypot(ex, ey) || 1;
        J[i].x = J[i + 1].x + (ex / el) * L[i]; J[i].y = J[i + 1].y + (ey / el) * L[i];
      }
      J[0].x = b.x; J[0].y = b.y;
      for (let i = 1; i < 4; i++) {
        const ex = J[i].x - J[i - 1].x, ey = J[i].y - J[i - 1].y, el = Math.hypot(ex, ey) || 1;
        J[i].x = J[i - 1].x + (ex / el) * L[i - 1]; J[i].y = J[i - 1].y + (ey / el) * L[i - 1];
        J[i].y = clamp(J[i].y, 3, floor);
      }
    }
  }

  function restPoint() {
    return { x: arm.rest.x + Math.sin(time * 0.7) * 3 * S, y: arm.rest.y + Math.sin(time * 1.1) * 4 * S };
  }

  function buildTask(task) {
    const gx = task.x, gy = ground - 6 * S, b = arm.base;
    const dist = Math.hypot(gx - b.x, gy - b.y);
    const ret = { type: 'move', toFn: restPoint, dur: 0.9, interruptible: true, onStart: () => { arm.gripTarget = 0.35; } };
    const grab = () => { arm.holding = true; arm.gripTarget = 0.12; };
    if (dist <= arm.total * 0.94) {
      const above = { x: gx, y: gy - 30 * S };
      const travel = Math.hypot(above.x - arm.target.x, above.y - arm.target.y);
      arm.seq = [
        { type: 'move', to: above, dur: clamp(travel / CONFIG.arm.speed, 0.45, 1.1), arc: 22 * S, onStart: grab },
        { type: 'move', to: { x: gx, y: gy }, dur: 0.32 },
        { type: 'wait', dur: 0.18, onEnd: () => {
          arm.holding = false; arm.gripTarget = 1;
          addFlower(gx, task.h); puff(gx, ground - 4 * S);
        } },
        { type: 'move', to: { x: gx, y: gy - 38 * S }, dur: 0.35 },
        ret,
      ];
    } else {
      // Out of reach: wind up, flick, and toss the seed.
      const dx = Math.sign(gx - b.x) || -1;
      const wu = norm(-dx * 0.25, -1), fl = norm(dx, -0.55);
      arm.seq = [
        { type: 'move', to: { x: b.x + wu.x * arm.total * 0.72, y: b.y + wu.y * arm.total * 0.72 }, dur: 0.55, onStart: grab },
        { type: 'move', to: { x: b.x + fl.x * arm.total * 1.2, y: b.y + fl.y * arm.total * 1.2 }, dur: 0.2, ease: easeOut, onEnd: () => {
          arm.holding = false; arm.gripTarget = 1;
          throwSeed(arm.joints[3].x, arm.joints[3].y, gx, task.h);
        } },
        { type: 'wait', dur: 0.3 },
        ret,
      ];
    }
  }
  const norm = (x, y) => { const d = Math.hypot(x, y) || 1; return { x: x / d, y: y / d }; };

  function updateArm(dt) {
    if (arm.seg && arm.seg.interruptible && arm.tasks.length) arm.seg = null;
    if (!arm.seg) {
      if (!arm.seq.length && arm.tasks.length) buildTask(arm.tasks.shift());
      if (arm.seq.length) {
        const s = arm.seq.shift();
        s.t = 0; s.from = { x: arm.target.x, y: arm.target.y };
        if (s.toFn) s.to = s.toFn();
        if (s.onStart) s.onStart();
        arm.seg = s;
      }
    }
    const s = arm.seg;
    if (s) {
      s.t += dt;
      const p = Math.min(1, s.t / s.dur);
      if (s.type === 'move') {
        const e = (s.ease || easeInOut)(p);
        arm.target.x = lerp(s.from.x, s.to.x, e);
        arm.target.y = lerp(s.from.y, s.to.y, e) - (s.arc || 0) * Math.sin(Math.PI * e);
      }
      if (p >= 1) { arm.seg = null; if (s.onEnd) s.onEnd(); }
    } else {
      const r = restPoint(), k = 1 - Math.exp(-dt * 2.6);
      arm.target.x += (r.x - arm.target.x) * k;
      arm.target.y += (r.y - arm.target.y) * k;
    }
    arm.target.y = Math.min(arm.target.y, ground - 5 * S);
    arm.grip += (arm.gripTarget - arm.grip) * (1 - Math.exp(-dt * 12));
    solveIK(arm.target);
  }

  function drawArm() {
    const J = arm.joints, c = P.arm, b = arm.base;
    // pedestal
    ctx.fillStyle = c;
    ctx.beginPath();
    ctx.moveTo(b.x - 15 * S, ground + 1);
    ctx.lineTo(b.x + 15 * S, ground + 1);
    ctx.lineTo(b.x + 8 * S, b.y);
    ctx.lineTo(b.x - 8 * S, b.y);
    ctx.closePath();
    ctx.fill();
    // links
    ctx.strokeStyle = c;
    ctx.lineCap = 'round';
    const widths = [7, 5.5, 4];
    for (let i = 0; i < 3; i++) {
      ctx.lineWidth = widths[i] * S;
      ctx.beginPath(); ctx.moveTo(J[i].x, J[i].y); ctx.lineTo(J[i + 1].x, J[i + 1].y); ctx.stroke();
    }
    // gripper
    const ex = J[3].x, ey = J[3].y;
    const a = Math.atan2(ey - J[2].y, ex - J[2].x);
    const spread = 0.18 + 0.45 * arm.grip, len = 8 * S;
    ctx.lineWidth = 2 * S;
    for (const sgn of [-1, 1]) {
      const pa = a + sgn * spread;
      const px = ex + Math.cos(pa) * len, py = ey + Math.sin(pa) * len;
      ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(px, py);
      ctx.lineTo(px + Math.cos(a - sgn * 0.9) * 3 * S, py + Math.sin(a - sgn * 0.9) * 3 * S);
      ctx.stroke();
    }
    if (arm.holding) {
      ctx.fillStyle = P.seed;
      ctx.beginPath();
      ctx.ellipse(ex + Math.cos(a) * 6 * S, ey + Math.sin(a) * 6 * S, 2.2 * S, 3.2 * S, a, 0, Math.PI * 2);
      ctx.fill();
    }
    // joints
    const jr = [5.5, 4.6, 3.8];
    for (let i = 0; i < 3; i++) {
      ctx.beginPath(); ctx.arc(J[i].x, J[i].y, jr[i] * S, 0, Math.PI * 2);
      ctx.fillStyle = P.paper; ctx.fill();
      ctx.lineWidth = 1.6 * S; ctx.strokeStyle = c; ctx.stroke();
      ctx.beginPath(); ctx.arc(J[i].x, J[i].y, 1.5 * S, 0, Math.PI * 2);
      ctx.fillStyle = P.accent; ctx.fill();
    }
  }

  // ---------- seeds and puffs ----------
  function throwSeed(x, y, tx, h) {
    const T = clamp(Math.abs(tx - x) / 900, 0.4, 1.0), g = 600;
    const ty = ground - 3 * S;
    seeds.push({ x, y, tx, h, g, vx: (tx - x) / T, vy: (ty - y - 0.5 * g * T * T) / T, rot: 0 });
  }

  function updateSeeds(dt) {
    for (let i = seeds.length - 1; i >= 0; i--) {
      const s = seeds[i];
      s.vy += s.g * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.rot += dt * 9;
      if (s.vy > 0 && s.y >= ground - 3 * S) {
        seeds.splice(i, 1);
        addFlower(s.tx, s.h); puff(s.tx, ground - 4 * S);
      }
    }
    for (let i = puffs.length - 1; i >= 0; i--) {
      const p = puffs[i];
      p.life -= dt * 1.8; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 60 * dt;
      if (p.life <= 0) puffs.splice(i, 1);
    }
  }

  function puff(x, y) {
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const sp = lerp(25, 60, Math.random());
      puffs.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1, r: lerp(1, 2.2, Math.random()) * S });
    }
  }

  function drawSeedsAndPuffs() {
    ctx.fillStyle = P.seed;
    for (const s of seeds) {
      ctx.beginPath(); ctx.ellipse(s.x, s.y, 2.2 * S, 3.2 * S, s.rot, 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = P.signal;
    for (const p of puffs) {
      ctx.globalAlpha = Math.max(0, p.life) * 0.8;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // ---------- night ----------
  function buildFireflies() {
    fireflies = [];
    for (let i = 0; i < CONFIG.fireflies; i++) {
      fireflies.push({ bx: Math.random() * W, by: lerp(0.2, 0.6, Math.random()) * H, ph: Math.random() * 6.28, sp: lerp(0.15, 0.35, Math.random()) });
    }
  }

  function drawNight(dt) {
    light.amt += ((pointer.active ? 1 : 0) - light.amt) * (1 - Math.exp(-dt * 4));
    const k = 1 - Math.exp(-dt * 10);
    light.x += (pointer.x - light.x) * k; light.y += (pointer.y - light.y) * k;
    const lc = CONFIG.nightLight.color;
    ctx.save();
    if (light.amt > 0.01) {
      const R = CONFIG.nightLight.radius;
      // light up what's already drawn (grass, flowers, arm)
      ctx.globalCompositeOperation = 'source-atop';
      let g = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, R);
      g.addColorStop(0, `rgba(${lc},${CONFIG.nightLight.intensity * light.amt})`);
      g.addColorStop(1, `rgba(${lc},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(light.x - R, light.y - R, R * 2, R * 2);
      // faint glow in the air
      ctx.globalCompositeOperation = 'lighter';
      g = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, R * 0.55);
      g.addColorStop(0, `rgba(${lc},${0.12 * light.amt})`);
      g.addColorStop(1, `rgba(${lc},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(light.x - R, light.y - R, R * 2, R * 2);
    }
    ctx.globalCompositeOperation = 'lighter';
    for (const f of fireflies) {
      const x = f.bx + Math.sin(time * f.sp + f.ph) * 40;
      const y = f.by + Math.sin(time * f.sp * 1.7 + f.ph * 2) * 14;
      const blink = Math.pow(0.5 + 0.5 * Math.sin(time * 1.6 + f.ph * 3), 3);
      const g = ctx.createRadialGradient(x, y, 0, x, y, 7);
      g.addColorStop(0, `rgba(${lc},${0.7 * blink})`);
      g.addColorStop(1, `rgba(${lc},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - 7, y - 7, 14, 14);
    }
    ctx.restore();
  }

  // ---------- frame ----------
  function draw(dt) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    drawGrass(0);
    for (const f of flowers) drawFlower(f);
    drawArm();
    drawSeedsAndPuffs();
    drawGrass(1);
    if (P.dark && !reduced) drawNight(dt);
  }

  function update(dt) {
    time += dt;
    pointer.vx *= Math.exp(-dt * 6);
    updateGusts(dt);
    updateBlades(dt);
    updateFlowers(dt);
    updateArm(dt);
    updateSeeds(dt);
  }

  function drawStatic() {
    if (!W || !H) return;
    for (const b of blades) { b.grow = 1; b.bend = b.lean + CONFIG.breeze * 0.5 * (b.h / H); }
    for (const f of flowers) { f.grow = 1; f.bloom = 1; f.bend = f.lean; }
    arm.target.x = arm.rest.x; arm.target.y = arm.rest.y;
    arm.holding = false; arm.grip = 0.35;
    solveIK(arm.target, 20);
    draw(0);
  }

  // ---------- loop control ----------
  let raf = 0, last = 0, running = false, onScreen = false;
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    update(dt);
    draw(dt);
  }
  function setRunning() {
    const should = onScreen && !document.hidden && !reduced && W > 0;
    if (should && !running) { running = true; last = performance.now(); raf = requestAnimationFrame(frame); }
    else if (!should && running) { running = false; cancelAnimationFrame(raf); }
  }

  // ---------- sizing ----------
  function resize() {
    const r = canvas.getBoundingClientRect();
    const nw = Math.round(r.width), nh = Math.round(r.height);
    if (!nw || !nh) return;
    const widthChanged = nw !== W, heightChanged = nh !== H;
    W = nw; H = nh; ground = H; S = H / 170;
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    if (widthChanged || heightChanged || !blades.length) {
      const firstBuild = !blades.length;
      layoutArm();
      buildBlades();
      if (!firstBuild) for (const b of blades) b.grow = 1;   // no regrow on resize
      buildFireflies();
      for (const f of flowers) { f.x = f.fx * W; f.h = Math.min(f.h, H * 0.7); }
    }
    if (reduced) drawStatic();
    else if (!running) draw(0);
    setRunning();
  }

  // ---------- input ----------
  function localPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  canvas.addEventListener('pointermove', e => {
    const p = localPos(e);
    if (pointer.active) {
      const dts = Math.max(8, e.timeStamp - pointer.t) / 1000;
      pointer.vx = clamp(pointer.vx * 0.5 + ((p.x - pointer.x) / dts) * 0.5, -3000, 3000);
    } else {
      light.x = p.x; light.y = p.y;
    }
    pointer.x = p.x; pointer.y = p.y; pointer.t = e.timeStamp;
    pointer.type = e.pointerType; pointer.active = true;
  });
  canvas.addEventListener('pointerdown', e => {
    const p = localPos(e);
    if (!pointer.active) { light.x = p.x; light.y = p.y; pointer.vx = 0; }
    pointer.x = p.x; pointer.y = p.y; pointer.t = e.timeStamp;
    pointer.type = e.pointerType; pointer.active = true;
  });
  const release = e => { if (e.type !== 'pointerup' || e.pointerType !== 'mouse') pointer.active = false; };
  canvas.addEventListener('pointerleave', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('pointerup', release);

  canvas.addEventListener('click', e => {
    if (!W) return;
    const p = localPos(e);
    let x = clamp(p.x, 12, W - 12);
    if (Math.abs(x - arm.base.x) < 24 * S) x = arm.base.x + (x < arm.base.x || arm.base.x > W - 40 ? -24 : 24) * S;
    const h = clamp(ground - p.y, H * 0.24, H * 0.68);
    if (reduced) { addFlower(x, h, true); drawStatic(); return; }
    if (arm.tasks.length < CONFIG.arm.maxQueue) arm.tasks.push({ x, h });
  });

  // ---------- environment listeners ----------
  const onReduceChange = () => { reduced = mqReduce.matches; if (reduced) drawStatic(); setRunning(); };
  const onDarkChange = () => {
    readPalette();
    if (!running) (reduced ? drawStatic() : draw(0));
  };
  (mqReduce.addEventListener ? mqReduce.addEventListener('change', onReduceChange) : mqReduce.addListener(onReduceChange));
  (mqDark.addEventListener ? mqDark.addEventListener('change', onDarkChange) : mqDark.addListener(onDarkChange));
  document.addEventListener('visibilitychange', setRunning);

  if ('IntersectionObserver' in window) {
    new IntersectionObserver(entries => { onScreen = entries[0].isIntersecting; setRunning(); }).observe(canvas);
  } else {
    onScreen = true;
  }
  if ('ResizeObserver' in window) new ResizeObserver(resize).observe(canvas);
  else window.addEventListener('resize', resize);

  readPalette();
  resize();
})();
