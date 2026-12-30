// Broadcast mode: the match page for a classroom projector. The frame goes full screen with only the 3D
// view, the director's camera and what a TV broadcast would lay over it: a name card per player in the
// team's color with the score, a bar of who is winning (each player's share of all the points, which
// lurches when a fight goes badly), the clock, and the commentary as lower thirds (the view's own
// captions, restyled in match.css under .is-broadcast). Everything else on the frame hides; moving the
// mouse shows a small Exit button. B turns it on and off, and so does ?broadcast=1 in the match's link.
//
// It reads the match from the page (get) and asks the page for the 3D view and full screen, so the page
// only has to make it.
import { html, setHtml, slotVar, displayName, fmt, totalOf } from './util.js';
import { say } from './lore.js';
import { matchClock, clockText } from './matchui.js';

const TICK_MS = 400;     // how often the cards and the bar catch up with the match
const AWAKE_MS = 2500;   // how long the Exit button stays after the mouse last moved
const MAX_CARDS = 8;     // name cards along the top; a bigger field shows its leaders

/**
 * frame: the match page's map frame. scope: the page's mountScope.
 * get(): { state, summary, result, view3d } as the page has them now.
 * set3d(on): opens the 3D view (resolves once it is there). isFull() / setFull(on): the page's own
 * full-screen overlay, for when the browser refuses the real thing (a link opened without a click).
 * Returns { on, toggle(), set(on) }.
 */
export function matchBroadcast(frame, { scope, get, set3d, isFull, setFull }) {
  const root = document.createElement('div');
  root.className = 'broadcast';
  root.hidden = true;
  setHtml(root, html`
    <div class="bc-top">
      <div class="bc-cards" role="group" aria-label="Scores"></div>
      <div class="bc-clock" aria-hidden="true"></div>
    </div>
    <div class="bc-bar" role="img" aria-label="${say('Who is winning', 'Who is winning the brawl')}"></div>
    <button type="button" class="bc-exit" title="Leave broadcast mode (B)">Exit broadcast</button>`);
  const cards = root.querySelector('.bc-cards'), clock = root.querySelector('.bc-clock'), bar = root.querySelector('.bc-bar');
  frame.append(root);
  scope.cleanup(() => { root.remove(); frame.classList.remove('is-broadcast', 'bc-awake'); });

  let on = false, poll = null, madeFor = '', modeBefore = null, sleep = 0;

  /** The players in seat order with their totals, from the live frame, else the final table, else the summary. */
  function players() {
    const { state, summary, result } = get();
    const final = new Map((result?.players || []).map((p) => [p.playerId, p]));
    const list = state?.players || result?.players || summary?.players || [];
    return [...list].sort((a, b) => a.slot - b.slot)
      .map((p) => ({ p, total: totalOf(p.score || final.get(p.playerId)?.score) }));
  }

  /** The cards and the bar's segments, made once per set of players; draw() then only changes numbers and widths. */
  function build(list) {
    const shown = list.length > MAX_CARDS ? [...list].sort((a, b) => b.total - a.total).slice(0, MAX_CARDS) : list;
    setHtml(cards, html`${shown.map(({ p }) => html`
      <div class="bc-card" data-slot="${p.slot}" style="--pc:${slotVar(p.slot)}">
        <span class="bc-name">${displayName(p.name)}</span><b class="bc-score">0</b>
      </div>`)}`);
    setHtml(bar, html`${list.map(({ p }) => html`<span class="bc-seg" data-slot="${p.slot}" style="--pc:${slotVar(p.slot)}"></span>`)}`);
    bar.classList.toggle('bc-duel', list.length === 2);   // two players: a tug of war over the middle mark
  }

  function draw() {
    if (!on) return false;
    const list = players();
    const key = list.map(({ p }) => `${p.slot}:${p.name}`).join('|');
    if (key !== madeFor) { madeFor = key; build(list); }
    const all = list.reduce((sum, r) => sum + Math.max(0, r.total), 0);
    const lead = Math.max(0, ...list.map((r) => r.total));
    for (const { p, total } of list) {
      const share = all > 0 ? Math.max(0, total) / all : 1 / list.length;
      const seg = bar.querySelector(`[data-slot="${p.slot}"]`), card = cards.querySelector(`[data-slot="${p.slot}"]`);
      if (seg) { seg.style.flexGrow = (share * 1000).toFixed(1); seg.classList.toggle('out', !!p.eliminated); }
      if (!card) continue;
      card.querySelector('.bc-score').textContent = fmt(total);
      card.classList.toggle('out', !!p.eliminated);
      card.classList.toggle('lead', total > 0 && total === lead && !p.eliminated);
    }
    const { state, summary } = get();
    const c = matchClock({ state, summary });
    // A replay has no time left to count down: say where in the match it is.
    const live = c.max && c.msLeft > 0 && summary?.status !== 'Completed';
    clock.textContent = live ? `${clockText(c.msLeft)} left` : c.max ? `Tick ${fmt(c.tick)} / ${fmt(c.max)}` : `Tick ${fmt(c.tick)}`;
    return true;
  }

  function wake() {
    if (!on) return;
    frame.classList.add('bc-awake');
    scope.clear(sleep);
    sleep = scope.later(() => frame.classList.remove('bc-awake'), AWAKE_MS);
  }

  async function set(want) {
    if (want === on) return;
    on = want;
    root.hidden = !on;
    frame.classList.toggle('is-broadcast', on);
    if (!on) {
      poll?.stop();
      frame.classList.remove('bc-awake');
      const { view3d } = get();
      if (view3d && modeBefore && view3d.mode === 'director') view3d.setMode(modeBefore);
      if (document.fullscreenElement === frame) document.exitFullscreen().catch(() => {});
      else if (isFull()) setFull(false);
      return;
    }
    madeFor = '';
    poll = scope.every(draw, TICK_MS);
    if (!isFull()) {
      let real = false;
      if (frame.requestFullscreen) { try { await frame.requestFullscreen(); real = true; } catch { /* no click behind it: the overlay will do */ } }
      if (!real && on) setFull(true);
    }
    try { await set3d(true); } catch { /* the page says why there is no 3D view */ }
    const { view3d } = get();
    if (!on || !view3d) return;
    modeBefore = view3d.mode === 'director' ? null : view3d.mode;
    view3d.setMode('director');   // "Follow the brawl"
  }

  root.querySelector('.bc-exit').addEventListener('click', () => set(false));
  scope.on(frame, 'pointermove', wake, { passive: true });
  // Esc out of the browser's full screen leaves the broadcast with it.
  scope.on(document, 'fullscreenchange', () => { if (on && document.fullscreenElement !== frame) set(false); });
  scope.on(document, 'keydown', (e) => {
    if ((e.key !== 'b' && e.key !== 'B') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    set(!on);
  });
  if (/[?&]broadcast=1\b/.test(location.hash)) scope.later(() => set(true), 0);   // once the page around it is made

  return { get on() { return on; }, toggle: () => set(!on), set };
}
