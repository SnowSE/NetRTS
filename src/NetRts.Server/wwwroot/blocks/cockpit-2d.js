// The cockpit's 2D view: the spectator page's map (mapview.js) filling the same box as the 3D view, for
// a phone that struggles with 3D or a player who'd rather see the whole valley. Drag to move, pinch or
// the wheel to zoom; the cockpit's +, − and home buttons work on it too. It's always the night map (the
// overlays over it are dark), and it can move past the map's edges by half a screen, so Home can put a
// base in a corner in the middle of the screen.
import { MapView } from '../mapview.js';

const STEP = 1.4;
const HOME_ZOOM = 3;
// The map's colors, read from the 2D box (blocks/phone.css gives it the dark theme's).
const THEME = { open: '--terrain-open', grid: '--terrain-grid', rock: '--terrain-rock', rockHi: '--terrain-rock-hi', ore: '--ore', fog: '--fog',
  ink: '--ink', outline: '--outline', glyph: '--glyph', bg: '--panel', ok: '--ok', danger: '--danger', focus: '--focus', signal: '--signal-bg' };

/** A 2D map in box; returns the calls the cockpit makes on its view, and dispose. */
export function mount2d(box) {
  const canvas = Object.assign(document.createElement('canvas'), { className: 'bb-2d' });
  canvas.setAttribute('aria-label', 'The match from above, in 2D');
  canvas.setAttribute('role', 'img');
  box.append(canvas);
  const view = new MapView(canvas);
  // This view only, without growing mapview.js: its colors from the box, and a camera that may go half a
  // screen past each edge (offset is the view's top left; clampCamera keeps the camera on the map).
  view.readTheme = function readTheme() {
    MapView.prototype.readTheme.call(this);
    const css = getComputedStyle(box);
    for (const [k, v] of Object.entries(THEME)) this.theme[k] = css.getPropertyValue(v).trim() || this.theme[k];
  };
  view.offset = function offset(Te = this.tileSize()) {
    return { ox: Math.round(this.cam.x * Te - this.canvas.width / 2), oy: Math.round(this.cam.y * Te - this.canvas.height / 2) };
  };
  view.clampCamera = function clampCamera() {
    if (!this.map || !this.cam) return;
    this.cam.x = Math.min(this.map.width, Math.max(0, this.cam.x));
    this.cam.y = Math.min(this.map.height, Math.max(0, this.cam.y));
  };
  view.readTheme();
  const fit = () => view.fit(box.clientWidth, box.clientHeight, { fill: true });
  const ro = new ResizeObserver(fit);
  ro.observe(box);

  // One finger moves the map; two pinch it.
  const pointers = new Map();
  let pinch = 0;
  const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const stop = new AbortController();
  const on = (type, fn, opts) => canvas.addEventListener(type, fn, { signal: stop.signal, ...opts });
  on('pointerdown', (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { canvas.setPointerCapture(e.pointerId); } catch { /* gone already */ }
    if (pointers.size === 2) pinch = spread();
  });
  on('pointermove', (e) => {
    const was = pointers.get(e.pointerId);
    if (!was) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const now = spread();
      if (pinch) view.zoomCenter(now / pinch);
      pinch = now;
    } else view.panBy(e.clientX - was.x, e.clientY - was.y);
  });
  const up = (e) => { pointers.delete(e.pointerId); pinch = 0; };
  on('pointerup', up);
  on('pointercancel', up);
  on('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    view.zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  return {
    view,
    get ready() { return !!view.map; },
    setMap(map) { view.setMap(map); fit(); },
    setState(s) { view.setState(s); },
    setVision(slot) { view.setVision(slot); },
    zoomStep(dir) { view.zoomCenter(dir === 'in' ? STEP : 1 / STEP); },
    /** inset: { top, bottom } CSS pixels covered by overlays; the tile goes in the middle of the rest. */
    lookAtTile(x, y, { inset = null } = {}) {
      if (!view.map) return;
      view.zoom = Math.min(view.maxZoom, HOME_ZOOM);
      const Te = view.tileSize() / (window.devicePixelRatio || 1);
      const shift = inset ? ((inset.bottom ?? 0) - (inset.top ?? 0)) / 2 / Te : 0;
      view.cam = { x: x + 0.5, y: y + 0.5 + shift };
      view.clampCamera();
      view.dirty = true;
    },
    set hidden(on) { canvas.hidden = on; },
    dispose() { stop.abort(); ro.disconnect(); view.destroy(); canvas.remove(); },
  };
}
