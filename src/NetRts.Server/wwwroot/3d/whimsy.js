// 3D match view: small things for whoever looks closely. None of it is in the rule book and none of it
// changes a match: it is all read off the frames, so a replay shows the same.
//
//   - A worker with nothing to do for a long while sits down, then lies down and sleeps.
//   - A Snow Mobile left parked gets a ticket under its wiper.
//   - Scouts of two teams that pass without a fight tip their hats.
//   - One unit in a hundred goes down with a much longer cry than the rest.
//   - Whoever knocks down a Compost Heap takes its flies along.
//   - A Makerspace studying after dark has a screen lit and a pizza box outside.
//   - In a match's last hundred ticks the coffee is on in every Housing block.
//   - The Fairview mammoth turns its skull to watch the fighting, and Moroni's turkeys bolt when
//     something blows up near them.
//   - Whoever comes back for a last stand comes in a cap, and throws it if the stand holds.
//
// The things themselves are props.js; a worker's sitting and lying is posed in unitframe.js (`rest`).
import * as THREE from 'three';
import { Props } from './props.js';

const SIT_AFTER = 30, LIE_AFTER = 80;     // ticks a worker has stood idle
const TICKET_AFTER = 60;                  // ticks a Snow Mobile has stood parked
const FINALS = 100;                       // the last ticks of a match
const WAIL_ONE_IN = 100;
const HAT_REACH = 1.6, PARTED = 3.2;      // tiles: scouts this near greet each other; this far apart, they have parted
const HAT_MS = 1800, TOSS_MS = 1700, Z_MS = 2400, Z_EVERY = 2600;
const FLIES = 7, FLIES_MS = 45000, SWARMS = 6;
const SCARE_REACH = 22, FLEE_MS = 2600, SCARE_MS = 7000;   // tiles from the farm; how long the turkeys run, and are out
const SHOWN = 32;                         // sleepers, and tickets, at a time
const CROWN = { Soldier: 0.46, Scout: 0.55 };   // where a hat sits on the theme's models (models.js), below a crest or a pennant

const v = new THREE.Vector3();
const rand = (a, b) => a + Math.random() * (b - a);
/** The same units every time a match is watched, with nothing random about it. */
const chosen = (id, oneIn) => (Math.imul(id, 0x9e3779b1) >>> 0) % oneIn === 0;
const hidden = (view, e) => view.vision != null && e.owner !== view.vision && !view.visibleTo(e.x, e.y);

const fresh = (view) => ({
  props: new Props(view.scene), seen: null, tick: -1,
  idle: new Map(),              // unit id -> { since, x, y }: standing where it is with nothing to do
  ids: new Set(), spare: new Set(),
  sleepers: [], ticketed: [], labs: [], halls: [],
  capped: new Map(),            // unit id -> owner, of those in a cap
  heaps: new Map(),             // Compost Heaps standing at the last tick
  met: new Set(),               // pairs of scouts that have greeted and not yet parted
  tips: [], tosses: [], swarms: [], zs: [],
  nextSteam: 0, heard: 0, scare: null, flock: null, birds: null,
});

/** A jump through the replay: nobody has been idle, nothing is in the air. */
function reset(view, w) {
  for (const a of view.units.values()) a.rest = 0;
  w.idle.clear(); w.ids.clear(); w.met.clear(); w.capped.clear(); w.heaps.clear();
  w.tips.length = w.tosses.length = w.swarms.length = w.zs.length = 0;
  w.scare = null;
}

/** How many ticks a unit has stood where it is with nothing to do. */
function idleFor(w, u, tick) {
  if (u.activity !== 'Idle') { w.idle.delete(u.id); return 0; }
  const e = w.idle.get(u.id);
  if (e && e.x === u.x && e.y === u.y) return tick - e.since;
  w.idle.set(u.id, { since: tick, x: u.x, y: u.y });
  return 0;
}

/** Where a unit's head is in the picture just now, or null when it isn't drawn. */
function head(view, id) {
  const a = view.units.get(id);
  if (!a?.pos || view.now() - view.lag < a.bornT || hidden(view, a.u)) return null;
  const def = view.unitDef(a.u), s = (def.scale || 1) * a.scale * view.unitScale * view.farScale;
  const y = view.terrain.groundAt(a.pos.x, a.pos.z), crown = (!view.formics.has(a.u.owner) && CROWN[a.u.type]) || def.height;
  return { a, x: a.pos.x, y, z: a.pos.z, s, top: y + crown * s, yaw: a.yaw, tall: def.height * s };
}

