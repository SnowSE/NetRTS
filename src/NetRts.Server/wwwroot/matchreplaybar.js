// The replay bar: play, step, the scrubber with the match's moments marked under it (matchmoments.js),
// previous and next fight, speed, and a button that copies a link to the tick on show. The match page has two of them (over
// the map, and in the full-screen panel) and decides what the buttons do; this draws and updates them.
import { html, setHtml, fmt } from './util.js';
import { say } from './lore.js';
import { markerStrip } from './matchmoments.js';

/** Ticks per second, whatever pace the match was played at. */
export const REPLAY_SPEEDS = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
/** The keys a replay answers to, wherever on the map the keyboard is. */
export const REPLAY_KEYS = { ' ': 'play', ',': 'back', '.': 'fwd', Home: 'start', End: 'end', '[': 'prevfight', ']': 'nextfight' };

const FIGHT = say('fight', 'brawl');

/** The bar in each box; before the frames have loaded (no last tick yet) it stands in its place, doing nothing. */
export function renderReplayBar(boxes, { speed = 8, last = 0 } = {}) {
  const speedOptions = REPLAY_SPEEDS.map((x) => html`<option value="${x}" ${x === speed ? html`selected` : ''}>${x} tick${x === 1 ? '' : 's'}/s</option>`);
  for (const box of boxes) {
    box.hidden = false;
    setHtml(box, html`
      <span class="replay-tag">Replay</span>
      <button type="button" class="btn ghost" data-act="start" aria-label="Back to the start" title="Back to the start (Home)">⏮</button>
      <button type="button" class="btn ghost" data-act="back" aria-label="One tick back" title="One tick back (,)">−1</button>
      <button type="button" class="btn replay-play" data-act="play" aria-pressed="false">Play</button>
      <button type="button" class="btn ghost" data-act="fwd" aria-label="One tick forward" title="One tick forward (.)">+1</button>
      <button type="button" class="btn ghost" data-act="end" aria-label="Jump to the end" title="Jump to the end (End)">⏭</button>
      <span class="replay-track">
        <input type="range" class="replay-scrub" min="0" max="${last}" step="1" value="0" aria-label="Replay position (tick)">
        <span class="replay-marks" title="${say('Fights', 'Brawls')} (bars), eliminations (tall marks) and buildings lost (short marks). Click to go there."></span>
      </span>
      <span class="replay-time small muted" aria-hidden="true"></span>
      <span class="replay-fights" role="group" aria-label="${say('Fights', 'Brawls')}">
        <button type="button" class="btn ghost" data-act="prevfight" aria-label="Previous ${FIGHT}" title="Previous ${FIGHT} ([)" disabled>⏪</button>
        <button type="button" class="btn ghost" data-act="nextfight" aria-label="Next ${FIGHT}" title="Next ${FIGHT} (])" disabled>⏩</button>
      </span>
      <label class="small muted replay-speed-label">Speed
        <select class="replay-speed">${speedOptions}</select>
      </label>
      <button type="button" class="btn ghost replay-link" data-act="link" title="Copy a link that opens the replay at this tick">Link</button>
      <span class="visually-hidden" role="status"></span>`);
  }
}

/** The marks under each scrubber, once the match's moments are known. */
export function markReplayBar(boxes, moments) {
  for (const box of boxes) {
    const marks = box.querySelector('.replay-marks');
    if (!marks) continue;
    setHtml(marks, markerStrip(moments));
    for (const b of box.querySelectorAll('.replay-fights button')) b.disabled = !moments.fights.length;
  }
}

/** Play or Pause, the scrubber and the tick count, in the boxes that can be seen. */
export function updateReplayBar(boxes, { playing, tick, last }, { buffering = false, scrubbing = false } = {}) {
  const say1 = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  for (const box of boxes) {
    const play = box.querySelector('[data-act="play"]');
    if (!play) continue;
    say1(play, playing ? 'Pause' : tick >= last ? 'Replay' : 'Play');
    play.setAttribute('aria-pressed', String(playing));
    const scrub = box.querySelector('.replay-scrub');
    if (!(scrubbing && document.activeElement === scrub)) scrub.value = String(tick);
    scrub.setAttribute('aria-valuetext', `Tick ${tick} of ${last}`);
    say1(box.querySelector('.replay-time'), buffering ? 'Loading…' : `${fmt(tick)} / ${fmt(last)}`);
  }
}

/** The tick a click on the marks points at. */
export function markTick(marks, clientX, last) {
  const r = marks.getBoundingClientRect();
  return Math.round(Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width))) * last);
}

/** Copies text; the box's Copy link button says how it went, to the eye and to a screen reader. later: mountScope.later. */
export async function copyLink(box, text, later) {
  const btn = box.querySelector('.replay-link'), status = box.querySelector('[role="status"]');
  let ok = true;
  try { await navigator.clipboard.writeText(text); } catch { ok = false; }
  if (!btn?.isConnected) return;
  btn.textContent = ok ? 'Copied' : 'Failed';
  status.textContent = ok ? 'Link copied' : `Could not copy the link: ${text}`;
  later(() => { if (btn.isConnected) { btn.textContent = 'Link'; status.textContent = ''; } }, 1800);
}
