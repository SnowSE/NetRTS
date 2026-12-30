// 3D match view: every unit, every frame. Where each one is between ticks, how it stands, walks, works and
// fights, and the instances, rings, icons and health bars that draw it. A match can have thousands of
// units, so this is the frame's hot loop: it asks the terrain's height grid rather than its noise, makes
// no objects per unit, and poses only the units the camera can see.
import * as THREE from 'three';
import { clamp } from './noise.js';
import { siegePose } from './siege.js';
import { winnerSlot, dance } from './celebrate.js';
import { effectRing } from './customs.js';
import { iconShape } from './icons.js';
import { teamOf, teamRGB } from './team.js';
import { NO_CUT } from './material.js';

const SHIELD_BLUE = new THREE.Color('#2f6bff');
const smooth = (t) => t * t * (3 - 2 * t);
/** Tiles past the edge of the picture a unit is still drawn from: its shadow reaches in; a fighter's arrows and blows reach further. */
const REACH = 3, REACH_FIGHTING = 7;

// Scratch, reused for every unit.
const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ'), v = new THREE.Vector3(), sc = new THREE.Vector3();
const ringCol = new THREE.Color(), inShot = new THREE.Frustum(), near = new THREE.Sphere();
const limbs3 = [0, 0, 0], bow2 = [0, 0];
const LIE_MS = 4600;   // how long the fallen stay on the field
const fallen = new THREE.Color();
const limbs = (a, b, c) => { limbs3[0] = a; limbs3[1] = b; limbs3[2] = c; return limbs3; };
const bow = (raise, pull) => { bow2[0] = raise; bow2[1] = pull; return bow2; };
const NONE = [];
const still = (out, at) => { out.x = at.x; out.z = at.z; out.vx = out.vz = 0; return out; };

/**
 * Where a unit is at render time rt, written into out: a Hermite curve through its recent positions with
 * Catmull-Rom tangents, so it eases into a move, flows through turns and eases out at the end. Also the
 * velocity (vx, vz), in tiles per millisecond; kx and kz, the stagger of a hit, start the frame at nothing.
 */
function unitPos(a, rt, out) {
  out.kx = out.kz = 0;
  const P = a.path, n = P.length;
  const last = P[n - 1];
  if (n === 1 || rt >= last.t) return still(out, last);
  if (rt <= P[0].t) return still(out, P[0]);
  let i = n - 2;
  while (i > 0 && P[i].t > rt) i--;
  const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
  const span = Math.max(1, p2.t - p1.t), u = (rt - p1.t) / span;
  const d01 = p0 === p1 ? span : Math.max(1, p1.t - p0.t), d23 = p3 === p2 ? span : Math.max(1, p3.t - p2.t);
  const k1 = span / (span + d01), k2 = span / (span + d23);
  const m1x = (p2.x - p0.x) * k1, m1z = (p2.z - p0.z) * k1;
  const m2x = (p3.x - p1.x) * k2, m2z = (p3.z - p1.z) * k2;
  const u2 = u * u, u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
  const d00 = 6 * u2 - 6 * u, d10 = 3 * u2 - 4 * u + 1, d01b = -6 * u2 + 6 * u, d11 = 3 * u2 - 2 * u;
  out.x = h00 * p1.x + h10 * m1x + h01 * p2.x + h11 * m2x;
  out.z = h00 * p1.z + h10 * m1z + h01 * p2.z + h11 * m2z;
  out.vx = (d00 * p1.x + d10 * m1x + d01b * p2.x + d11 * m2x) / span;
  out.vz = (d00 * p1.z + d10 * m1z + d01b * p2.z + d11 * m2z) / span;
  return out;
}

/**
 * What the view keeps for a unit between frames. Every field is here from the start: records that grew
 * their fields as they went (this one has walked, that one has fought) made the loop below slow to read.
 */