/** Scouts of different teams that come near and aren't fighting: once each time they meet. */
function greet(view, w, scouts) {
  const near = new Set();
  for (let i = 0; i < scouts.length; i++) {
    for (let j = i + 1; j < scouts.length; j++) {
      const a = scouts[i], b = scouts[j];
      if (a.owner === b.owner) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > PARTED) continue;
      const key = a.id < b.id ? `${a.id}:${b.id}` : `${b.id}:${a.id}`;
      near.add(key);
      if (d > HAT_REACH || w.met.has(key) || a.activity === 'Attacking' || b.activity === 'Attacking') continue;
      w.met.add(key);
      for (const id of [a.id, b.id]) view.later(() => w.tips.push({ id, t0: view.now() }));
    }
  }
  for (const key of w.met) if (!near.has(key)) w.met.delete(key);
}

/** What changed between one tick's frame and the next. `live` is false for a jump through the replay. */
function tick(view, w, s, now, live) {
  const ids = w.spare, scouts = [], capped = new Map(), heaps = new Map();
  ids.clear();
  w.sleepers.length = w.ticketed.length = 0;
  for (const u of s.units) {
    ids.add(u.id);
    if (u.type === 'Worker') {
      const n = idleFor(w, u, s.tick), a = view.units.get(u.id);
      if (a) a.rest = n >= LIE_AFTER ? 2 : n >= SIT_AFTER ? 1 : 0;
      if (n >= LIE_AFTER && w.sleepers.length < SHOWN) w.sleepers.push(u.id);
    } else if (u.type === 'Trebuchet') {
      if (view.badger && idleFor(w, u, s.tick) >= TICKET_AFTER && w.ticketed.length < SHOWN) w.ticketed.push(u.id);
    } else if (u.type === 'Scout' && scouts.length < 64) scouts.push(u);
    if (u.effects?.includes('alumni')) capped.set(u.id, u.owner);
  }
  if (view.badger) for (const b of s.buildings) if (b.type === 'Farm') heaps.set(b.id, b);
  if (live) {
    greet(view, w, scouts);
    if (view.vision == null) {
      // The long cry: for one in a hundred of those that were here a tick ago and aren't now.
      for (const id of w.ids) {
        const a = !ids.has(id) && chosen(id, WAIL_ONE_IN) && view.units.get(id);
        if (a?.pos && !view.unitDef(a.u).vehicle) { const p = view.ground(a.pos.x, a.pos.z); view.later(() => view.sound('wail', p, 0.9)); }
      }
      // A Compost Heap gone: its flies go with the nearest of those who were at it.
      for (const [id, heap] of w.heaps) {
        if (heaps.has(id)) continue;
        let by = null, reach = 9;
        for (const u of s.units) {
          const d = u.owner !== heap.owner && u.activity === 'Attacking' ? Math.hypot(u.x - heap.x, u.y - heap.y) : reach;
          if (d < reach) { reach = d; by = u; }
        }
        if (!by) continue;
        w.swarms = w.swarms.filter((x) => x.id !== by.id).slice(1 - SWARMS);
        w.swarms.push({ id: by.id, until: now + FLIES_MS });
      }
    }
    // The stand held (there is a Command Center again): off come the caps.
    for (const [id, owner] of w.capped) {
      if (capped.has(id) || !ids.has(id) || !s.buildings.some((b) => b.owner === owner && b.type === 'CommandCenter')) continue;
      view.later(() => { const h = head(view, id); if (h) w.tosses.push({ x: h.x, y: h.top, z: h.z, s: h.s, yaw: h.yaw, t0: view.now() }); });
    }
  }
  w.spare = w.ids; w.ids = ids; w.capped = capped; w.heaps = heaps;
  w.labs = s.buildings.filter((b) => b.type === 'TechLab' && b.completed && b.research).slice(0, 12);
  const finals = view.badger && !s.outcome && s.maxTicks > 0 && s.maxTicks - s.tick <= FINALS;
  w.halls = finals ? s.buildings.filter((b) => b.type === 'Barracks' && b.completed).slice(0, 24) : [];
  if (s.tick % 32 === 0) for (const id of w.idle.keys()) if (!ids.has(id)) w.idle.delete(id);
}

