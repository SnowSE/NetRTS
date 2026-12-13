// A line graph of one measure over a match (score or army, from matchseries.js): a line per player in
// their team color, the leaders drawn strongest and named under the plot, a crosshair that reads every
// leader's number at a tick, and (in a replay) a playhead: the lines are only drawn up to it, so the
// graph grows with the match and never gives away the ending. Clicking a tick goes there.
import { html, setHtml, fmt, slotVar } from './util.js';
import { say } from './lore.js';
import { METRICS } from './matchseries.js';

const LEADERS = 5;        // lines drawn strong and named; the rest stay thin, in their colors
const MAX_POINTS = 320;   // per line: a long live match is thinned to this
const PAD = { left: 38, right: 10, top: 8, bottom: 18 };
const short = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
let clips = 0;

/** A round number at or above v, for the top of the scale. */
function niceTop(v) {
  if (!(v > 0)) return 1;
  const unit = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].map((m) => m * unit).find((top) => top >= v);
}

/**
 * box: an element with a set height. series: matchSeries(). names: () => Map(slot -> name).
 * last: the match's final tick when known (a replay), so the time axis spans the whole match.
 * hideAhead: draw only up to the playhead. onSeek(tick): a click, or Enter on the crosshair.
 * scope: the page's mountScope. Returns { draw, setTick(tick), setMetric(key), setFights(list) }.
 */
