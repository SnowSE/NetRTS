// Turns the recordings (data/<name>.json, from record.mjs and bots/rec-bot.mjs) into the scripts the page
// loads (data/<name>.js), without what the commercial never shows. Only the fog shot's match keeps what
// each player can see.  node compact.mjs [name ...]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const FOG = new Set(['after']);
// Long matches are cut off after the last tick the commercial shows (see the shots in promo.js).
const LAST = { four: 520, ring16: 380 };
const names = process.argv.length > 2 ? process.argv.slice(2) : ['before', 'after', 'fixed', 'duel', 'four', 'ring16'];
for (const name of names) {
  if (!existsSync(`data/${name}.json`)) { console.log(name, 'not recorded'); continue; }
  const d = JSON.parse(readFileSync(`data/${name}.json`));
  const frames = d.frames.slice(0, LAST[name] ?? Infinity).map((f) => ({
    tick: f.tick, status: f.status, tickIntervalMs: 1000,
    players: f.players.map(({ visibility, ...p }) => (FOG.has(name) ? { ...p, visibility } : p)),
    units: f.units.map(({ destination, ...u }) => u),
    buildings: f.buildings.map(({ rally, ...b }) => b),
    resources: f.resources, shells: f.shells, towerShots: f.towerShots, events: f.events, outcome: f.outcome,
  }));
  const out = `window.MATCHES=window.MATCHES||{};window.MATCHES[${JSON.stringify(name)}]=` + JSON.stringify({ map: d.map, frames, result: d.result }) + ';';
  writeFileSync(`data/${name}.js`, out);
  console.log(name, frames.length, 'frames', (out.length / 1e6).toFixed(1), 'MB');
}
