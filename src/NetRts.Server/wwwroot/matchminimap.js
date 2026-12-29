// The 3D view's minimap: the whole field in a corner of the picture. Rock and valley are painted once a
// map; grub patches, buildings and units as team-colored dots once a tick (when the view has a new
// state); the outline of what the camera sees whenever the camera has moved. Click or drag on it to look
// there; the arrow keys move the camera when it has the keyboard. It respects the Vision choice the same
// way the view does (visibleTo), is gone in the director's cut (CSS: .is-cinema) and folds away (M).
//
// It reads everything from the view (state, map, vision, camera), so the page only has to make it.
import { html, setHtml, playerColors, cssVar } from './util.js';
import { loadText, saveText } from './storage.js';
import { say } from './lore.js';

const FOLD_KEY = 'netrts.minimap';
const FAR = 4;   // map widths: how far a ray that misses the ground (the sky) is taken to reach

/** frame: the match page's map frame (the minimap is put in it). view3d: the View3D. scope: the page's mountScope. */
export function matchMinimap(frame, view3d, { scope }) {
  const root = document.createElement('div');
  root.className = 'minimap';
  setHtml(root, html`
    <div class="minimap-field" tabindex="0" role="application"
      aria-label="Minimap. Click or drag to move the camera, or use the arrow keys.">
      <canvas></canvas>
      <svg aria-hidden="true" preserveAspectRatio="none"><polygon class="minimap-cam" points=""></polygon></svg>
    </div>
    <button type="button" class="minimap-fold" aria-expanded="true" title="Hide or show the minimap (M)">${say('Minimap', 'Valley map')}</button>`);
  const field = root.querySelector('.minimap-field'), canvas = root.querySelector('canvas');
  const svg = root.querySelector('svg'), cam = root.querySelector('polygon'), foldBtn = root.querySelector('.minimap-fold');
  const ctx = canvas.getContext('2d');
  frame.append(root);
  frame.classList.add('has-minimap');
  scope.cleanup(() => { root.remove(); frame.classList.remove('has-minimap'); frame.style.removeProperty('--mini-ratio'); });

  let colors = [], theme = {};
  const readTheme = () => {
    colors = playerColors();
    // Its own colors (match.css): it lies on the 3D view, which is dark whatever the page's theme.
    theme = { open: cssVar('--terrain-open', root), rock: cssVar('--terrain-rock', root), ore: cssVar('--ore', root), fog: cssVar('--fog', root), outline: cssVar('--outline', root) };
    ground = null;
    state = null;
  };
  scope.on(window, 'netrts-theme', readTheme);
  scope.on(window.matchMedia('(prefers-color-scheme: dark)'), 'change', readTheme);

  let folded = loadText('localStorage', FOLD_KEY) === 'off';
  const setFolded = (on) => {
    folded = on;
    root.classList.toggle('folded', on);
    foldBtn.setAttribute('aria-expanded', String(!on));
    state = null;   // draw afresh when it opens
  };
  const toggle = () => { setFolded(!folded); saveText('localStorage', FOLD_KEY, folded ? 'off' : 'on'); };
  foldBtn.addEventListener('click', toggle);
  scope.on(frame, 'keydown', (e) => {
    if ((e.key !== 'm' && e.key !== 'M') || e.ctrlKey || e.metaKey || e.altKey || e.target.closest('input, select, textarea')) return;
    if (!view3d.container.hidden) toggle();
  });

  // What was last drawn: redraw only when one of these is a different object or value.
  let ground = null;        // the terrain painted for this map, one pixel a tile
  let fogMap = null;        // the same size, for the tiles a player can't see
  let state = null, vision, rows, terrain = null, size = 0;
  let W = 0, H = 0, k = 1;  // tiles, and canvas pixels per tile
  const byOwner = [], builtBy = [];   // units and buildings by team, the lists reused from tick to tick
  const stats = { draws: 0, drawMs: 0, outlines: 0, outlineMs: 0 };   // for measuring (see the dev tools: element.minimapStats)
  root.minimapStats = stats;
  stats.bench = (n = 200) => { const t0 = performance.now(); for (let i = 0; i < n; i++) drawField(state); return (performance.now() - t0) / n; };

  function paintGround() {
    ground = document.createElement('canvas');
    ground.width = W;
    ground.height = H;
    const g = ground.getContext('2d');
    g.fillStyle = theme.open;
    g.fillRect(0, 0, W, H);
    g.fillStyle = theme.rock;
    const rock = terrain.rock;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!rock[y * W + x]) continue;
        let run = 1;
        while (x + run < W && rock[y * W + x + run]) run++;
        g.fillRect(x, y, run, 1);
        x += run - 1;
      }
    }
    fogMap = document.createElement('canvas');
    fogMap.width = W;
    fogMap.height = H;
  }

  /** The canvas takes the box's size (CSS sets it) at the screen's pixel ratio, no finer than 2. */
  function fitCanvas() {
    const w = field.clientWidth, h = field.clientHeight;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
    }
    k = canvas.width / W;
  }

  function drawField(s) {
    const t0 = performance.now();
    fitCanvas();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(ground, 0, 0, canvas.width, canvas.height);
    const hidden = rows ? (x, y) => rows[y]?.[x] === '0' : null;
    if (hidden) {
      const f = fogMap.getContext('2d');
      f.clearRect(0, 0, W, H);
      f.fillStyle = theme.fog;
      for (let y = 0; y < H; y++) {
        const row = rows[y] || '';
        for (let x = 0; x < W; x++) {
          if (row[x] !== '0') continue;
          let run = 1;
          while (x + run < W && row[x + run] === '0') run++;
          f.fillRect(x, y, run, 1);
          x += run - 1;
        }
      }
      ctx.drawImage(fogMap, 0, 0, canvas.width, canvas.height);
    }
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const px = 1 / k;                           // one canvas pixel, in tiles
    const dot = Math.max(1, 2.4 * px);          // a unit: a tile, or a couple of pixels on a big map
    // One path and one fill per color (a fill per dot costs several times as much).
    const fill = (color, add) => { ctx.fillStyle = color; ctx.beginPath(); add(); ctx.fill(); };
    const square = (e, side) => ctx.rect(e.x + 0.5 - side / 2, e.y + 0.5 - side / 2, side, side);
    fill(theme.ore, () => { for (const r of s.resources || []) square(r, dot); });
    const mine = (e) => vision == null || e.owner === vision || !hidden || !hidden(e.x, e.y);
    const sideOf = (b) => Math.max(b.type === 'CommandCenter' ? 3 : 2, (b.type === 'CommandCenter' ? 6 : 4) * px);
    for (const list of byOwner) if (list) list.length = 0;
    for (const list of builtBy) if (list) list.length = 0;
    for (const b of s.buildings || []) if (mine(b)) (builtBy[b.owner] ??= []).push(b);
    for (const u of s.units || []) if (mine(u)) (byOwner[u.owner] ??= []).push(u);
    fill(theme.outline, () => { for (const list of builtBy) for (const b of list || []) square(b, sideOf(b) + 2 * px); });
    builtBy.forEach((list, owner) => { if (list?.length) fill(colors[owner % colors.length], () => { for (const b of list) square(b, sideOf(b)); }); });
    byOwner.forEach((list, owner) => { if (list?.length) fill(colors[owner % colors.length], () => { for (const u of list) square(u, dot); }); });
    stats.draws++;
    stats.drawMs += performance.now() - t0;
  }

  // ---------- the camera's outline: where the four corners of the picture meet the ground
  const last = new Float64Array(8);
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  const MOVES = [12, 13, 14, 8, 9, 10, 0, 5];   // where the camera is and looks (its world matrix), then its lens
  function outline(force) {
    const c = view3d.camera, me = c.matrixWorld.elements, pi = c.projectionMatrixInverse.elements;
    let moved = force;
    for (let i = 0; i < 8; i++) {
      const v = i < 6 ? me[MOVES[i]] : pi[MOVES[i]];
      if (v !== last[i]) { last[i] = v; moved = true; }
    }
    if (!moved) return;
    const t0 = performance.now();
    const groundY = view3d.mode === 'fly' ? 0 : view3d.rig?.cur.target.y ?? 0;
    const far = Math.max(W, H) * FAR;
    let points = '';
    for (const [sx, sy] of corners) {
      // The corner on the far side of the picture, in the camera's space, then turned into the world.
      const w = pi[3] * sx + pi[7] * sy + pi[11] * 0.5 + pi[15];
      const cx = (pi[0] * sx + pi[4] * sy + pi[8] * 0.5 + pi[12]) / w;
      const cy = (pi[1] * sx + pi[5] * sy + pi[9] * 0.5 + pi[13]) / w;
      const cz = (pi[2] * sx + pi[6] * sy + pi[10] * 0.5 + pi[14]) / w;
      const dx = me[0] * cx + me[4] * cy + me[8] * cz;
      const dy = me[1] * cx + me[5] * cy + me[9] * cz;
      const dz = me[2] * cx + me[6] * cy + me[10] * cz;
      const reach = far / (Math.hypot(dx, dz) || 1);
      let t = dy < -1e-6 ? (groundY - me[13]) / dy : reach;
      if (!(t > 0) || t > reach) t = reach;
      points += `${(me[12] + dx * t).toFixed(2)},${(me[14] + dz * t).toFixed(2)} `;
    }
    cam.setAttribute('points', points);
    stats.outlines++;
    stats.outlineMs += performance.now() - t0;
  }

  // The box's width is read when it changes, not every frame: asking for it lays the whole page out, and
  // the 3D view's labels have just moved (it was the costliest script on the page, 64 ms of every second).
  let resized = true;
  const watch = new ResizeObserver(() => { resized = true; });
  watch.observe(field);
  scope.cleanup(() => watch.disconnect());

  let raf = 0;
  function tick() {
    raf = requestAnimationFrame(tick);
    if (folded || view3d.container.hidden || view3d.mode === 'director' || !view3d.terrain || !view3d.camera) return;
    let fresh = false;
    if (view3d.terrain !== terrain) {
      terrain = view3d.terrain;
      ({ W, H } = terrain);
      frame.style.setProperty('--mini-ratio', String(H / W));
      svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
      ground = null;
    }
    if (!colors.length) readTheme();
    if (!ground) { paintGround(); fresh = true; }
    const s = view3d.state;
    if (s && (fresh || resized || s !== state || view3d.vision !== vision || view3d.visRows !== rows)) {
      state = s;
      vision = view3d.vision;
      rows = vision == null ? null : view3d.visRows;
      if (resized) { resized = false; size = field.clientWidth; }
      if (size) drawField(s);
    }
    outline(fresh);
  }
  raf = requestAnimationFrame(tick);
  scope.cleanup(() => cancelAnimationFrame(raf));

  // ---------- moving the camera
  const zoom = () => (view3d.mode === 'fly' ? 14 : view3d.rig?.cur.dist ?? 14);
  const lookAt = (x, y) => view3d.lookAtTile(Math.max(0, Math.min(W, x)) - 0.5, Math.max(0, Math.min(H, y)) - 0.5, { dist: zoom() });
  const go = (e) => {
    if (!W) return;
    const r = field.getBoundingClientRect();
    lookAt(((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H);
  };
  let held = null;
  field.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    held = e.pointerId;
    field.setPointerCapture(held);
    go(e);
    e.preventDefault();
    field.focus({ preventScroll: true });
  });
  field.addEventListener('pointermove', (e) => { if (e.pointerId === held) go(e); });
  const drop = (e) => { if (e.pointerId === held) held = null; };
  field.addEventListener('pointerup', drop);
  field.addEventListener('pointercancel', drop);
  field.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const at = view3d.rig?.goal.target;
    if (!d || !at || !W) return;
    e.preventDefault();
    e.stopPropagation();
    const step = Math.max(2, Math.max(W, H) * (e.shiftKey ? 0.15 : 0.05));
    lookAt(at.x + d[0] * step, at.z + d[1] * step);
  });

  setFolded(folded);
  return { root, stats, toggle };
}