export function unitRecord(u, bornT) {
  const atk = (u.id * 0.618) % 1;
  return {
    id: u.id, u, path: [], pos: null, scale: 1, tx: 0, tz: 0, bornT, deathT: null, deathFx: false,
    yaw: (u.owner * 1.7) % (Math.PI * 2), unseen: false, idleT: 0, walk: u.id, leg: 0, arm: 0, raise: 0, rumble: 0,
    work: Math.random(), lastBlow: -1e9, atk, lastAtk: Math.floor(atk - 0.5),
    rest: 0, down: 0,   // whimsy.js: 1 to sit, 2 to lie down; and how far down it is by now
    tgt: null, aim: null, fireT: null, hitT: -1e9, strikeT: -1e9, hitFrom: null, markX: null, markZ: null, markDt: 0,
  };
}

/**
 * For a tick's units: a function that finds the nearest enemy unit within reach (in tiles) of one of them,
 * as { unit, d }. Reading through every unit for every fighter that asks is what a big battle can't
 * afford, so the units are sorted into 8-tile squares the first time anyone asks. Of several as near, the
 * first in the frame's order.
 */
export function enemyFinder(units) {
  let squares = null;
  return (u, reach) => {
    if (!squares) {
      squares = new Map();
      units.forEach((o, i) => {
        const k = (o.y >> 3) * 1024 + (o.x >> 3);
        let list = squares.get(k);
        if (!list) squares.set(k, list = []);
        list.push(i);
      });
    }
    let best = null, bd = Infinity, bi = Infinity;
    for (let sy = (u.y - reach) >> 3; sy <= (u.y + reach) >> 3; sy++) {
      for (let sx = Math.max(0, (u.x - reach) >> 3); sx <= (u.x + reach) >> 3; sx++) {
        for (const i of squares.get(sy * 1024 + sx) || NONE) {
          const o = units[i];
          if (o.owner === u.owner) continue;
          const d = Math.max(Math.abs(o.x - u.x), Math.abs(o.y - u.y));
          if (d <= reach && (d < bd || (d === bd && i < bi))) { bd = d; bi = i; best = o; }
        }
      }
    }
    return best && { unit: best, d: bd };
  };
}

