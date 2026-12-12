// 3D match view: how much detail the picture carries, and keeping it smooth. The detail is a ladder of
// rungs, cheapest first; the view stands on one rung at a time and moves while the match plays, down when
// frames come too slowly (a big battle, a big window, a weak computer) and up when there's room, so a
// low-power laptop and a gaming desktop both stay smooth and the desktop shows more. Nothing on the ladder
// compiles a shader: passes switch on and off (all of them were compiled when the map loaded), buffers
// resize, the grass shows more or fewer of its tufts. A move costs a frame, never a stall.

/**
 * The rungs. scale/cap: render resolution, the screen's pixel ratio times scale but no more than cap
 * (above 1 on a plain screen is supersampling); ao: ambient occlusion off (0) or at that share of the
 * resolution; shadow: shadow map size, redrawn every shadowEvery frames (the scene drawn once more from
 * the sun: on a weak GPU, shadows a frame or two behind are worth it); grass: share of the tufts shown;
 * dof: the director's depth of field, from High up: it is a screen-sized blur (a tenth of a frame on a
 * laptop GPU), and on Medium turning it on when the director starts used to push the picture down to Low.
 */
export const RUNGS = [
  { name: 'Low', scale: 0.5, cap: 1, bloom: false, smaa: false, ao: 0, dof: false, shadow: 1024, shadowEvery: 3, grass: 0 },
  { name: 'Low', scale: 0.7, cap: 1, bloom: true, smaa: false, ao: 0, dof: false, shadow: 1024, shadowEvery: 2, grass: 0.2 },
  { name: 'Medium', scale: 0.85, cap: 1.5, bloom: true, smaa: true, ao: 0, dof: false, shadow: 2048, shadowEvery: 1, grass: 0.35 },
  { name: 'Medium', scale: 1, cap: 1.5, bloom: true, smaa: true, ao: 0, dof: false, shadow: 2048, shadowEvery: 1, grass: 0.5 },
  { name: 'High', scale: 1, cap: 1.5, bloom: true, smaa: true, ao: 0.5, dof: true, shadow: 4096, shadowEvery: 1, grass: 0.6 },
  { name: 'High', scale: 1, cap: 2, bloom: true, smaa: true, ao: 0.5, dof: true, shadow: 4096, shadowEvery: 1, grass: 0.7 },
  { name: 'Ultra', scale: 1.25, cap: 2.5, bloom: true, smaa: true, ao: 1, dof: true, shadow: 4096, shadowEvery: 1, grass: 1 },
];

/** What a viewer can pick, in the order the quality button steps through: Auto climbs as high as the computer stays smooth; the others are a ceiling. */
export const LEVELS = {
  auto: { name: 'Auto', top: RUNGS.length - 1 },
  low: { name: 'Low', top: 1 },
  medium: { name: 'Medium', top: 3 },
  high: { name: 'High', top: 5 },
  ultra: { name: 'Ultra', top: RUNGS.length - 1 },
};

const WINDOW = 2;              // seconds of frames per judgment
const SLOW = 47, EASY = 57;    // frames a second: under SLOW costs a rung; EASY or more twice running earns one
const GAIN = 1.06;             // a step down that doesn't make frames at least this much faster is undone
const FLOOR_FOR = 60;          // seconds an undone step down stays the bottom
const FAILED_RAISE = 6;        // seconds: slow again this soon after a step up means it didn't hold

export class FramePace {
  /** start: the rung Auto begins on, a guess at the computer before a frame is drawn. */
  constructor(view, level, start) {
    this.view = view;
    this.start = start;
    this.wait = 0;             // seconds before trying a step up again
    this.backoff = 20;         // how long the next failed step up makes it wait
    this.setLevel(level);
  }

  get settings() { return RUNGS[this.rung]; }

  /** Pick a level: a fixed one starts at its ceiling, Auto where it guessed (or where it had got to). */
  setLevel(level) {
    const prev = this.rung;
    this.level = LEVELS[level] ? level : 'auto';
    this.top = LEVELS[this.level].top;
    this.rung = this.level === 'auto' ? Math.min(this.top, prev ?? this.start) : this.top;
    this.since = null;         // when the current window of frames began (performance.now)
    this.frames = 0;
    this.easy = 0;
    this.tried = null;         // the frame rate just before a step down, until the step is judged
    this.bottom = 0;
    this.bottomFor = 0;
    this.sinceRaise = Infinity;
  }

  /**
   * Called every frame; moves a rung when the last couple of seconds call for it. Timed by the wall clock
   * (the view's frame times are capped, which would stretch a window on a slow computer), and a hidden
   * tab starts the count over rather than looking like one very slow frame.
   */
  update() {
    if (this.view.manual) return;
    const now = performance.now();
    if (document.hidden || this.since == null) { this.since = document.hidden ? null : now; this.last = now; this.frames = 0; return; }
    const dt = (now - this.last) / 1000;
    this.last = now;
    this.frames++;
    this.sinceRaise += dt;
    this.wait = Math.max(0, this.wait - dt);
    if ((this.bottomFor = Math.max(0, this.bottomFor - dt)) === 0) this.bottom = 0;
    const time = (now - this.since) / 1000;
    if (time < WINDOW) return;
    const fps = this.frames / time;
    this.frames = 0;
    this.since = now;
    if (this.tried != null) {
      const helped = fps >= this.tried * GAIN;
      this.tried = null;
      if (!helped) { this.bottom = ++this.rung; this.bottomFor = FLOOR_FOR; this.moved(); return; }
    }
    if (fps < SLOW && this.rung > this.bottom) {
      if (this.sinceRaise < FAILED_RAISE) { this.wait = this.backoff; this.backoff = Math.min(this.backoff * 2, 300); }
      this.tried = fps;
      this.rung--;
      this.easy = 0;
      this.moved();
    } else if (fps >= EASY && this.rung < this.top && this.wait <= 0 && ++this.easy >= 2) {
      this.rung++;
      this.easy = 0;
      this.sinceRaise = 0;
      this.moved();
    } else if (fps < EASY) this.easy = 0;
  }

  moved() {
    this.view.applyDetail();
    this.view.onQualityChange?.(this.level);
  }
}

/**
 * A first guess at whether this computer would struggle with the 3D view, from its WebGL context (gl) and
 * what the browser says about it: software rendering, older Intel graphics, four or fewer cores, 4 GB of
 * memory or less, or a phone or tablet.
 */
export function weakDevice(gl) {
  let gpu = '';
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  } catch { /* no details */ }
  if (/swiftshader|llvmpipe|softpipe|basic render/i.test(gpu)) return true;
  if (/intel/i.test(gpu) && !/arc|iris\(?r?\)? xe/i.test(gpu)) return true;
  const phone = window.matchMedia?.('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
  return phone || (navigator.hardwareConcurrency || 4) <= 4 || (navigator.deviceMemory || 8) <= 4;
}
