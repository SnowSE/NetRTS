// 3D match view: buildings, frame by frame (rising, standing, hit, burning, fallen into ruins), and the
// siege shots that fly at them. Units are unitframe.js.
import * as THREE from 'three';
import { clamp } from './noise.js';
import { muzzleOf } from './siege.js';
import { teamOf, teamRGB } from './team.js';
import { fortifyLevels, footprint, pushFortify } from './fortify.js';
import { NO_CUT } from './material.js';
import { Instances } from './instances.js';
import { siteCut, drawSite } from './site.js';
import { RUBBLE } from './debris.js';

/** Where a siege shot leaves from: the arm's tip or the cannon's muzzle, or its tile if the engine is gone. */
function muzzle(view, sh) {
  const a = view.units.get(sh.attackerId), p = a && view.positions.get(a.id);
  if (!p) return view.ground(sh.fromX + 0.5, sh.fromY + 0.5).add(new THREE.Vector3(0, 0.6, 0));
  const def = view.unitDef(a.u), s = (def.scale || 1) * (a.scale || 1) * view.unitScale;
  const { y: ly, z: lz } = muzzleOf(def);
  return new THREE.Vector3(p.x + Math.sin(a.yaw) * lz * s, view.terrain.heightAt(p.x, p.z) + ly * s, p.z + Math.cos(a.yaw) * lz * s);
}

/**
 * Siege shots in flight: each leaves its engine when the picture reaches the tick it was fired and
 * drops on its tile in a high arc, landing as the picture reaches the frame it came down in. The tile
 * it's falling on is marked in the owner's color, so you can watch units scramble out of the way.
 */
export function updateShells(view, now) {
  const L = view.layers.shell;
  L.begin();
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  const white = new THREE.Color('#ffffff'), ringCol = new THREE.Color(), spinAxis = new THREE.Vector3(1, 0, 0.4).normalize();
  for (const r of view.shells.values()) {
    const sh = r.sh;
    if (r.landed || now < r.t0) continue;
    if (!r.from) {
      r.from = muzzle(view, sh);
      r.to = view.ground(sh.x + 0.5, sh.y + 0.5);
      // Only make a show of the launch if the picture is there for it (not on joining mid-flight).
      if (now - r.t0 < 300) {
        const d = new THREE.Vector3(r.to.x - r.from.x, 0, r.to.z - r.from.z).normalize();
        view.effects.shellLaunch(r.from, view.badger, d.multiplyScalar(Math.cos(0.4)).setY(Math.sin(0.4)));
      }
    }
    const t = clamp((now - r.t0) / Math.max(1, r.t1 - r.t0), 0, 1);
    if (t >= 1) {
      r.landed = true;
      view.effects.shellImpact(r.to, view.badger, view.unitScale);
      view.hotspots.push({ x: r.to.x, z: r.to.z, t: now, size: 6 });
      continue;
    }
    if (view.vision != null && sh.owner !== view.vision && !view.visibleTo(sh.x, sh.y) && !view.visibleTo(sh.fromX, sh.fromY)) continue;
    const dist = Math.hypot(r.to.x - r.from.x, r.to.z - r.from.z);
    const arc = 0.9 + dist * 0.32;
    v.lerpVectors(r.from, r.to, t);
    v.y += 4 * arc * t * (1 - t);
    m.compose(v, q.setFromAxisAngle(spinAxis, t * 9 + sh.firedTick), sc.setScalar(view.unitScale * view.arrowScale));
    L.push(m, white);
    view.effects.shellTrail(v, view.badger);
    // The mark on the target tile tightens as the shot comes down.
    {
      const rs = (2.6 - 1.4 * t) * (1 + Math.sin(now * 0.02) * 0.06);
      m.compose(v.set(r.to.x, r.to.y + 0.025, r.to.z), q.identity(), sc.set(rs, 1, rs));
      view.rings.add(m, ringCol.copy(teamOf(sh.owner)).multiplyScalar(0.6 + t));
    }
  }
  // Forget shots that never came down (the frames that would have landed them were skipped).
  for (const [key, r] of view.shells) if (!r.landed && now > r.t1 + 5000) view.shells.delete(key);
  L.end();
  view.rings.end();   // the units' rings and these
}

/**
 * How a building comes down, in milliseconds: it shakes and cracks, blows, drops into its own dust, and
 * the stump left standing (this share of its height) goes cold.
 */
const CRACK = 760, DROP = 1900, COOL = 7000, STUMP = 0.24;
/** When, through the cracking, each charge goes off (a share of CRACK), and how long after it is down a last wall gives way. */
const CHARGES = [0.18, 0.4, 0.6, 0.78], LAST_WALL = 2600;
const MAX_RUINS = 200;
const inShot = new THREE.Frustum(), near = new THREE.Sphere();

