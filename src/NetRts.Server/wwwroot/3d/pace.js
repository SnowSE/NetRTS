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
 * lights: how many small lights (blasts, fires, windows after dark: lights.js) the scene carries; each
 * costs every lit pixel a little whether it is lit or dark, about 0.1 ms a light at 2528x1568 on a laptop
 * GPU. Every different number is another copy of some fifty shaders to build (two to three seconds of
 * work), so the rungs share two: none and six. fxaa: the one-pass anti-aliasing, on the rungs that can't
 * afford smaa's three.
 *
 * What a frame costs the graphics card, pass by pass (timer queries, Radeon 780M, 2544x1584, a
 * sixteen-player battle seen from the overview, December 2026): the scene 7.3 ms (9.3 with ambient
 * occlusion), bloom 2.0, the finish 1.4, smaa 4.2, fxaa 1.2. Medium with smaa was 16 ms and could not
 * hold sixty frames a second; with fxaa it is 12.
 */
export const RUNGS = [
  { name: 'Low', scale: 0.5, cap: 1, bloom: false, smaa: false, fxaa: true, ao: 0, dof: false, shadow: 1024, shadowEvery: 3, grass: 0, lights: 0 },
  { name: 'Low', scale: 0.7, cap: 1, bloom: true, smaa: false, fxaa: true, ao: 0, dof: false, shadow: 1024, shadowEvery: 2, grass: 0.2, lights: 0 },
  { name: 'Medium', scale: 0.85, cap: 1.5, bloom: true, smaa: false, fxaa: true, ao: 0, dof: false, shadow: 2048, shadowEvery: 1, grass: 0.35, lights: 6 },
  { name: 'Medium', scale: 1, cap: 1.5, bloom: true, smaa: false, fxaa: true, ao: 0, dof: false, shadow: 2048, shadowEvery: 1, grass: 0.5, lights: 6 },
  { name: 'High', scale: 1, cap: 1.5, bloom: true, smaa: true, ao: 0.5, dof: true, shadow: 4096, shadowEvery: 1, grass: 0.6, lights: 6 },
  { name: 'High', scale: 1, cap: 2, bloom: true, smaa: true, ao: 0.5, dof: true, shadow: 4096, shadowEvery: 1, grass: 0.7, lights: 6 },
  { name: 'Ultra', scale: 1.25, cap: 2.5, bloom: true, smaa: true, ao: 0.5, dof: true, shadow: 4096, shadowEvery: 1, grass: 1, lights: 6 },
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
const HELD = 0.93;             // a step up that leaves the frame rate under EASY and under this share of what it was is undone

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
    this.raised = null;        // the frame rate just before a step up, until the step is judged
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
    // A step up that took the picture from smooth to nearly smooth is undone: on a 60 Hz screen 50 frames
    // a second is neither slow enough to step down nor easy, and the view used to sit there dropping one
    // frame in six (Auto climbed from Medium at 59 to High at 50 and stayed).
    if (this.raised != null) {
      const held = fps >= EASY || fps >= this.raised * HELD;
      this.raised = null;
      if (!held && this.rung > this.bottom) {
        this.rung--;
        this.wait = this.backoff;
        this.backoff = Math.min(this.backoff * 2, 300);
        this.easy = 0;
        this.moved();
        return;
      }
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
      this.raised = fps;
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
  const gpu = gpuName(gl);
  if (/swiftshader|llvmpipe|softpipe|basic render/i.test(gpu)) return true;
  if (/intel/i.test(gpu) && !/arc|iris\(?r?\)? xe/i.test(gpu)) return true;
  const phone = window.matchMedia?.('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 900;
  return phone || (navigator.hardwareConcurrency || 4) <= 4 || (navigator.deviceMemory || 8) <= 4;
}

/** The graphics chip's name as the browser gives it ('' when it gives none). */
function gpuName(gl) {
  try {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  } catch { return ''; }
}

/**
 * Whether a phone or tablet can open in 3D without being asked (mount.js suits3d). weakDevice still calls
 * it weak, so it starts on the Low rung and climbs only if frames come easily. A guess from names: a
 * flagship graphics chip of the last few years (Adreno 640 and up, Mali-G76 and up, Immortalis, Xclipse)
 * with eight cores and 8 GB where Android says so; an iPhone or iPad with a 3x screen or a tablet's
 * width, since Safari names neither its chip nor its memory. Not tried on a real phone.
 */
export function capablePhone(gl) {
  if (!window.matchMedia?.('(pointer: coarse)').matches) return false;
  const gpu = gpuName(gl);
  if (/apple/i.test(gpu)) return (window.devicePixelRatio || 1) >= 3 || Math.min(screen.width, screen.height) >= 744;
  if ((navigator.hardwareConcurrency || 0) < 8 || (navigator.deviceMemory || 0) < 8) return false;
  const adreno = Number(/adreno \(tm\) (\d{3})\b/i.exec(gpu)?.[1] ?? 0);
  const mali = Number(/mali-g(\d{2,3})\b/i.exec(gpu)?.[1] ?? 0);
  return adreno >= 640 || (mali >= 76 && mali < 100) || mali >= 610 || /immortalis|xclipse/i.test(gpu);
}
