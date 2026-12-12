// The match page's play-by-play: the long list beside the map and the short one in the full-screen panel.
// The same thing happening many times in a tick (one player's kills in a volley) is one row with a count.
// A list on the page is added to, newest row first, never rewritten while the match plays forward, and no
// more than a couple of times a second (a fast replay brings rows 32 times a second: nobody reads that, and
// every addition moves the rows under the reader's eyes). A list nobody can see (off screen, or behind the
// full-screen map) waits until it is shown.
import { html, setHtml, fmt } from './util.js';
import { badgerize } from './lore.js';

const HOT = /Lost|Destroyed|Killed|Eliminated|Failed/;
const KEEP = 200;          // rows in the long list
const SHORT = 14;          // rows in the full-screen panel, and more than the long list shows without scrolling
const DRAW_MS = 600;       // the least time between additions to a list
const REMEMBER_TICKS = 120; // how far back a live feed can repeat itself (a reconnect resends the last 30)
const numbered = / \d+$/;  // "… Worker 1867": the same line apart from which one
const spaced = (s) => String(s ?? '').replace(/([a-z])([A-Z0-9])/g, '$1 $2');

/** Events, oldest first, as rows: within a tick, lines that differ only in their last number become one. */
export function groupEvents(events) {
  const rows = [];
  const open = new Map();
  let tick = null;
  for (const ev of events) {
    if (ev.tick !== tick) { tick = ev.tick; open.clear(); }
    const message = String(ev.message ?? '');
    const stem = `${ev.kind}|${ev.owner}|${message.replace(numbered, '')}`;
    const row = open.get(stem);
    if (row) { row.n++; continue; }
    open.set(stem, rows[rows.push({ tick: ev.tick, kind: ev.kind, message, n: 1 }) - 1]);
  }
  return rows;
}

const newestFirst = (rows) => rows.sort((a, b) => b.tick - a.tick);   // a stable sort: a tick's rows keep their order
const said = (row) => (row.n > 1 ? html`${badgerize(row.message.replace(numbered, ''))} <b>×${row.n}</b>` : badgerize(row.message));
const longRow = (row) => html`
  <li class="${HOT.test(row.kind) ? 'hot' : ''}"><span class="t">${fmt(row.tick)}</span>
    <span>${said(row)}<span class="k">${spaced(row.kind)}</span></span></li>`;
const shortRow = (row) => html`
  <li class="${HOT.test(row.kind) ? 'hot' : ''}"><span class="t">${fmt(row.tick)}</span><span>${said(row)}</span></li>`;

/**
 * list: the long <ol>; short: the full-screen one. listShown / shortShown say whether each can be seen now;
 * call draw() when one comes into view. later: the page's mountScope.later, for the paced additions. Live:
 * add(events) each frame. A replay: load(events) once, then upTo(tick). note(text) is what the long list
 * says while it has no rows.
 */
export function matchLog(list, short, { listShown = () => true, shortShown = () => true, later = setTimeout } = {}) {
  let rows = [];            // what the lists should show, newest first
  let all = null;           // a replay's rows, newest first
  let empty = '';
  const seen = new Map();   // tick -> the lines already taken from a live feed
  const drawn = new Map();  // <ol> -> the rows it shows now

  /**
   * Makes ol show want: new rows go on top and old ones fall off the end; anything else is a rewrite.
   * With the list at its top, the few rows on show are drawn again under the new ones instead of being
   * pushed down (to the browser's layout-shift measure a pushed row is a page that jumped; the other
   * rows are out of sight). A reader who has scrolled down keeps their place: the browser holds it.
   */
  function sync(ol, want, rowHtml) {
    const have = drawn.get(ol);
    drawn.set(ol, want);
    const fresh = have?.length ? want.indexOf(have[0]) : -1;
    const grew = fresh >= 0 && want.every((row, i) => i < fresh || row === have[i - fresh]);
    if (!grew) {
      setHtml(ol, want.length ? html`${want.map(rowHtml)}` : html`<li class="muted"><span></span><span>${empty}</span></li>`);
      return;
    }
    if (fresh) {
      const again = ol.scrollTop > 0 ? 0 : Math.min(SHORT, have.length);
      for (let i = 0; i < again; i++) ol.firstElementChild.remove();
      ol.insertAdjacentHTML('afterbegin', html`${want.slice(0, fresh + again).map(rowHtml)}`.__html);
    }
    while (ol.childElementCount > want.length) ol.lastElementChild.remove();
  }

  let drewAt = -DRAW_MS, due = 0;
  function draw() {
    drewAt = performance.now();
    if (listShown() && drawn.get(list) !== rows) sync(list, rows, longRow);
    if (shortShown() && drawn.get(short) !== rows.short) sync(short, rows.short, shortRow);
  }

  function show(next) {
    rows = next;
    rows.short = next.slice(0, SHORT);
    const wait = drewAt + DRAW_MS - performance.now();
    if (wait <= 0) draw();
    else due ||= later(() => { due = 0; draw(); }, wait);
  }

  return {
    draw,
    get length() { return rows.length; },
    note(text) {
      empty = text;
      if (!rows.length) { drawn.delete(list); draw(); }
    },
    add(events) {
      const fresh = [];
      for (const ev of events || []) {
        const lines = seen.get(ev.tick) ?? seen.set(ev.tick, new Set()).get(ev.tick);
        const line = `${ev.kind}|${ev.message}`;
        if (!lines.has(line)) { lines.add(line); fresh.push(ev); }
      }
      if (!fresh.length) return;
      fresh.sort((a, b) => a.tick - b.tick);
      const newest = fresh[fresh.length - 1].tick;
      for (const tick of seen.keys()) if (tick < newest - REMEMBER_TICKS) seen.delete(tick);
      show(newestFirst([...groupEvents(fresh), ...rows]).slice(0, KEEP));
    },
    load(events) {
      seen.clear();
      all = newestFirst(groupEvents([...events].sort((a, b) => a.tick - b.tick)));
      show([]);
    },
    upTo(tick) {
      let lo = 0, hi = all.length;   // the first row at or before tick
      while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid].tick > tick) lo = mid + 1; else hi = mid; }
      if (rows[0] === all[lo] && rows.length === Math.min(KEEP, all.length - lo)) return;
      show(all.slice(lo, lo + KEEP));
    },
  };
}