function buildingLayer(view, def) {
  let l = view.bLayers.get(def.key);
  if (!l) {
    l = new Instances(view.scene, def.geo, view.mat, view.depthMat, 8);
    view.bLayers.set(def.key, l);
  }
  return l;
}

export function updateBuildings(view, now, dt) {
  const L = view.layers;
  for (const l of view.bLayers.values()) l.begin();
  L.deposit.begin();
  L.scaffold.begin();
  L.beam.begin();
  L.fortStone.begin();
  L.fortButtress.begin();
  const fortify = fortifyLevels(view.state);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1);
  const white = new THREE.Color('#ffffff');
  const bars = view.bars;
  const camPos = view.camera.position;
  const kHurt = 1 - Math.exp(-4 * dt);
  const rt = now - view.lag;
  const fallen = [];
  inShot.setFromProjectionMatrix(m.multiplyMatrices(view.camera.projectionMatrix, view.camera.matrixWorldInverse));
  view.mat.userData.time.value = (now / 1000) % 1000;
  for (const [id, rec] of view.buildings) {
    // Buildings appear and fall when the picture reaches the frame that says so.
    if (rec.deathT != null && rt >= rec.deathT) {
      view.buildings.delete(id);
      // It doesn't vanish: it comes down (updateRuins).
      if (rec.deathFx) fallen.push({ b: rec.b, p: view.ground(rec.b.x + 0.5, rec.b.y + 0.5), yaw: rec.yaw ?? 0, t0: now, cut: rec.cut, hurt: rec.hurt ?? 0, stage: 0 });
      continue;
    }
    if (rt < rec.bornT) continue;
    const b = rec.b;
    const def = view.models.building(b.type, b.owner);
    const x = b.x + 0.5, z = b.y + 0.5;
    const y = view.terrain.heightAt(x, z);
    // Buildings face the middle of the map, so their fronts are on show.
    const yaw = Math.round(Math.atan2(view.terrain.W / 2 - x, view.terrain.H / 2 - z) / (Math.PI / 2)) * (Math.PI / 2);
    rec.yaw = yaw;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    rec.cut = siteCut(view, rec, def, now);
    const hit = Math.max(0, 1 - Math.abs(now - rec.hitT) / 120);
    const flash = hit * 0.07;
    // A blow makes the building shudder.
    const sh = hit * 0.012 * view.buildingScale;
    m.compose(v.set(x + Math.sin(now * 0.09) * sh, y, z + Math.cos(now * 0.11) * sh), q, sc.setScalar(view.buildingScale));
    // It wears its damage (soot, sagging, cracks: material.js), easing into each blow's worth.
    const hurtNow = b.completed ? clamp(1 - b.hp / b.maxHp, 0, 1) : 0;
    rec.hurt = rec.hurt == null ? hurtNow : rec.hurt + (hurtNow - rec.hurt) * kHurt;
    buildingLayer(view, def).push(m, teamOf(b.owner), flash, rec.cut, null, null, rec.hurt, def.height);
    if (view.badger && b.type === 'SiegeWorkshop' && b.completed && Math.random() < dt * 2.5) {
      // The welding shop at work: sparks spill from the open bay door.
      const lx = 0.18 * view.buildingScale, lz = 0.32 * view.buildingScale, c = Math.cos(yaw), sn = Math.sin(yaw);
      view.effects.spark(new THREE.Vector3(x + lx * c + lz * sn, y + 0.14 * view.buildingScale, z - lx * sn + lz * c), 4, [2.4, 2.3, 2.1], 0.45);
    }
    if (rec.site) drawSite(view, rec, def, x, y, z, yaw, now, dt);
    if (b.completed && fortify.get(b.owner)) pushFortify(L, fortify.get(b.owner), v.set(x, y, z), q, view.buildingScale, footprint(def.geo), def.height);
    if (b.completed && b.hp < b.maxHp) {
      // It smokes from about a fifth gone, and burns in up to three places (the same ones each time), more
      // of them alight the worse it is. Not when nobody is looking: the sprites are for what's in shot.
      const tall = def.height * view.buildingScale;
      if (rec.hurt > 0.18 && inShot.intersectsSphere(near.set(v.set(x, y + tall * 0.5, z), tall + 1.5))) {
        const sev = clamp((rec.hurt - 0.18) / 0.6, 0, 1);
        const i = Math.floor(Math.random() * (1 + Math.floor(sev * 2.99))), a = id * 2.4 + i * 2.1, r = (i ? 0.2 : 0.06) * footprint(def.geo) * view.buildingScale;
        view.effects.burning(v.set(x + Math.cos(a) * r, y + tall * (0.9 - 0.12 * i), z + Math.sin(a) * r), sev, dt);
        if (sev > 0.5) view.lights.fire(id, v.set(x, y + tall * 0.8, z), sev);
      }
      const d = camPos.distanceTo(v.set(x, y, z));
      const op = clamp(1.8 - d / 30, 0, 1);
      if (op > 0) bars.add(x, y + def.height * view.buildingScale + 0.18, z, b.hp / b.maxHp, 0.7, op);
    }
  }
  topple(view, fallen);
  updateRuins(view, now, dt);
  for (const r of view.state?.resources || []) {
    if (r.remaining <= 0) continue;
    const frac = Math.min(1, r.remaining / (view.oreMax.get(r.id) || r.remaining));
    const s = (0.55 + 0.6 * frac) * Math.sqrt(view.buildingScale);
    const x = r.x + 0.5, z = r.y + 0.5;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r.id * 1.3);
    m.compose(v.set(x, view.terrain.heightAt(x, z), z), q, sc.set(s, s, s));
    L.deposit.push(m, white);
  }
  for (const l of view.bLayers.values()) l.end();
  L.deposit.end();
  L.scaffold.end();
  L.beam.end();
  L.fortStone.end();
  L.fortButtress.end();
  bars.end();
}

