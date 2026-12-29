// 3D match view: what the field shows for things the rule book leaves out. A unit under one of them wears
// a ring of its color; the bell tolls from its owner's towers; the letter on the hill takes a team's
// color; and one night a year there are fireworks. All of it is read off the frames, so replays show it.
import * as THREE from 'three';
import { teamOf, teamRGB } from './team.js';

const RINGS = { bell: new THREE.Color('#ffc94a'), alumni: new THREE.Color('#f6f1e4'), grit: new THREE.Color('#ff4a3a') };
const GOLD = [1.0, 0.79, 0.29], RED = [1.0, 0.29, 0.23];
const FOUNDED = 1888, SHOW = 16000;
const SKY = [[1.7, 0.22, 0.18], [0.2, 0.6, 1.8], [1.7, 1.2, 0.15], [0.2, 1.6, 0.4], [1.5, 0.25, 1.4], [1.5, 1.5, 1.4]];
const col = new THREE.Color(), v = new THREE.Vector3();
const rand = (a, b) => a + Math.random() * (b - a);

/** The ring a unit under an effect wears (unitframe.js), or null. */
export function effectRing(u) {
  const fx = u.effects;
  return fx ? RINGS[fx.find((e) => RINGS[e])] ?? null : null;
}

/** A rocket's burst high over p: a ball of stars that droop, a flash on the ground below, a crack. */
function burst(view, p, rgb) {
  const fx = view.effects, n = 80, speed = rand(3.2, 4.8);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, up = Math.random() * 2 - 1, out = Math.sqrt(1 - up * up) * speed * rand(0.85, 1);
    fx.glow.emit(p.x, p.y, p.z, Math.cos(a) * out, up * speed, Math.sin(a) * out,
      { life: rand(1.3, 2.2), size: rand(0.16, 0.26), color: i % 6 ? rgb : [1.9, 1.8, 1.6], gravity: 1.8, drag: 1.7 });
  }
  fx.glow.emit(p.x, p.y, p.z, 0, 0, 0, { life: 0.22, size: 5, color: rgb, alpha: 0.6 });
  view.lights.flash({ x: p.x, y: p.y - 2, z: p.z }, 22, 0.5, 14);
  view.audio?.sfx('firework', 0.5, Math.max(-1, Math.min(1, v.copy(p).project(view.camera).x * 0.7)));
}

/** One rocket from the ground at (x, z): it climbs on a trail of sparks, and bursts. */
function rocket(view, c, x, z, now) {
  const g = view.ground(x, z), top = rand(4, 6.5), rgb = SKY[Math.floor(Math.random() * SKY.length)];
  view.effects.glow.emit(g.x, g.y + 0.2, g.z, 0, top / 0.55, 0, { life: 0.55, size: 0.14, color: [2.2, 1.7, 0.9] });
  c.shows.push({ t: now + 550, fn: () => burst(view, { x: g.x, y: g.y + top, z: g.z }, rgb) });
}

/** What changed between one tick's frame and the next. `live` is false for a jump through the replay, which is shown without ceremony. */
function tick(view, c, s, now, live) {
  const bell = new Set(), alumni = new Set(), grit = new Set();
  for (const u of s.units) {
    if (!u.effects) continue;
    if (u.effects.includes('bell')) bell.add(u.owner);
    if (u.effects.includes('alumni')) { if (live && !c.alumni.has(u.id)) view.effects.spawn(view.ground(u.x + 0.5, u.y + 0.5), GOLD); alumni.add(u.id); }
    if (u.effects.includes('grit')) grit.add(u.id);
  }
  if (live) {
    // The bell: three strokes, each a ring of light rolling out from every tower its owner has.
    for (const owner of bell) {
      if (c.bell.has(owner)) continue;
      const towers = s.buildings.filter((b) => b.owner === owner && b.type === 'GuardTower' && b.completed);
      for (let i = 0; i < 3; i++) {
        c.shows.push({ t: now + i * 900, fn: () => {
          view.audio?.sfx('bell', 0.7, 0);
          for (const b of towers) view.effects.ring(view.ground(b.x + 0.5, b.y + 0.5), GOLD, 7, 1.4, 0.55);
        } });
      }
    }
    // A unit that was past caring and has just proved it.
    for (const id of c.grit) {
      const u = !grit.has(id) && view.units.get(id)?.u;
      if (!u) continue;
      const p = view.ground(u.x + 0.5, u.y + 0.5);
      view.effects.ring(p, RED, 1.1, 0.5, 0.9);
      view.effects.spark({ x: p.x, y: p.y + 0.3, z: p.z }, 10, [2.2, 0.8, 0.5], 1.2);
    }
    if (c.tick < FOUNDED && s.tick >= FOUNDED) c.showUntil = now + SHOW;
    if ((s.letterOwner ?? null) !== c.letter) c.letterT = now;
  }
  c.bell = bell; c.alumni = alumni; c.grit = grit; c.letter = s.letterOwner ?? null;
}

export function updateCustoms(view, now, dt) {
  const s = view.state;
  if (!s) return;
  const c = view.customs ??= { seen: null, tick: -1, bell: new Set(), alumni: new Set(), grit: new Set(), letter: null, letterT: -1e9, shows: [], showUntil: 0, next: 0 };
  if (c.seen !== s) {
    const live = s.tick > c.tick && s.tick - c.tick <= 8 && c.tick >= 0;
    // A jump through the replay ends whatever was going on (the same tick drawn again is not a jump).
    if (!live && s.tick !== c.tick) { c.shows.length = 0; c.showUntil = 0; }
    tick(view, c, s, now, live);
    c.seen = s;
    c.tick = s.tick;
  }
  if (c.shows.length) {
    const due = c.shows.filter((e) => e.t <= now);
    if (due.length) { c.shows = c.shows.filter((e) => e.t > now); for (const e of due) e.fn(); }
  }
  // Fireworks over every headquarters still standing.
  if (now < c.showUntil && now >= c.next && dt > 0) {
    c.next = now + rand(180, 520);
    const hqs = s.buildings.filter((b) => b.type === 'CommandCenter');
    const b = hqs[Math.floor(Math.random() * hqs.length)];
    if (b) rocket(view, c, b.x + 0.5 + rand(-2.5, 2.5), b.y + 0.5 + rand(-2.5, 2.5), now);
  }
  // The letter on the hill: plain until a team holds it, bright for a moment when it changes hands.
  const letter = view.terrain.letter;
  if (letter) {
    const mat = letter.material, held = c.letter != null, k = 1 - Math.exp(-3 * Math.max(dt, 0.016));
    mat.color.lerp(held ? teamOf(c.letter) : letter.userData.plain, k);
    const lit = held ? 0.5 + 2.5 * Math.max(0, 1 - (now - c.letterT) / 1800) : 0;
    mat.emissive.lerp(col.copy(held ? teamOf(c.letter) : letter.userData.plain).multiplyScalar(lit), k);
    if (held && now - c.letterT < 1800 && Math.random() < dt * 30) {
      const p = letter.userData.at;
      view.effects.glow.emit(p.x + rand(-2.6, 2.6), p.y + rand(0, 0.6), p.z + rand(-2.4, 2.4), 0, rand(0.6, 1.8), 0, { life: rand(0.6, 1.2), size: 0.08, color: teamRGB(c.letter), drag: 1 });
    }
  }
}