export function matchGraph(box, { series, names, scope, metric = 'score', last = null, hideAhead = false, onSeek = null }) {
  const clipId = `mg-clip-${++clips}`;
  setHtml(box, html`
    <div class="mg-plot">
      <svg role="img" tabindex="0" aria-label="${METRICS[metric].name} over time">
        <g class="mg-bands"></g><g class="mg-grid"></g>
        <clipPath id="${clipId}"><rect x="0" y="0" width="0" height="0"></rect></clipPath>
        <g class="mg-lines" clip-path="url(#${clipId})"></g>
        <line class="mg-now" y1="0" y2="0" hidden></line>
        <line class="mg-cross" y1="0" y2="0" hidden></line>
      </svg>
      <p class="mg-empty muted small" hidden></p>
      <div class="mg-tip" hidden></div>
    </div>
    <ul class="mg-legend" aria-label="The leaders"></ul>`);
  const plot = box.querySelector('.mg-plot'), svg = box.querySelector('svg');
  const part = (cls) => box.querySelector(cls);
  const lines = part('.mg-lines'), grid = part('.mg-grid'), bands = part('.mg-bands'), clip = svg.querySelector('clipPath rect');
  const nowLine = part('.mg-now'), cross = part('.mg-cross'), tip = part('.mg-tip'), legend = part('.mg-legend'), empty = part('.mg-empty');
  const off = (el, on) => el.toggleAttribute('hidden', on);   // an SVG element has no .hidden of its own
  let tick = null, fights = [], hover = -1;
  let drawn = { version: -1, w: 0, h: 0, metric: '', leaders: '' };
  let geo = null;   // the scales of the last draw

  const value = (sample, slot) => METRICS[metric].of(sample, slot);
  /** The newest sample at or before t. */
  function sampleAt(list, t) {
    let lo = 0, hi = list.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (list[mid].tick <= t) lo = mid; else hi = mid - 1; }
    return lo;
  }
  const nowIndex = (list) => (tick == null ? list.length - 1 : sampleAt(list, tick));
  /** Slots, the highest at sample first; level (all out of the fight, say), whoever peaked higher. */
  let peaks = [];
  const ranked = (sample) => series.slots().sort((a, b) => value(sample, b) - value(sample, a) || (peaks[b] ?? 0) - (peaks[a] ?? 0) || a - b);

  /** light: only the legend and who leads (the playhead's own refresh); new samples wait for the next full draw. */
  function draw(light = false) {
    const w = plot.clientWidth, h = plot.clientHeight;
    if (!w || !h) return;
    const sized = geo && drawn.w === w && drawn.h === h && drawn.metric === metric;
    const list = light && sized ? geo.list : series.list();
    empty.hidden = list.length >= 2;
    if (list.length < 2) {
      empty.textContent = say('The graph fills in as the match plays.', 'The graph fills in as the brawl plays.');
      for (const el of [lines, grid, bands, legend]) setHtml(el, html``);
      off(nowLine, true);
      off(cross, true);
      geo = null;
      drawn.version = -1;
      return;
    }
    const slots = series.slots();
    const t0 = last != null ? 0 : list[0].tick, t1 = Math.max(last ?? 0, list[list.length - 1].tick, t0 + 1);
    peaks = [];
    for (const s of list) for (const slot of slots) peaks[slot] = Math.max(peaks[slot] ?? 0, value(s, slot));
    const top = niceTop(Math.max(0, ...peaks.filter((v) => v != null)));
    const x = (t) => PAD.left + ((t - t0) / (t1 - t0)) * (w - PAD.left - PAD.right);
    const y = (v) => PAD.top + (1 - v / top) * (h - PAD.top - PAD.bottom);
    geo = { list, x, y, w, h, t0, t1 };
    const at = list[nowIndex(list)];
    const order = ranked(at);
    const leaders = new Set(slots.length <= LEADERS + 1 ? slots : order.slice(0, LEADERS));
    if (!sized || (!light && drawn.version !== series.version)) {
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      svg.setAttribute('width', w);
      svg.setAttribute('height', h);
      const stride = Math.ceil(list.length / Math.min(MAX_POINTS, Math.max(60, (w - PAD.left - PAD.right) / 1.5)));   // a point every pixel and a half is all a line can show
      const gap = series.step * stride * 2.5;   // further apart than this and the stretch between hasn't been seen: no line across it
      const path = (slot) => {
        let d = '', before = null;
        for (let i = 0; i < list.length; i++) {
          if (i % stride && i !== list.length - 1) continue;
          const joined = before != null && list[i].tick - before <= gap;
          d += `${joined ? 'L' : 'M'}${x(list[i].tick).toFixed(1)} ${y(value(list[i], slot)).toFixed(1)}`;
          before = list[i].tick;
        }
        return d;
      };
      setHtml(lines, html`${slots.map((slot) => html`<path data-slot="${slot}" style="stroke:${slotVar(slot)}" d="${path(slot)}"></path>`)}`);
      const base = h - PAD.bottom;
      setHtml(grid, html`
        ${[0, 0.5, 1].map((f) => html`<line x1="${PAD.left}" x2="${w - PAD.right}" y1="${y(top * f).toFixed(1)}" y2="${y(top * f).toFixed(1)}"></line>
          <text x="${PAD.left - 6}" y="${(y(top * f) + 3.5).toFixed(1)}" text-anchor="end">${short.format(top * f)}</text>`)}
        <text x="${PAD.left}" y="${base + 14}">tick ${fmt(t0)}</text>
        <text x="${w - PAD.right}" y="${base + 14}" text-anchor="end">${fmt(t1)}</text>`);
      drawBands();
      for (const line of [nowLine, cross]) { line.setAttribute('y1', PAD.top); line.setAttribute('y2', base); }
      drawn = { version: series.version, w, h, metric, leaders: '' };
    }
    const key = [...leaders].join(',');
    if (key !== drawn.leaders) {
      drawn.leaders = key;
      for (const p of lines.children) p.classList.toggle('lead', leaders.has(Number(p.dataset.slot)));
      // The leaders' lines go on top (drawn last).
      for (const slot of order.filter((s) => leaders.has(s)).reverse()) lines.append(lines.querySelector(`[data-slot="${slot}"]`));
    }
    const who = names();
    setHtml(legend, html`${order.filter((slot) => leaders.has(slot)).map((slot) => html`
      <li><span class="mg-key" style="background:${slotVar(slot)}"></span><span class="mg-name">${who.get(slot) ?? `Player ${slot + 1}`}</span>
        <b>${fmt(value(at, slot))}</b></li>`)}`);
    const lead = order[0];
    svg.setAttribute('aria-label', `${METRICS[metric].name} over time, ticks ${fmt(t0)} to ${fmt(t1)}. At tick ${fmt(at.tick)} ${who.get(lead) ?? 'the leader'} leads with ${fmt(value(at, lead))}.`);
    place();
  }

  function drawBands() {
    if (!geo) return;
    const { x, h, t0, t1 } = geo;
    setHtml(bands, html`${fights.filter((f) => f.to >= t0 && f.from <= t1).map((f) => html`
      <rect x="${x(Math.max(t0, f.from)).toFixed(1)}" y="${PAD.top}" width="${Math.max(2, x(Math.min(t1, f.to)) - x(Math.max(t0, f.from))).toFixed(1)}" height="${h - PAD.top - PAD.bottom}"></rect>`)}`);
  }

  /** The playhead, and how much of the lines shows. */
  function place() {
    if (!geo) return;
    const { x, w, h, list } = geo;
    const head = tick == null ? null : x(Math.min(Math.max(tick, geo.t0), geo.t1));
    off(nowLine, head == null);
    if (head != null) { nowLine.setAttribute('x1', head.toFixed(1)); nowLine.setAttribute('x2', head.toFixed(1)); }
    // Ahead of the playhead stays blank in a replay; a live graph shows all it has.
    const upTo = hideAhead && head != null ? Math.min(head, x(list[list.length - 1].tick)) : w;
    clip.setAttribute('width', Math.max(0, upTo + 1).toFixed(1));
    clip.setAttribute('height', h);
  }

  // The legend's numbers and who leads follow the playhead a few times a second; the playhead itself every tick.
  let due = 0;
  function setTick(t) {
    tick = t;
    place();
    due ||= scope.later(() => { due = 0; draw(true); }, 400);
  }

  // ---------- the crosshair: every leader's number at a tick
  function showHover(i) {
    if (!geo) return;
    const { list, x } = geo;
    const max = hideAhead && tick != null ? sampleAt(list, tick) : list.length - 1;
    hover = Math.max(0, Math.min(max, i));
    const s = list[hover], cx = x(s.tick);
    off(cross, false);
    cross.setAttribute('x1', cx.toFixed(1));
    cross.setAttribute('x2', cx.toFixed(1));
    const who = names(), order = ranked(s), shown = order.slice(0, LEADERS + 1);
    setHtml(tip, html`<div class="mg-tip-t">Tick ${fmt(s.tick)}${onSeek ? html` <span class="muted">· click to go there</span>` : ''}</div>
      ${shown.map((slot) => html`<div class="mg-tip-row"><b>${fmt(value(s, slot))}</b><span class="mg-key" style="background:${slotVar(slot)}"></span><span>${who.get(slot) ?? `Player ${slot + 1}`}</span></div>`)}
      ${order.length > shown.length ? html`<div class="mg-tip-more muted">and ${order.length - shown.length} more</div>` : ''}`);
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = `${Math.round(cx + 12 + tw > geo.w ? Math.max(0, cx - tw - 12) : cx + 12)}px`;
  }
  function hideHover() { hover = -1; off(cross, true); tip.hidden = true; }
  const indexAt = (clientX) => {
    const { list, x, t0, t1, w } = geo;
    const px = clientX - svg.getBoundingClientRect().left;
    const t = t0 + ((px - PAD.left) / (w - PAD.left - PAD.right)) * (t1 - t0);
    const i = sampleAt(list, t);
    return i + 1 < list.length && Math.abs(x(list[i + 1].tick) - px) < Math.abs(x(list[i].tick) - px) ? i + 1 : i;
  };
  svg.addEventListener('pointermove', (e) => { if (geo) showHover(indexAt(e.clientX)); });
  svg.addEventListener('pointerleave', hideHover);
  svg.addEventListener('blur', hideHover);
  svg.addEventListener('click', (e) => { if (geo && onSeek) onSeek(geo.list[Math.max(0, hover < 0 ? indexAt(e.clientX) : hover)].tick); });
  svg.addEventListener('keydown', (e) => {
    if (!geo) return;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) { e.preventDefault(); showHover(hover < 0 ? nowIndex(geo.list) : hover + step); }
    else if (e.key === 'Enter' && hover >= 0 && onSeek) onSeek(geo.list[hover].tick);
    else if (e.key === 'Escape' && hover >= 0) { e.stopPropagation(); hideHover(); }
  });
  if (onSeek) svg.classList.add('seeks');

  const ro = new ResizeObserver(() => draw());   // (a ResizeObserver's own argument is not ours)
  ro.observe(plot);
  scope.cleanup(() => ro.disconnect());

  return {
    draw: () => draw(),
    setTick,
    setMetric(key) { if (METRICS[key] && key !== metric) { metric = key; hideHover(); draw(); } },
    setFights(list) { fights = list || []; drawBands(); },
  };
}