/**
 * Buildings that fell this frame start coming down. When a whole base goes at once (its owner is out),
 * it goes like a string of charges, outward from the headquarters, rather than all in one frame.
 */
function topple(view, fallen) {
  if (!fallen.length) return;
  const hq = fallen.find((r) => r.b.type === 'CommandCenter') || fallen[0];
  const far = (r) => Math.hypot(r.b.x - hq.b.x, r.b.y - hq.b.y);
  fallen.sort((a, b) => far(a) - far(b));
  fallen.forEach((r, i) => { r.t0 += i * (90 + ((r.b.id * 37) % 60)); });
  // A ruin gives way to whatever falls on its tile next, and the oldest go when there are too many.
  view.ruins = view.ruins.filter((r) => !fallen.some((f) => f.b.x === r.b.x && f.b.y === r.b.y)).concat(fallen).slice(-MAX_RUINS);
}

/**
 * Fallen buildings come down in beats. The windows go and the walls shake and crack, while charges go off
 * around the foot, one corner after another. It blows, and whatever was inside goes up on the wind. Then,
 * over two seconds, the model is cut away from the top down (the same cut construction uses, so its
 * shadow goes with it), going over toward one side and sinking, each floor driving dust out as it lands on
 * the one below, slabs peeling off the high side. What's left is a ruin: a charred stump, tallest on the
 * side it fell away from, that burns a while, drops one last wall, and stands, its embers going out, until
 * something is built there.
 */
