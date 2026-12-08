// A rule in a few plain words, for the phone's one-line rows, the Watch tab's rule line and the result:
// what it does ("Build a Co-op Store"), when ("workers < 16"), its picture, and the bot's why without its
// "Firing: " / "Ready, but " / "Not now: " start.
import { html, raw } from '../util.js';
import { ORE, upgradeName } from '../lore.js';
import { byDefault, unitWord, bWord, TARGETS, WHO, SITES, SCOUT_TARGETS } from './program.js';
import { condParts } from './editor-parts.js';

const label = (list, v) => list().find(([k]) => k === v)?.[1] ?? v;
const cap = (s) => s.replace(/^./, (c) => c.toUpperCase());

/** One step in words: "Train a worker", "Attack the enemy base with 50%". */
export function stepWords(a) {
  switch (a?.kind) {
    case 'train': return `Train a ${unitWord(a.unit)}`;
    case 'trainMix': return `Train in turn: ${(a.units || []).map((u) => unitWord(u)).join(', ')}`;
    case 'trainCounter': return 'Train what beats their army';
    case 'build': return `Build a ${bWord(a.building)}${a.site && a.site !== byDefault('site') ? ` ${label(SITES, a.site)}` : ''}`;
    case 'research': return `Take ${upgradeName(a.upgrade)}`;
    case 'attack': {
      const who = a.who && a.who !== byDefault('who') ? ` with ${label(WHO, a.who)}` : '';
      const part = a.percent && a.percent < 100 ? ` with ${a.percent}%${who ? ` of ${label(WHO, a.who)}` : ''}` : who;
      return `Attack ${label(TARGETS, a.target ?? byDefault('target'))}${part}`;
    }
    case 'defend': return `Defend with ${label(WHO, a.who ?? byDefault('who'))}`;
    case 'retreat': return `Bring home ${label(WHO, a.who ?? byDefault('who'))}`;
    case 'scout': return a.target === 'explore' ? `Send a scout to explore` : 'Send a scout to find the enemy base';
    case 'expand': return `Expand to new ${ORE}`;
    case 'setSwitch': return `Turn ${a.name} ${a.on === false ? 'off' : 'on'}`;
    default: return cap(String(a?.kind ?? '?'));
  }
}

/** What a rule does: its steps, joined with "then". */
export const ruleTitle = (r) => (r?.do?.length ? r.do.map((a, j) => (j ? stepWords(a).replace(/^./, (c) => c.toLowerCase()) : stepWords(a))).join(', then ') : 'Nothing yet');

// A check's inputs as their plain values, for condParts.
const TEXT = {
  live: false,
  select: (path, field, value, options) => `${String(options.find(([v]) => String(v) === String(value))?.[1] ?? value).split(': ')[0]} `,
  number: (path, value) => `${value} `,
};
/** The words of some markup, as plain text. */
export const plain = (h) => String(h?.__html ?? h).replace(/<[^>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, '\'').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();

/** When a rule runs, in words: "workers < 16", "Attack! is on, or fighters ≥ 16". Empty for "every tick". */
export function condText(program, c) {
  if (!c || c.kind === 'always') return '';
  if (c.kind === 'and' || c.kind === 'or') return `${condText(program, c.a) || 'every tick'}, ${c.kind} ${condText(program, c.b) || 'every tick'}`;
  if (c.kind === 'not') return `not (${condText(program, c.a) || 'every tick'})`;
  if (c.kind === 'switch') return `${c.name} is on`;
  const { label: l, fields } = condParts(program, c, '', TEXT);
  return plain(`${l} ${plain(fields)}`);
}

/** The bot's why for a rule, without the state it starts with (the badge and the color say that). */
export const shortWhy = (why) => cap(String(why ?? '').replace(/^(Firing: |Ready, but |Not now: )/, ''));

// Line pictures (24 × 24, stroked) for what has no unit or building art.
const LINE = {
  attack: '<path d="M14.5 17.5L3 6V3h3l11.5 11.5"/><path d="M13 19l6-6M16 16l4 4M19 21l2-2"/><path d="M9.5 17.5L21 6V3h-3L6.5 14.5"/><path d="M11 19l-6-6M8 16l-4 4M5 21l-2-2"/>',
  defend: '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/>',
  retreat: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/>',
  scout: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  expand: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  setSwitch: '<rect x="2" y="7" width="20" height="10" rx="5"/><circle cx="16" cy="12" r="3"/>',
  trainCounter: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
  research: '<path d="M9 3h6"/><path d="M10 3v6l-5.6 9.7A1.5 1.5 0 0 0 5.7 21h12.6a1.5 1.5 0 0 0 1.3-2.3L14 9V3"/><path d="M7.5 15h9"/>',
  enemy: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>',
  count: '<path d="M4 20h16"/><path d="M7 20v-6M12 20V8M17 20v-9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
export const lineIcon = (name, size = 24) => raw(`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LINE[name] ?? LINE.plus}</svg>`);

/** A unit or building's picture from the pick-up game, if it has one. */
const ART = new Set(['Worker', 'Soldier', 'Archer', 'Scout', 'Trebuchet', 'Barracks', 'ResourceDepot', 'TechLab', 'GuardTower', 'SiegeWorkshop']);
export const artFor = (type) => (ART.has(type) ? `/images/pickup/${type}.webp` : null);

/** The picture for a step: its unit's or building's art, else a line picture. */
export function stepArt(a, size = 34) {
  const src = a?.kind === 'train' ? artFor(a.unit) : a?.kind === 'trainMix' ? artFor(a.units?.[0]) : a?.kind === 'build' ? artFor(a.building) : null;
  if (src) return html`<img src="${src}" width="${size}" height="${size}" alt="" loading="lazy">`;
  const name = ['train', 'trainMix', 'build'].includes(a?.kind) ? 'count' : a?.kind;
  return lineIcon(name in LINE ? name : 'plus', Math.round(size * 0.82));
}