/** Place and pose every unit for the frame at view time now, dt seconds after the last. */
export function updateUnits(view, now, dt) {
  const L = view.layers;
  for (const l of view.uLayers.values()) l.begin();
  L.nugget.begin();
  L.shield.begin();
  const bars = view.bars;
  view.rings.begin();
  bars.begin();
  const camPos = view.camera.position;
  const k = 1 - Math.exp(-12 * dt);
  const rt = now - view.lag;   // the moment the picture is showing
  const positions = view.positions, T = view.terrain, crowd = view.crowd;
  const frame = view.frameNo = (view.frameNo ?? 0) + 1;
  const winner = winnerSlot(view.state);
  for (const a of view.units.values()) {
    const id = a.id;
    // A unit missing from the newest frame falls once the picture reaches that frame.
    if (a.deathT != null && rt >= a.deathT) {
      view.units.delete(id);
      positions.delete(id);
      const p = unitPos(a, rt, a.pos ?? {});
      if (a.deathFx) {
        if (view.unitDef(a.u).vehicle) view.effects.explosion(view.ground(p.x, p.z), teamRGB(a.u.owner), false);
        else view.effects.death(view.ground(p.x, p.z), teamRGB(a.u.owner));
        const from = a.hitFrom && positions.get(a.hitFrom.id);
        view.corpses.push({ a, x: p.x, z: p.z, t0: now, away: from ? Math.atan2(p.x - from.x, p.z - from.z) : a.yaw + Math.PI });
      }
      if (view.followed === id) view.followedLost = { x: p.x, z: p.z, t: now };
      continue;
    }
    if (!a.pos) positions.set(id, a.pos = { x: 0, z: 0, vx: 0, vz: 0, kx: 0, kz: 0 });
    const p = unitPos(a, rt, a.pos);
    // Feet wear paths into the ground (groundmarks.js), a siege engine's wheels more so. A unit leaves
    // its mark every third frame, for the ground it covered since the last one.
    a.markDt = (a.markDt ?? 0) + dt;
    if ((frame + id) % 3 === 0) {
      if (a.markX != null && a.markDt > 0 && rt >= a.bornT) T.marks.walk(a.markX, a.markZ, p.x, p.z, view.unitDef(a.u).vehicle ? 2.5 : 1, a.markDt);
      a.markX = p.x; a.markZ = p.z; a.markDt = 0;
    }
  }
  view.camera.updateMatrixWorld();
  inShot.setFromProjectionMatrix(m.multiplyMatrices(view.camera.projectionMatrix, view.camera.matrixWorldInverse));

  for (const a of view.units.values()) {
    const u = a.u;
    // Far from the camera: the crowd draws its body, its ring and its icon (crowd.js); nothing to do here.
    if (crowd.has(a.id)) continue;
    if (rt < a.bornT) continue;   // trained, but the picture hasn't got there yet
    if (view.vision != null && u.owner !== view.vision && !view.visibleTo(u.x, u.y)) continue;
    const p = a.pos;
    // Out of the picture, and too far out for its shadow or its arrows to reach in: nothing to pose or draw.
    const ground = T.groundAt(p.x, p.z);
    if (!inShot.intersectsSphere(near.set(v.set(p.x, ground + 0.3, p.z), u.activity === 'Attacking' ? REACH_FIGHTING : REACH))) { a.unseen = true; continue; }
    const speed = Math.sqrt(p.vx * p.vx + p.vz * p.vz) * 1000 * view.timeScale;   // tiles per second, as seen on screen
    const moving = speed > 0.35;
    const working = !moving && (u.activity === 'Gathering' || u.activity === 'Building');
    const carrying = u.carrying > 0;
    const def = view.unitDef(u), vehicle = def.vehicle, team = teamOf(u.owner);

    // What a fighter is hitting, where it is right now (it may be moving too).
    let tp = null;
    if (u.activity === 'Attacking' && a.tgt) {
      const tu = a.tgt.unit && positions.get(a.tgt.id);
      tp = tu ? { x: tu.x, z: tu.z, h: 0.45 * view.unitScale } : { x: a.tgt.x, z: a.tgt.z, h: a.tgt.h };
    }

    // Face where we're going, or what we're working on or hitting; glance about when idle.
    let want = a.yaw;
    if (moving) want = Math.atan2(p.vx, p.vz);
    else if (vehicle && a.aim && now < a.aim.until + 400) {
      // A siege engine turns to face the tile it's about to shell.
      if (Math.hypot(a.aim.x - p.x, a.aim.z - p.z) > 0.05) want = Math.atan2(a.aim.x - p.x, a.aim.z - p.z);
    } else if (tp) {
      if (Math.hypot(tp.x - p.x, tp.z - p.z) > 0.05) want = Math.atan2(tp.x - p.x, tp.z - p.z);
    } else if (u.targetId != null && working) {
      const tb = view.buildings.get(u.targetId)?.b;
      const tr = view.state.resources.find((r) => r.id === u.targetId);
      const tx = tb ? tb.x + 0.5 : tr ? tr.x + 0.5 : null;
      const tz = tb ? tb.y + 0.5 : tr ? tr.y + 0.5 : null;
      if (tx != null && Math.hypot(tx - p.x, tz - p.z) > 0.05) want = Math.atan2(tx - p.x, tz - p.z);
    }
    const turn = Math.atan2(Math.sin(want - a.yaw), Math.cos(want - a.yaw));
    a.yaw += turn * (a.unseen ? 1 : k);   // back in the picture: already facing its way
    a.unseen = false;
    const idle = !moving && !working && u.activity !== 'Attacking';
    a.idleT = idle ? a.idleT + dt : 0;
    const look = a.idleT > 1.5 ? Math.sin(now * 0.0006 + a.id * 2.1) * 0.5 * Math.min(1, (a.idleT - 1.5) / 1.5) : 0;

    const phase = now * 0.001 + a.id * 0.37;
    let y = ground, pitch = 0, roll = 0, fwd = 0, side = 0, squash = 1;
    let legGoal = 0, armGoal = 0, rate = 4, chop = -1;   // chop: 0..1 arms raised overhead, -1 = not chopping
    let pull = 0;                                        // archer: how far the bowstring is drawn
    const fighting = u.activity === 'Attacking' && !moving && tp;

    if (vehicle) {
      // Siege engines roll rather than walk: no stride, only a low rumble and a lean into turns on the
      // move, and a lurch when they fire (the shot itself is flown by updateShells).
      if (moving) {
        a.rumble += dt * (8 + speed * 10);
        y += Math.abs(Math.sin(a.rumble)) * 0.005 * view.unitScale;
        pitch = Math.sin(a.rumble * 0.37) * 0.012;
        roll = -clamp(turn * 0.12, -0.08, 0.08);
      }
      const since = now - (a.fireT ?? -1e9);
      if (since >= 0 && since < 600) {
        const kick = Math.sin(Math.min(1, since / 120) * Math.PI / 2) * Math.exp(-since / 220);
        fwd = -kick * 0.035 * view.unitScale;
        pitch -= kick * 0.07;
      }
    } else if (moving) {
      // A proper walk: legs and arms swing in opposition, the body bobs on every step and sways at the
      // hips, leaning into the pace and banking into turns. The stride quickens with speed so feet
      // keep up with the ground; scouts' mounts gallop. Loads make for a heavier, shorter gait.
      const w = a.walk;
      const scout = u.type === 'Scout';
      y += Math.abs(Math.sin(w)) * (scout ? 0.05 : carrying ? 0.028 : 0.04) * view.unitScale;
      squash = 1 - Math.abs(Math.cos(w)) * 0.03;
      pitch = scout ? Math.sin(w * 2) * 0.1 + 0.05 : clamp(0.06 + speed * 0.04, 0, 0.18) + (carrying ? 0.1 : 0);
      roll = Math.sin(w) * (scout ? 0.03 : 0.06) - clamp(turn * 0.25, -0.18, 0.18);
      side = Math.sin(w) * 0.008 * view.unitScale;
      legGoal = scout ? 0.9 : carrying ? 0.7 : 0.95;
      armGoal = carrying ? 0.2 : 0.75;
      rate = clamp(speed * (scout ? 5 : 7), 7, scout ? 40 : 34);
    } else if (working) {
      // Pickaxe or hammer: a slow wind-up, a fast blow, a beat of rest; dirt and chips fly on the blow.
      const period = u.activity === 'Building' ? 0.48 : 0.9;
      a.work += dt / period;
      const c = a.work % 1;
      if (c < 0.6) chop = smooth(c / 0.6);
      else if (c < 0.72) chop = 1 - (c - 0.6) / 0.12;
      else chop = 0;
      pitch = 0.08 + chop * -0.12 + (c >= 0.6 && c < 0.8 ? 0.22 : 0);
      y += c >= 0.7 && c < 0.78 ? -0.008 : 0;
      if (Math.floor(a.work - 0.72) > a.lastBlow) {
        a.lastBlow = Math.floor(a.work - 0.72);
        const tip = { x: p.x + Math.sin(a.yaw) * 0.22, y: y + 0.02, z: p.z + Math.cos(a.yaw) * 0.22 };
        view.sound(u.activity === 'Gathering' ? 'mine' : 'hammer', tip, 0.5);
        if (u.activity === 'Gathering') {
          view.effects.dust(tip, 2, [0.58, 0.47, 0.33], 0.35);
          view.effects.spark(tip, 3, view.badger ? [1.6, 1.5, 1.2] : [2.2, 1.7, 0.6]);
        } else {
          view.effects.dust(tip, 1, [0.68, 0.6, 0.5], 0.3);
          if (Math.random() < 0.5) view.effects.spark(tip, 2);
        }
      }
    } else if (fighting) {
      // Fighting: a steady rhythm of blows at the unit's own attack rate (never so fast you can't
      // follow it). Melee units wind up, lunge and hack, with sparks where the blow lands; archers
      // draw, loose an arrow and recover; scouts' mounts rear while the rider cuts down.
      const archer = u.type === 'Archer';
      const cooldown = archer ? 2 : 1;
      const period = Math.max(archer ? 1.0 : 0.62, (cooldown * view.interval) / 1000);
      a.atk += dt / period;
      const c = a.atk % 1;
      // Between blows, weight shifts from foot to foot.
      side = Math.sin(phase * 3.2) * 0.01 * view.unitScale;
      roll = Math.sin(phase * 3.2) * 0.04;
      armGoal = 0.15;
      rate = 5;
      if (archer) {
        // Nock (a beat after the last shot), draw the string back to the cheek, hold, loose.
        pull = c < 0.12 ? 0 : c < 0.45 ? smooth((c - 0.12) / 0.33) : c < 0.5 ? 1 : 0;
        pitch -= pull * 0.06;
        fwd = (c > 0.5 && c < 0.65 ? -Math.sin(((c - 0.5) / 0.15) * Math.PI) * 0.02 : 0) * view.unitScale;   // recoil
      } else if (u.type === 'Scout') {
        const rear = c < 0.55 ? Math.sin((c / 0.55) * Math.PI) : 0;
        pitch -= rear * 0.38;
        fwd = rear * 0.05 * view.unitScale;
        y += rear * 0.03;
      } else {
        chop = c < 0.38 ? smooth(c / 0.38) : c < 0.5 ? 1 - (c - 0.38) / 0.12 : 0;
        const lunge = c < 0.38 ? -0.3 * smooth(c / 0.38) : c < 0.75 ? Math.sin(((c - 0.38) / 0.37) * Math.PI) : 0;
        fwd = lunge * 0.1 * view.unitScale;
        pitch += lunge * 0.3;
        squash = 1 - Math.max(0, lunge) * 0.04;
      }
      const blow = Math.floor(a.atk - 0.5);
      if (blow > a.lastAtk) {
        a.lastAtk = blow;
        if (archer) {
          // The arrow leaves from the drawn bow, out in front of the archer.
          const s = view.unitScale, sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
          const lx = -0.1 * s, lz = 0.3 * s;
          const from = new THREE.Vector3(p.x + cy * lx + sy * lz, y + 0.29 * s, p.z - sy * lx + cy * lz);
          const to = new THREE.Vector3(tp.x, T.groundAt(tp.x, tp.z) + tp.h * 0.6, tp.z);
          view.effects.arrow(from, to, clamp(Math.hypot(tp.x - p.x, tp.z - p.z) * 0.09, 0.2, 0.55), s * view.arrowScale);
        } else {
          const at = new THREE.Vector3(p.x, y + 0.25 * view.unitScale, p.z)
            .lerp(new THREE.Vector3(tp.x, T.groundAt(tp.x, tp.z) + tp.h * 0.5, tp.z), 0.6);
          if (a.tgt.unit) { view.effects.spark(at, 7, undefined, view.unitScale); view.sound('sword', at); }
          else {
            view.effects.chip(at, view.unitScale);
            const rec = view.buildings.get(a.tgt.id);
            if (rec) rec.hitT = now;   // the wall flashes and shudders
          }
        }
      }
    } else if (u.activity === 'Attacking') {
      // Waiting for a target in reach: a fighter's stance.
      side = Math.sin(phase * 3.2) * 0.012;
      roll = Math.sin(phase * 3.2) * 0.04;
      armGoal = 0.18;
      rate = 5;
      squash = 1 - Math.abs(Math.sin(phase * 3.2)) * 0.02;
    } else {
      squash = 1 + Math.sin(phase * 2.4) * 0.015;   // breathing
    }

    // The match is won: the winner's side dances (celebrate.js).
    const dancing = winner != null && u.owner === winner;
    if (dancing) {
      const d = dance(now, a.id);
      y += d.hop * 0.12 * view.unitScale;
      pitch = 0;
      if (!vehicle) { chop = d.arms; legGoal = 0; }
    }
    // Long out of work, it sits, then lies over on its side (whimsy.js says when).
    if (a.rest || a.down > 0.01) {
      a.down += (a.rest - a.down) * Math.min(1, dt * 2.5);
      const lie = clamp(a.down - 1, 0, 1);
      squash *= 1 - 0.26 * Math.min(1, a.down) * (1 - lie);
      roll += lie * 1.5;
      y += lie * 0.08 * view.unitScale;
      legGoal = armGoal = 0;
    }

    // Taking a hit: a flash and a stagger away from whoever landed it.
    const sinceHit = now - a.hitT;
    if (sinceHit >= 0 && sinceHit < 220) {
      const s = Math.sin((sinceHit / 220) * Math.PI);
      const from = a.hitFrom && positions.get(a.hitFrom.id);
      const away = from ? Math.atan2(p.x - from.x, p.z - from.z) : a.yaw + Math.PI;
      p.kx = Math.sin(away) * s * 0.06;
      p.kz = Math.cos(away) * s * 0.06;
      pitch -= s * 0.18;
    }
    const flash = Math.max(0, 1 - Math.abs(now - a.hitT) / 160);
    const born = a.bornT === -Infinity ? 1 : Math.min(1, (rt - a.bornT) / 350);
    const serum = u.effects?.includes('serum');
    const s = (def.scale || 1) * a.scale * view.unitScale * view.farScale * (0.4 + 0.6 * born) * (serum ? 1.5 : 1);
    const yaw = a.yaw + look;
    const sinY = Math.sin(yaw), cosY = Math.cos(yaw);
    v.set(p.x + sinY * fwd + cosY * side + p.kx, y, p.z + cosY * fwd - sinY * side + p.kz);
    e.set(pitch, yaw, roll);
    sc.set(s, s * squash, s);
    m.compose(v, q.setFromEuler(e), sc);

    // Limbs: stride, sway, or both arms chopping together (a negative arm swing tells the shader so).
    a.leg += (legGoal - a.leg) * k;
    // Archers in a fight raise the bow and keep it up between shots; both arms come up to aim.
    if (u.type === 'Archer') {
      a.raise += ((fighting ? 1 : 0) - a.raise) * (1 - Math.exp(-8 * dt));
      if (a.raise > 0.02) chop = Math.max(chop, a.raise);
    }
    const draw = u.type === 'Archer' ? bow(a.raise, pull) : vehicle ? siegePose(def, now - (a.fireT ?? -1e9), view.interval) : null;
    if (chop >= 0) {
      a.arm = 0;
      const reachUp = u.type === 'Archer' && !dancing ? -1.45 : -2.1;   // arms out level to aim, or overhead to chop (or cheer)
      view.unitLayer(def).push(m, team, flash, NO_CUT, limbs(Math.asin(clamp(chop * 2 - 1, -1, 1)), a.leg, reachUp), draw);
    } else {
      a.arm += (armGoal - a.arm) * k;
      a.walk += dt * rate;
      view.unitLayer(def).push(m, team, flash, NO_CUT, limbs(vehicle ? 0 : a.walk, a.leg, a.arm), draw);
    }
    if (serum) L.shield.push(m, team, flash);
    if (carrying) {
      const back = 0.11 * s;
      const bob = moving ? Math.abs(Math.sin(a.walk)) * 0.015 : 0;
      v.set(v.x - sinY * back, y + 0.33 * s + bob, v.z - cosY * back);
      m.compose(v, q, sc.set(s, s, s));
      L.nugget.push(m, team);
    }
    {
      // Highlighted units (promo call-outs) get a bright, pulsing ring.
      const worn = serum ? SHIELD_BLUE : effectRing(u);
      const hl = view.highlight?.has(a.id) || worn;
      const rs = hl ? s * (1.3 + Math.sin(now * 0.008) * 0.15) : s;
      m.compose(v.set(p.x, ground + 0.02, p.z), q.identity(), sc.set(rs, 1, rs));
      view.rings.add(m, ringCol.copy(worn || team).multiplyScalar(hl ? 1.8 : 1));
    }
    view.icons.push(p.x, y + def.height * s + 0.3, p.z, team, iconShape(u.type));
    if (u.hp < u.maxHp) {
      const d = camPos.distanceTo(v.set(p.x, y, p.z));
      const op = clamp(1.6 - d / 22, 0, 1);
      if (op > 0) bars.add(p.x, y + def.height * s + 0.1, p.z, u.hp / u.maxHp, 0.34, op);
    }
  }

  // The fallen go down each in their own way, lie where they fell for a while, then sink away.
  view.corpses = view.corpses.filter((c) => now - c.t0 < LIE_MS);
  for (const c of view.corpses) {
    const t = (now - c.t0) / 1000;
    const def = view.unitDef(c.a.u);
    const s = (def.scale || 1) * (c.a.scale || 1) * view.unitScale * view.farScale;
    let x = c.x, z = c.z, y = T.groundAt(c.x, c.z) - Math.max(0, t - (LIE_MS / 1000 - 1.4)) * 0.25;
    let limbsNow = null;
    if (def.vehicle) {
      // A wrecked siege engine only slumps.
      e.set(-Math.min(1, t / 0.35) * 0.25, c.away + Math.PI, 0);
    } else {
      // Falling speeds up like a fall does, and the body settles with a small bounce.
      const way = c.a.id % 4, over = way === 3 ? 0.55 : 0.42;
      const f = Math.min(1, t / over), down = f * f;
      const land = t > over && t < over + 0.22 ? Math.sin(((t - over) / 0.22) * Math.PI) * 0.07 : 0;
      const flat = (down - land) * Math.PI / 2 * 0.95;
      const sinA = Math.sin(c.away), cosA = Math.cos(c.away);
      let slide = 0.06 * f;
      if (way === 0) e.set(-flat, c.away + Math.PI, 0);                        // topples back from the blow
      else if (way === 1) {                                                    // knocked off its feet
        slide = 0.32 * (1 - (1 - f) * (1 - f));
        y += Math.sin(f * Math.PI) * 0.1 * s;
        e.set(-flat, c.away + Math.PI, 0);
      } else if (way === 2) e.set(0, c.away + Math.PI + down * 1.3, (c.a.id % 8 < 4 ? 1 : -1) * flat);   // spins and drops on its side
      else { y -= Math.sin(Math.min(1, f * 2) * Math.PI) * 0.03 * s; e.set(flat * 0.95, c.away + Math.PI, 0); slide = -0.05 * f; }   // knees give, face down
      x += sinA * slide; z += cosA * slide;
      // Arms and legs fly as it goes over and stay sprawled where they land.
      limbsNow = limbs(Math.min(t, over) * 16 + c.a.id, 0.55 - 0.25 * f, 0.9 - 0.3 * f);
    }
    m.compose(v.set(x, y, z), q.setFromEuler(e), sc.set(s, s, s));
    view.unitLayer(def).push(m, fallen.copy(teamOf(c.a.u.owner)).multiplyScalar(0.5), 0, NO_CUT, limbsNow);
  }
  for (const l of view.uLayers.values()) l.end();
  view.icons.end();
  L.nugget.end();
  L.shield.end();
  view.rings.end();

  // The followed unit.
  const f = view.followed != null ? positions.get(view.followed) : null;
  if (f) {
    view.marker.visible = true;
    view.marker.position.set(f.x, T.groundAt(f.x, f.z) + 0.03, f.z);
    const pulse = 1 + Math.sin(now * 0.006) * 0.08;
    view.marker.scale.set(pulse, 1, pulse);
    view.marker.material.color.copy(teamOf(view.units.get(view.followed).u.owner)).lerp(new THREE.Color('#ffffff'), 0.5);
    view.onFollowChange?.(view.units.get(view.followed).u);
  } else {
    view.marker.visible = false;
  }
}