export function updateRuins(view, now, dt) {
  if (!view.ruins.length) return;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), tip = new THREE.Quaternion(), axis = new THREE.Vector3(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  const dark = new THREE.Color('#3a3430'), col = new THREE.Color();
  // A ruin goes when something is built on its tile (looked at once a tick, not every frame).
  if (view.ruinsSeen !== view.state) {
    view.ruinsSeen = view.state;
    const built = new Set();
    for (const rec of view.buildings.values()) built.add(rec.b.y * 4096 + rec.b.x);
    view.ruins = view.ruins.filter((r) => now < r.t0 + CRACK || !built.has(r.b.y * 4096 + r.b.x));
  }
  const fx = view.effects;
  for (const r of view.ruins) {
    const t = now - r.t0, b = r.b;
    const def = view.models.building(b.type, b.owner);
    const top = Math.min(r.cut ?? NO_CUT, def.height);
    const tall = top * view.buildingScale, width = footprint(def.geo) * view.buildingScale;
    const rgb = teamRGB(b.owner);
    // The side it goes over toward: in its own frame for the cut (material.js), and on the map for the lean and what's thrown.
    const la = b.id * 2.4, lx = Math.cos(la), lz = Math.sin(la), cy = Math.cos(r.yaw), sy = Math.sin(r.yaw);
    const wx = lx * cy + lz * sy, wz = -lx * sy + lz * cy;
    let fall = 0, hurt = r.hurt, shake = 0;
    if (t >= CRACK) {
      if (r.stage < 2) {
        r.stage = 2;
        const big = b.type === 'CommandCenter' || b.completed;
        fx.explosion(r.p, rgb, big);
        if (b.completed) fx.collapse(r.p, width, r.yaw);
        if (b.completed && view.badger) fx.papers(r.p, tall, big ? 26 : 12);
        view.hotspots.push({ x: r.p.x, z: r.p.z, t: now, size: big ? 12 : 6 });
        if (b.type === 'CommandCenter') view.onDrama?.('hq', r.p);
      }
      const k = clamp((t - CRACK) / DROP, 0, 1);
      fall = k * k * (3 - 2 * k);
      const down = t - CRACK - DROP;
      hurt = 1.001 + clamp(down / COOL, 0, 0.999);
      if (k < 1 && dt > 0) {
        shake = 0.02 * (1 - k);
        // The walls shed pieces from wherever they've come down to, and the dust rolls out.
        const at = tall * (1 - fall * (1 - STUMP));
        if (Math.random() < dt * 16) fx.crumble(r.p, rgb, 1, width, at * 0.5, at);
        if (Math.random() < dt * 10 * (1 - k * 0.5)) fx.dustCloud(r.p, 1, width);
        // A floor lands on the one below: three times on the way down, with a slab off the side left standing.
        const floor = Math.floor(k * 4);
        if (floor > (r.floor ?? 0) && floor < 4) {
          r.floor = floor;
          fx.pancake(r.p, width, at * 0.6);
          fx.debris.burst(v.set(r.p.x - wx * width * 0.4, r.p.y + at * 0.7, r.p.z - wz * width * 0.4), 3, { width: width * 0.5, height: at * 0.3, speed: 1.1, lift: 0.8, size: 1.8, colors: RUBBLE.slice(0, 2), rest: 25 });
        }
      } else if (r.stage < 3) {
        // Down: a last roll of dust, and the big pieces of it lie in the footprint as long as the ruin does.
        r.stage = 3;
        fx.dustCloud(r.p, 4, width);
        fx.rubble(r.p, rgb, 5, width);
      } else if (dt > 0 && down < COOL) {
        // It burns on the side left standing, less as it cools; and after a while one more wall lets go.
        const sev = 0.75 * (1 - down / COOL);
        fx.burning(v.set(r.p.x - wx * width * 0.25, r.p.y + tall * STUMP * 0.8, r.p.z - wz * width * 0.25), sev, dt);
        if (sev > 0.4) view.lights.fire(`ruin${b.id}`, v, sev);
        if (r.stage < 4 && down > LAST_WALL) {
          r.stage = 4;
          fx.pancake(r.p, width * 0.7, tall * STUMP * 0.5);
          fx.debris.burst(v.set(r.p.x - wx * width * 0.35, r.p.y + tall * STUMP, r.p.z - wz * width * 0.35), 4, { width: width * 0.4, height: 0.2, speed: 0.9, lift: 0.6, size: 1.7, colors: RUBBLE.slice(0, 2), rest: 30 });
        }
      }
    } else if (t >= 0) {
      const k = t / CRACK;
      hurt += (1 - hurt) * k;
      shake = 0.012 + 0.03 * k;
      if (r.stage < 1) {
        r.stage = 1;
        r.charges = 0;
        fx.crumble(r.p, rgb, 4, width, tall * 0.5, tall);
        fx.dustCloud(r.p, 2, width);
        if (b.completed) {
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) fx.glass(v.set(r.p.x + dx * width * 0.45, r.p.y + tall * 0.55, r.p.z + dz * width * 0.45), dx, dz);
        }
      }
      // The charges, corner after corner round the foot (only a finished building is worth the powder).
      while (b.completed && r.charges < CHARGES.length && k >= CHARGES[r.charges]) {
        const a = r.yaw + Math.PI / 4 + r.charges * Math.PI / 2 * (b.id % 2 ? 1 : -1) + b.id;
        fx.squib(v.set(r.p.x + Math.cos(a) * width * 0.55, r.p.y + tall * (0.12 + 0.1 * (r.charges % 2)), r.p.z + Math.sin(a) * width * 0.55), rgb);
        r.charges++;
      }
    }
    // It goes over toward its low side as it comes down.
    shake *= view.buildingScale;
    q.setFromAxisAngle(axis.set(0, 1, 0), r.yaw).premultiply(tip.setFromAxisAngle(axis.set(wz, 0, -wx), 0.2 * fall));
    m.compose(v.set(r.p.x + Math.sin(now * 0.09) * shake + wx * fall * 0.05, r.p.y - fall * 0.1, r.p.z + Math.cos(now * 0.11) * shake + wz * fall * 0.05), q, sc.setScalar(view.buildingScale));
    buildingLayer(view, def).push(m, col.copy(teamOf(b.owner)).lerp(dark, fall * 0.6), 0, fall > 0 ? top * (1 - fall * (1 - STUMP)) : r.cut, null, [lx, lz], hurt, def.height);
  }
}
