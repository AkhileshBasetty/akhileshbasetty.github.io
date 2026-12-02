/*
 * Cylindrical photo carousel. Progressive enhancement: upgrades the gallery
 * .filmstrip into a 3D ring (CSS transforms). Without JS the flat strip stays.
 * Drag/flick, click a photo, arrow buttons, or arrow keys to rotate.
 */
(() => {
  'use strict';

  const CONFIG = {
    cardWidth: 230,          // px on desktop
    cardWidthMobile: 0.52,   // fraction of viewport width on small screens (max 210px)
    mobileBreakpoint: 620,
    aspect: 4 / 3,           // card height / width
    gap: 0.18,               // spacing between neighbouring cards, as a fraction of card width
    perspective: 1600,       // px; lower = more dramatic 3D
    autoSpeed: 7,            // idle spin, degrees per second (0 to disable)
    resumeAfter: 3500,       // ms after interaction before the idle spin resumes
    backOpacity: 0.16,       // opacity of cards facing away
  };

  const strip = document.querySelector('.gallery .filmstrip');
  if (!strip || !window.CSS || !CSS.supports('transform-style', 'preserve-3d')) return;
  const imgs = [...strip.querySelectorAll('img')];
  const n = imgs.length;
  if (n < 3) return;
  const step = 360 / n;
  const mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---------- build DOM ----------
  const root = document.createElement('div');
  root.className = 'carousel';
  root.tabIndex = 0;
  root.setAttribute('role', 'region');
  root.setAttribute('aria-roledescription', 'carousel');
  root.setAttribute('aria-label', 'Photos. Use the left and right arrow keys to rotate.');
  const stage = document.createElement('div');
  stage.className = 'carousel-stage';
  const ring = document.createElement('div');
  ring.className = 'carousel-ring';
  const cards = imgs.map((img, i) => {
    const fig = document.createElement('figure');
    fig.className = 'carousel-card';
    img.loading = 'eager';
    img.draggable = false;
    fig.appendChild(img);
    fig.dataset.index = i;
    ring.appendChild(fig);
    return fig;
  });
  stage.appendChild(ring);
  const controls = document.createElement('div');
  controls.className = 'carousel-controls';
  const prev = button('Previous photo', 'M15 6l-6 6 6 6');
  const next = button('Next photo', 'M9 6l6 6-6 6');
  const caption = document.createElement('p');
  caption.className = 'carousel-caption';
  caption.setAttribute('aria-live', 'off');
  controls.append(prev, caption, next);
  root.append(stage, controls);
  strip.replaceWith(root);

  function button(label, d) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    return b;
  }

  // ---------- state ----------
  let W = 0, R = 0;
  let angle = 0, vel = 0, target = null;
  let hovered = false, focused = false, lastInteract = -Infinity;
  let onScreen = false, raf = 0, last = 0, frontIdx = -1;

  const norm = a => ((a % 360) + 540) % 360 - 180;     // to (-180, 180]
  const snap = a => Math.round(a / step) * step;

  function layout() {
    const small = window.innerWidth <= CONFIG.mobileBreakpoint;
    W = small ? Math.min(210, window.innerWidth * CONFIG.cardWidthMobile) : CONFIG.cardWidth;
    R = (W / 2 + W * CONFIG.gap) / Math.tan(Math.PI / n);
    root.style.setProperty('--card-w', W + 'px');
    root.style.setProperty('--card-h', W * CONFIG.aspect + 'px');
    stage.style.perspective = (small ? CONFIG.perspective * 0.65 : CONFIG.perspective) + 'px';
    cards.forEach((c, i) => { c.style.transform = `rotateY(${i * step}deg) translateZ(${R}px)`; });
    render();
  }

  function render() {
    ring.style.transform = `translateZ(${-R}px) rotateY(${angle}deg)`;
    let best = 0, bestCos = -2;
    cards.forEach((c, i) => {
      const cos = Math.cos((norm(i * step + angle) * Math.PI) / 180);
      const t = Math.pow((cos + 1) / 2, 2);
      c.style.opacity = (CONFIG.backOpacity + (1 - CONFIG.backOpacity) * t).toFixed(3);
      if (cos > bestCos) { bestCos = cos; best = i; }
    });
    if (best !== frontIdx) {
      frontIdx = best;
      caption.textContent = imgs[best].alt;
      cards.forEach((c, i) => c.classList.toggle('is-front', i === best));
    }
  }

  // ---------- animation ----------
  const autoplayOn = () =>
    CONFIG.autoSpeed > 0 && !mqReduce.matches && !hovered && !focused &&
    performance.now() - lastInteract > CONFIG.resumeAfter;

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    let active = false;
    if (drag.active) {
      active = true;
    } else if (target !== null) {
      if (mqReduce.matches) { angle = target; vel = 0; target = null; }
      else {
        const acc = (target - angle) * 70 - vel * 15;
        vel += acc * dt;
        angle += vel * dt;
        if (Math.abs(target - angle) < 0.03 && Math.abs(vel) < 0.5) { angle = target; vel = 0; target = null; }
      }
      active = true;
    } else if (autoplayOn()) {
      angle -= CONFIG.autoSpeed * dt;
      active = true;
    }
    render();
    raf = active && onScreen && !document.hidden ? requestAnimationFrame(frame) : 0;
  }

  function kick() {
    if (!raf && onScreen && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); }
  }

  let resumeTimer = 0;
  function interacted(announce) {
    lastInteract = performance.now();
    caption.setAttribute('aria-live', announce ? 'polite' : 'off');
    clearTimeout(resumeTimer);
    resumeTimer = setTimeout(kick, CONFIG.resumeAfter + 50);
  }

  function goTo(a, announce) {
    target = a;
    interacted(announce);
    kick();
  }
  const go = dir => goTo(snap(target ?? angle) - dir * step, true);

  // ---------- input ----------
  prev.addEventListener('click', () => go(-1));
  next.addEventListener('click', () => go(1));
  root.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
  });
  stage.addEventListener('mouseenter', () => { hovered = true; });
  stage.addEventListener('mouseleave', () => { hovered = false; interacted(false); });
  root.addEventListener('focusin', () => { focused = true; });
  root.addEventListener('focusout', e => { if (!root.contains(e.relatedTarget)) { focused = false; interacted(false); } });

  const drag = { active: false, down: false, x0: 0, a0: 0, lx: 0, lt: 0, v: 0, id: null };
  stage.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    Object.assign(drag, { down: true, active: false, x0: e.clientX, a0: angle, lx: e.clientX, lt: e.timeStamp, v: 0, id: e.pointerId });
    target = null; vel = 0;
  });
  stage.addEventListener('pointermove', e => {
    if (!drag.down || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x0;
    if (!drag.active && Math.abs(dx) > 5) {
      drag.active = true;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('dragging');
      kick();
    }
    if (drag.active) {
      const dpp = 180 / (Math.PI * R);           // degrees per pixel at the front of the ring
      angle = drag.a0 + dx * dpp;
      const dts = Math.max(8, e.timeStamp - drag.lt) / 1000;
      drag.v = drag.v * 0.5 + (((e.clientX - drag.lx) * dpp) / dts) * 0.5;
      drag.lx = e.clientX; drag.lt = e.timeStamp;
    }
  });
  const endDrag = e => {
    if (!drag.down || e.pointerId !== drag.id) return;
    drag.down = false;
    if (drag.active) {
      drag.active = false;
      stage.classList.remove('dragging');
      vel = drag.v;
      goTo(snap(angle + drag.v * 0.25), true);   // flick momentum, then settle on a photo
    } else if (e.type === 'pointerup') {
      const card = e.target.closest && e.target.closest('.carousel-card');
      if (card) goTo(angle - norm(+card.dataset.index * step + angle), true);
    }
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  // ---------- environment ----------
  document.addEventListener('visibilitychange', kick);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(es => { onScreen = es[0].isIntersecting; kick(); }).observe(root);
  } else { onScreen = true; }
  window.addEventListener('resize', layout);
  layout();
  kick();
})();
