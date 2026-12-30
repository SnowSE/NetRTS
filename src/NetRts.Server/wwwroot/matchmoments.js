// When things happened in a match, worked out from its play-by-play: the fights, who went out and when,
// the buildings that fell. The replay bar marks them (matchreplaybar.js), the keys jump between the
// fights, and the end screen lists the few worth another look (matchend.js).
import { html, fmt } from './util.js';
import { badgerize, say } from './lore.js';

const BIN = 10;          // ticks per bucket of the fight count
const MAX_FIGHTS = 12;   // marks on the bar: more than this and none of them stands out
const OUT = / lost every Command Center$/;
const HQ = /\bCommandCenter\b/;

/**
 * events: a match's play-by-play ({ tick, kind, message }), in any order; last: its final tick.
 * Returns { fights: [{ from, to, peak, kills, razed, heat, level }], outs: [{ tick, name }], razed: [{ tick, n }],
 * hqs: [{ tick, message, id }] (id: the building's), firstKill, last }. A fight is a stretch where units and buildings fall much
 * faster than the match's quiet pace; level (0 to 1) is how it compares with the fiercest one.
 */
export function momentsOf(events, last) {
  const n = Math.floor(Math.max(0, last) / BIN) + 1;
  const kills = new Uint16Array(n), down = new Uint16Array(n);
  const outs = [], hqs = [];
  let firstKill = null;
  for (const ev of events || []) {
    const b = Math.max(0, Math.min(n - 1, Math.floor(ev.tick / BIN)));
    if (ev.kind === 'UnitKilled') {
      kills[b]++;
      if (!firstKill || ev.tick < firstKill.tick) firstKill = ev;
    } else if (ev.kind === 'BuildingDestroyed') {
      down[b]++;
      if (HQ.test(ev.message)) hqs.push({ tick: ev.tick, message: String(ev.message), id: ev.entityId ?? null });
    } else if (ev.kind === 'PlayerEliminated') {
      outs.push({ tick: ev.tick, name: String(ev.message ?? '').replace(OUT, '') });
    }
  }
  outs.sort((a, b) => a.tick - b.tick);
  hqs.sort((a, b) => a.tick - b.tick);
  const heat = (i) => (i < 0 || i >= n ? 0 : kills[i] + 3 * down[i]);
  const near = (i) => heat(i - 1) + heat(i) + heat(i + 1);
  let top = 0;
  for (let i = 0; i < n; i++) top = Math.max(top, near(i));
  const floor = Math.max(8, top * 0.25);
  let fights = [];
  for (let i = 0; i < n; i++) {
    if (near(i) < floor || !heat(i)) continue;
    const open = fights[fights.length - 1];
    if (open && i - open.end <= 3) open.end = i;   // a lull of a couple of buckets is the same fight
    else fights.push({ start: i, end: i });
  }
  fights = fights.map(({ start, end }) => {
    const f = { from: start * BIN, to: Math.min(last, (end + 1) * BIN - 1), kills: 0, razed: 0, heat: 0 };
    let hot = start;   // peak: the tick its hottest stretch begins (matchhighlight.js shows it again)
    for (let i = start; i <= end; i++) { f.kills += kills[i]; f.razed += down[i]; f.heat += heat(i); if (heat(i) > heat(hot)) hot = i; }
    f.peak = Math.min(last, hot * BIN);
    return f;
  });
  if (fights.length > MAX_FIGHTS) {
    fights = fights.sort((a, b) => b.heat - a.heat).slice(0, MAX_FIGHTS).sort((a, b) => a.from - b.from);
  }
  const fiercest = Math.max(1, ...fights.map((f) => f.heat));
  for (const f of fights) f.level = f.heat / fiercest;
  const razed = [];
  for (let i = 0; i < n; i++) if (down[i]) razed.push({ tick: Math.min(last, i * BIN + BIN / 2), n: down[i] });
  return { fights, outs, razed, hqs, firstKill, last };
}

const LEAD_IN = 6;   // ticks before a fight's first blow that a jump to it lands

/**
 * Where the next-fight (dir 1) or previous-fight (dir -1) key goes from tick: a little before the fight
 * starts, or null when there is none that way. Back, well into a fight, is that fight's start again.
 */
export function fightFrom(moments, tick, dir) {
  const fights = moments?.fights || [];
  const f = dir > 0 ? fights.find((x) => x.from > tick + LEAD_IN + 1) : [...fights].reverse().find((x) => x.from < tick - 2 * LEAD_IN);
  return f ? Math.max(0, f.from - LEAD_IN) : null;
}