/** Things worn and carried: z's over the sleepers, tickets, caps on heads and in the air, hats, flies. */
function onUnits(view, w, now) {
  const P = w.props, cam = view.camera;
  for (const id of w.sleepers) {
    const h = head(view, id);
    if (!h || h.a.down < 1.7) continue;
    const beat = Math.floor((now + id * 517) / Z_EVERY);
    if (h.a.zBeat === beat || w.zs.length >= 40) continue;
    h.a.zBeat = beat;
    // The sleeper lies over to its left, so that is where its head is.
    w.zs.push({ x: h.x - Math.cos(h.yaw) * h.tall * 0.85, y: h.y + 0.2 * h.s, z: h.z + Math.sin(h.yaw) * h.tall * 0.85, s: h.s, t0: now, lean: id % 2 ? 1 : -1 });
  }
  w.zs = w.zs.filter((z) => now - z.t0 < Z_MS);
  for (const z of w.zs) {
    const t = (now - z.t0) / Z_MS;
    P.facing('z', z.x + z.lean * t * 0.16 * z.s, z.y + t * 0.6 * z.s, z.z, (0.35 + 0.6 * t) * z.s * Math.min(1, (1 - t) * 4), cam);
  }
  for (const id of w.ticketed) {
    const h = head(view, id);
    if (!h) continue;
    const sin = Math.sin(h.yaw), cos = Math.cos(h.yaw), side = 0.066 * h.s, fwd = 0.218 * h.s;   // on the windscreen (models.js)
    P.put('ticket', h.x + cos * side + sin * fwd, h.y + 0.335 * h.s, h.z - sin * side + cos * fwd, h.yaw, h.s, -0.12);
  }
  for (const id of w.capped.keys()) {
    const h = head(view, id);
    if (h) P.put('cap', h.x, h.top - 0.01 * h.s, h.z, h.yaw, h.s);
  }
  w.tosses = w.tosses.filter((c) => now - c.t0 < TOSS_MS);
  for (const c of w.tosses) {
    const t = (now - c.t0) / 1000;
    P.put('cap', c.x, c.y + (2.6 * t - 1.6 * t * t) * c.s, c.z, c.yaw + t * 9, c.s, t * 7);
  }
  w.tips = w.tips.filter((t) => now - t.t0 < HAT_MS);
  for (const tip of w.tips) {
    const h = head(view, tip.id);
    if (!h) continue;
    const up = Math.sin(Math.PI * (now - tip.t0) / HAT_MS);   // off the head, forward, and back
    P.put('hat', h.x, h.top - 0.01 * h.s + up * 0.16 * h.s, h.z, h.yaw, h.s * Math.min(1, up * 4), up * 0.9);
  }
  w.swarms = w.swarms.filter((x) => now < x.until && view.units.has(x.id));
  for (const swarm of w.swarms) {
    const h = head(view, swarm.id);
    if (!h) continue;
    for (let i = 0; i < FLIES; i++) {
      const t = now * 0.004 + i * 2.4 + swarm.id, r = (0.14 + 0.07 * Math.sin(t * 0.7 + i)) * h.s;
      P.put('fly', h.x + Math.cos(t * 1.9 + i) * r, h.top + (0.04 + 0.06 * Math.sin(t * 2.3 + i * 1.7)) * h.s, h.z + Math.sin(t * 1.6 + i * 0.6) * r, t, h.s);
    }
  }
}

/** A late night at the Makerspace, and the coffee on for finals. */
function onBuildings(view, w, now, dt) {
  const P = w.props, T = view.terrain, k = view.buildingScale;
  if (view.mood?.windows > 1) {
    for (const b of w.labs) {
      if (hidden(view, b)) continue;
      const x = b.x + 0.5, z = b.y + 0.5, yaw = view.buildings.get(b.id)?.yaw ?? 0;
      const at = (turn, out) => v.set(x + Math.sin(yaw + turn) * out * k, 0, z + Math.cos(yaw + turn) * out * k);
      at(0.45, 0.345);   // on the glass band (models.js), a little to one side of the front
      P.put('screen', v.x, T.heightAt(x, z) + 0.36 * k, v.z, yaw + 0.45, k);
      // Somebody's screen: blue against the lamps' yellow, never the same for long.
      const lit = 0.7 + 0.5 * Math.sin(now * 0.011 + b.id) * Math.sin(now * 0.027 + b.id * 2.3) + (Math.sin(now * 0.05 + b.id) > 0.9 ? 0.8 : 0);
      P.tint('screen', 0.25 * lit, 0.7 * lit, 2.4 * lit);
      at(-0.35, 0.58);
      P.put('pizza', v.x, T.heightAt(v.x, v.z), v.z, yaw + 0.6, k);
    }
  }
  if (w.halls.length && dt > 0 && now >= w.nextSteam) {
    w.nextSteam = now + Math.max(40, 320 / w.halls.length);
    const b = w.halls[Math.floor(Math.random() * w.halls.length)];
    if (!hidden(view, b)) {
      const x = b.x + 0.5 + rand(-0.15, 0.15), z = b.y + 0.5 + rand(-0.15, 0.15);
      const top = T.heightAt(x, z) + view.models.building('Barracks', b.owner).height * k;
      view.effects.soft.emit(x, top, z, rand(-0.04, 0.04), rand(0.16, 0.3), rand(-0.04, 0.04),
        { life: rand(1.6, 2.4), size: rand(0.14, 0.2), grow: 1.1, color: [1.5, 1.5, 1.55], alpha: 0.55, drag: 0.5 });
    }
  }
}

