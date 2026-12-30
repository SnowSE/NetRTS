// One-click clips: once turned on, the match page keeps the last seconds of the 3D view on hand, and a
// click on Clip (or C) saves them as a video with the players and the tick written along the bottom.
//
// A recording can't be cut after the fact, so two recorders run a step apart on the same picture: the
// older one always holds at least KEEP_S seconds and at most twice that, and it is the one that is
// saved. The picture is the 3D view copied to a smaller canvas after each frame (View3D.afterFrame),
// which is where the caption is drawn. Nothing runs until Clip has been clicked once on this device;
// Shift and a click turns it off again. No sound yet.
import { loadText, saveText, forget } from './storage.js';
import { fmt } from './util.js';
import { GAME } from './lore.js';

const KEEP_S = 12;                 // a clip is at least this long once the recorders have run that long
const WIDE = 1280, HIGH = 720, FPS = 30;
const BITS = 6_000_000;            // a second
const ARMED_KEY = 'netrts.clip.on';
const TYPES = ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

/** The first kind of video this browser can record, or null. */
export const clipType = () => (typeof MediaRecorder === 'undefined' ? null : TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null);

/** "Honey Badger vs The Formics", tick 440 -> honey-badger-vs-the-formics-tick-440. */
export const clipName = (title, tick) => `${String(title || GAME).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-|-$/g, '') || 'match'}-tick-${tick ?? 0}`;

/**
 * button: the Clip button. frame: the map frame (the note shows in it). get(): { view3d, title, tick, is3d }.
 * Returns { on, save() }.
 */
export function matchClip({ scope, frame, button, get }) {
  const type = clipType();
  const note = document.createElement('div');
  note.className = 'clip-note';
  note.setAttribute('role', 'status');
  note.hidden = true;
  frame.append(note);
  scope.cleanup(() => { stop(); note.remove(); });

  let on = false, view = null, canvas = null, ctx = null, stream = null, takes = [], noteT = 0;

  function tell(text) {
    note.textContent = text;
    note.hidden = false;
    scope.clear(noteT);
    noteT = scope.later(() => { note.hidden = true; }, 4200);
  }

  /** After each frame of the 3D view: its picture, cropped to 16:9, and the caption. */
  function draw() {
    const src = view?.renderer.domElement;
    if (!src?.width || !ctx) return;
    const scale = Math.max(WIDE / src.width, HIGH / src.height), w = WIDE / scale, h = HIGH / scale;
    ctx.drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, 0, 0, WIDE, HIGH);
    const { title, tick } = get();
    const shade = ctx.createLinearGradient(0, HIGH - 90, 0, HIGH);
    shade.addColorStop(0, 'rgba(6, 12, 24, 0)');
    shade.addColorStop(1, 'rgba(6, 12, 24, 0.72)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, HIGH - 90, WIDE, 90);
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '600 26px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(title || GAME, 28, HIGH - 24, WIDE - 330);
    ctx.font = '500 20px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${GAME} · tick ${fmt(tick ?? 0)}`, WIDE - 28, HIGH - 24);
  }

  /** A recorder on the picture, running from now. */
  function take() {
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: BITS });
    const t = { rec, since: performance.now(), parts: [], saved: null };
    rec.ondataavailable = (e) => { if (e.data.size) t.parts.push(e.data); };
    rec.onstop = () => t.saved?.(new Blob(t.parts, { type: rec.mimeType || type }));
    rec.start();
    return t;
  }
  const drop = (t) => { t.saved = null; if (t.rec.state !== 'inactive') t.rec.stop(); };
  const age = (t) => (performance.now() - t.since) / 1000;

  function start() {
    const now = get();
    if (on || !type || !now.view3d || !now.is3d) return false;
    view = now.view3d;
    canvas = document.createElement('canvas');
    canvas.width = WIDE;
    canvas.height = HIGH;
    ctx = canvas.getContext('2d', { alpha: false });
    stream = canvas.captureStream(FPS);
    view.afterFrame = draw;
    takes = [take()];
    on = true;
    button.setAttribute('aria-pressed', 'true');
    button.classList.add('recording');
    return true;
  }

  function stop() {
    if (!on) return;
    on = false;
    if (view?.afterFrame === draw) view.afterFrame = null;
    takes.forEach(drop);
    stream.getTracks().forEach((t) => t.stop());
    takes = [];
    view = canvas = ctx = stream = null;
    button.setAttribute('aria-pressed', 'false');
    button.classList.remove('recording');
  }

  /** Once a second: a second recorder a step behind the first, and the older one begun again when the younger can stand in for it. */
  scope.every(() => {
    const now = get();
    if (on && (now.view3d !== view || !now.is3d)) stop();   // the map view, or a new 3D view
    if (!on) { if (loadText('localStorage', ARMED_KEY) === '1') start(); return; }
    if (takes.length === 1 && age(takes[0]) >= KEEP_S) takes.push(take());
    else if (takes.length === 2 && age(takes[1]) >= KEEP_S) { drop(takes.shift()); takes.push(take()); }
  }, 1000);

  /** Saves what the older recorder holds, and begins it again. */
  function save() {
    if (!on) return;
    const t = takes.shift(), secs = Math.round(age(t)), { title, tick } = get();
    if (secs < 2) { takes.unshift(t); tell('Give it a couple of seconds first.'); return; }
    takes.push(take());
    t.saved = (blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${clipName(title, tick)}.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`;
      a.click();
      scope.later(() => URL.revokeObjectURL(a.href), 30000);
      tell(`Saved the last ${secs} seconds.`);
    };
    t.rec.stop();
  }

  function click(e) {
    if (!type) { tell('This browser can\'t record video.'); return; }
    if (e?.shiftKey) {
      forget('localStorage', ARMED_KEY);
      stop();
      tell('Clips are off.');
    } else if (on) save();
    else if (start()) {
      saveText('localStorage', ARMED_KEY, '1');
      tell(`Clips are on. Click Clip or press C to save the last ${KEEP_S} seconds or so; Shift and a click turns them off.`);
    } else tell('Clips are for the 3D view.');
  }
  button.addEventListener('click', click);
  scope.on(document, 'keydown', (e) => {
    if ((e.key !== 'c' && e.key !== 'C') || e.ctrlKey || e.metaKey || e.altKey || !get().is3d) return;
    if (e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    click();
  });

  return { get on() { return on; }, save };
}