/** What a fight cost, in words. */
export const fell = (f) => [
  `${fmt(f.kills)} ${say('units', 'badgers')} fell`,
  f.razed ? `${fmt(f.razed)} building${f.razed === 1 ? '' : 's'}` : '',
].filter(Boolean).join(', ');

/**
 * The marks under a replay's scrubber: fights as bars (fiercer is stronger), eliminations as tall marks,
 * buildings lost as short ones. One picture, stretched to the scrubber's width.
 */
export function markerStrip(moments) {
  const { fights, outs, razed, last } = moments;
  const x = (tick) => ((tick / Math.max(1, last)) * 1000).toFixed(1);
  return html`<svg class="scrub-marks" viewBox="0 0 1000 14" preserveAspectRatio="none" aria-hidden="true">
    ${fights.map((f) => html`<rect class="mk-fight" x="${x(f.from)}" y="1" width="${Math.max(4, x(f.to) - x(f.from)).toFixed(1)}" height="6"
      style="opacity:${(0.35 + 0.65 * f.level).toFixed(2)}"><title>${say('Fight', 'Brawl')}, ticks ${fmt(f.from)} to ${fmt(f.to)}: ${fell(f)}</title></rect>`)}
    ${razed.map((r) => html`<line class="mk-razed" x1="${x(r.tick)}" x2="${x(r.tick)}" y1="${r.n > 2 ? 8 : 10}" y2="14"><title>Tick ${fmt(r.tick)}: ${r.n} building${r.n === 1 ? '' : 's'} lost</title></line>`)}
    ${outs.map((o) => html`<line class="mk-out" x1="${x(o.tick)}" x2="${x(o.tick)}" y1="0" y2="14"><title>Tick ${fmt(o.tick)}: ${badgerize(o.name)} is out</title></line>`)}
  </svg>`;
}

/**
 * The handful of moments the end screen offers to watch again, in order: { tick, label, text }. lead is
 * the tick the winner went ahead for good, when the scores over time are known (matchseries.js).
 */
export function keyMoments(moments, { lead = null, winner = '' } = {}) {
  if (!moments) return [];
  const { fights, outs, hqs, firstKill, last } = moments;
  const list = [];
  if (firstKill) list.push({ tick: firstKill.tick, label: 'First blood', text: badgerize(firstKill.message) });
  if (hqs.length) list.push({ tick: hqs[0].tick, label: say('The first Command Center falls', 'The first HQ falls'), text: badgerize(hqs[0].message) });
  if (outs.length > 1) list.push({ tick: outs[0].tick, label: 'First out', text: `${badgerize(outs[0].name)} lost every ${say('Command Center', 'HQ')}` });
  const biggest = fights.reduce((a, b) => (a && a.heat >= b.heat ? a : b), null);
  if (biggest) list.push({ tick: biggest.from, label: say('The biggest fight', 'The biggest brawl'), text: `Ticks ${fmt(biggest.from)} to ${fmt(biggest.to)}: ${fell(biggest)}` });
  if (lead != null && lead > (firstKill?.tick ?? 0) && winner) list.push(   // before the first blow, a lead is only who built first
    { tick: lead, label: 'The lead changes for good', text: `${winner} goes ahead and stays there` });
  const final = outs[outs.length - 1];
  if (final) list.push({ tick: final.tick, label: outs.length > 1 ? 'The last one out' : 'Knocked out', text: `${badgerize(final.name)} lost every ${say('Command Center', 'HQ')}` });
  // Each a few ticks early, so pressing one shows it coming; two on top of each other are one.
  const seen = [];
  return list.sort((a, b) => a.tick - b.tick)
    .map((m) => ({ ...m, at: Math.max(0, Math.min(last, m.tick) - LEAD_IN) }))
    .filter((m) => (seen.some((t) => Math.abs(t - m.tick) < 4) ? false : seen.push(m.tick)));
}

/** A live match's events as they come, kept for the end screen (a replay has them all in its manifest). */
export function momentLog() {
  const events = [];
  let newest = -1;
  return {
    events,
    add(list) {
      let top = newest;
      for (const ev of list || []) {
        if (ev.tick <= newest) continue;   // a reconnect resends the last ticks
        if (ev.kind === 'UnitKilled' || ev.kind === 'BuildingDestroyed' || ev.kind === 'PlayerEliminated') events.push(ev);
        top = Math.max(top, ev.tick);
      }
      newest = top;
    },
  };
}

/** The address of a moment in a replay. */
export const momentLink = (matchId, tick) => `${location.origin}${location.pathname}${location.search}#/match/${matchId}?t=${tick}`;