/** Off the field: the mammoth watches the fighting, and the turkeys keep to their yard until something goes off. */
function onLandmarks(view, w, now, dt) {
  const T = view.terrain, skull = T.watcher, F = T.flock;
  if (skull) {
    const spot = view.hotspot();
    let want = 0;
    if (spot) {
      skull.parent.worldToLocal(v.set(spot.x, skull.parent.position.y, spot.z));
      want = THREE.MathUtils.clamp(Math.atan2(skull.position.z - v.z, v.x - skull.position.x), -1.1, 1.1);
    }
    skull.rotation.y += (want - skull.rotation.y) * Math.min(1, dt * 1.2);
  }
  if (!F) return;
  if (w.flock !== F) {
    w.flock = F;
    w.birds = F.birds.map(([x, z, yaw]) => ({ hx: x, hz: z, x, z, yaw, home: yaw }));
    w.scare = null;
  }
  for (const h of view.hotspots) {
    if (h.t <= w.heard) continue;
    w.heard = h.t;
    F.mesh.worldToLocal(v.set(h.x, F.mesh.position.y, h.z));
    if (Math.hypot(v.x, v.z) * F.scale > SCARE_REACH) continue;
    w.scare = { x: v.x, z: v.z, t0: now };
    view.sound('gobble', F.mesh.position, 1);
  }
  const scare = w.scare, age = scare ? now - scare.t0 : Infinity;
  if (age > SCARE_MS) w.scare = null;
  w.birds.forEach((b, i) => {
    let hop = Math.max(0, Math.sin(now * 0.003 + i * 1.7) - 0.9) * 0.2;   // pecking about
    if (age < FLEE_MS) {
      // Away from the bang, each a little off the straight line, slowing as it tires.
      const a = Math.atan2(b.x - scare.x, b.z - scare.z) + Math.sin(i * 12.9898) * 0.9, step = 1.5 * (1 - 0.5 * age / FLEE_MS) * dt;
      b.x += Math.sin(a) * step; b.z += Math.cos(a) * step; b.yaw = a;
      hop = Math.abs(Math.sin(now * 0.02 + i)) * 0.09;
    } else if (b.x !== b.hx || b.z !== b.hz) {
      // And back to where it stood.
      const dx = b.hx - b.x, dz = b.hz - b.z, d = Math.hypot(dx, dz), step = 0.7 * dt;
      if (d <= step) { b.x = b.hx; b.z = b.hz; b.yaw = b.home; }
      else { b.x += dx / d * step; b.z += dz / d * step; b.yaw = Math.atan2(dx, dz); hop = Math.abs(Math.sin(now * 0.012 + i)) * 0.03; }
    }
    F.mesh.localToWorld(v.set(b.x, 0, b.z));
    w.props.put('turkey', v.x, T.heightAt(v.x, v.z) + hop * F.scale, v.z, b.yaw + F.mesh.rotation.y, F.scale);
  });
}

/** Every frame, after the units and buildings are posed. dt in seconds of the match (0 while it is paused). */
export function updateWhimsy(view, now, dt) {
  const s = view.state;
  if (!s || !view.terrain) return;
  let w = view.whimsy;
  if (!w || w.props.group.parent !== view.scene) w = view.whimsy = fresh(view);
  if (w.seen !== s) {
    const live = s.tick > w.tick && s.tick - w.tick <= 8 && w.tick >= 0;
    if (!live && s.tick !== w.tick) reset(view, w);
    tick(view, w, s, now, live);
    w.seen = s;
    w.tick = s.tick;
  }
  w.props.begin();
  onUnits(view, w, now);
  onBuildings(view, w, now, dt);
  onLandmarks(view, w, now, dt);
  w.props.end();
}
