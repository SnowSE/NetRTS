// 3D match view: a building site. The walls go up a course at a time (the cut is material.js's), climbing
// steadily between ticks; the scaffold stands a tier above them and climbs with them; a hoist on the
// scaffold lifts loads from the stacks at its foot; and when the building is finished the scaffold is
// struck and comes down. buildingframe.js calls these for each building.
import * as THREE from 'three';
import { clamp } from './noise.js';
import { NO_CUT, COURSE } from './material.js';
import { footprint } from './fortify.js';
import { teamRGB } from './team.js';

/** How far the scaffold stands above the walls, and above the roof at the end (in the building's own units). */
const TIER = 0.2, OVER = 0.08;
/** The scaffold model's width between its poles and its height (models.js). */
const FRAME = 0.88, FRAME_TALL = 0.9;
/** Milliseconds the scaffold takes to come down, and seconds for the hoist's round trip. */
const STRIKE = 1100, HOIST = 3.4;
const WOOD = new THREE.Color('#6b4c30'), ROPE = new THREE.Color('#cdbb93'), BRICK = new THREE.Color('#a5523b'), TIMBER = new THREE.Color('#b08a58'), WHITE = new THREE.Color('#ffffff');
const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
const ease = (t) => t * t * (3 - 2 * t);

/**
 * The height a building is drawn up to (NO_CUT once whole). A tick's progress is spread over the tick, so
 * the walls climb at an even pace instead of jumping and resting.
 */
export function siteCut(view, rec, def, now) {
  const b = rec.b, goal = b.completed ? 100 : b.constructionPercent;
  if (rec.pctGoal !== goal) {
    rec.pctFrom = rec.pct ?? goal;
    rec.pctGoal = goal;
    rec.pctT = now;
    if (goal < 100) rec.site = true;
  }
  rec.pct = rec.pctFrom + (goal - rec.pctFrom) * clamp((now - rec.pctT) / Math.max(60, view.interval), 0, 1);
  if (rec.pct < 100) return def.height * Math.max(0.04, rec.pct / 100);
  if (rec.site && rec.doneT == null) rec.doneT = now;
  return NO_CUT;
}

/** A place beside the building, given in its own frame (lx across, lz toward its front), on the ground or `up` above it. */
function beside(out, x, y, z, yaw, lx, lz, up = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return out.set(x + lx * c + lz * s, y + up, z - lx * s + lz * c);
}

/** One block of the beam layer: w by h by d, standing on `at`. */
function beam(L, at, yaw, w, h, d, color) {
  L.beam.push(m.compose(at, q.setFromAxisAngle(UP, yaw), sc.set(w, Math.max(0.001, h), d)), color);
}

/**
 * Draws what stands around a site: its scaffold, hoist and stacks, and for a moment after it is finished
 * the scaffold coming down. Returns false once there is nothing left of the site to draw.
 */
export function drawSite(view, rec, def, x, y, z, yaw, now, dt) {
  const L = view.layers, S = view.buildingScale, b = rec.b;
  const wide = footprint(def.geo) * (0.94 / FRAME) * 1.08, tallK = Math.max(1, (def.height + OVER) / FRAME_TALL);
  const wall = def.height * rec.pct / 100, full = def.height + OVER;
  let top = Math.min(full, wall + TIER);
  if (rec.doneT != null) {
    const k = (now - rec.doneT) / STRIKE;
    if (k >= 1) { rec.site = false; return false; }
    if (!rec.struck) {
      // Topped out: streamers in the owner's color off the roof, and dust where the poles drop.
      rec.struck = true;
      const rgb = teamRGB(b.owner), fx = view.effects;
      for (let i = 0; i < 26; i++) {
        const a = Math.random() * Math.PI * 2, sp = 0.5 + Math.random();
        fx.glow.emit(x, y + def.height * S, z, Math.cos(a) * sp, 1.6 + Math.random() * 1.6, Math.sin(a) * sp,
          { life: 1 + Math.random() * 0.8, size: 0.05, color: i % 3 ? rgb : [1.6, 1.4, 0.8], gravity: 3.2, drag: 1.2, swirl: 2 });
      }
      fx.dust(v.set(x, y, z), 10, [0.66, 0.58, 0.46], 1.1);
      view.sound('clatter', v, 0.7);
    }
    top = full * (1 - k * k);
  }
  L.scaffold.push(m.compose(v.set(x, y, z), q.setFromAxisAngle(UP, yaw), sc.set(S * wide, S * tallK, S * wide)), WHITE, 0, top / tallK);
  if (rec.doneT != null) return true;

  // The hoist: an arm off the scaffold's top on the building's right, a rope, and a load going up to the
  // course in hand while there is work going on (the stacks at its foot go down as the walls go up).
  const edge = (FRAME / 2) * wide, reach = edge + 0.13;
  const working = now - rec.pctT < view.interval * 2.5;
  if (working) rec.hoist = (rec.hoist ?? b.id * 0.37) + dt / HOIST;
  const u = (rec.hoist ?? 0) % 1;
  const lift = u < 0.6 ? ease(u / 0.6) : u < 0.72 ? 1 : 1 - ease((u - 0.72) / 0.28);
  const hookY = Math.max(0.05, lift * Math.max(0.1, top - 0.1));
  beam(L, beside(v, x, y, z, yaw, (edge + 0.07) * S, 0, (top - 0.03) * S), yaw, 0.2 * S, 0.03 * S, 0.03 * S, WOOD);
  beam(L, beside(v, x, y, z, yaw, reach * S, 0, hookY * S), yaw, 0.008 * S, Math.max(0, top - 0.03 - hookY) * S, 0.008 * S, ROPE);
  if (u < 0.72) beam(L, beside(v, x, y, z, yaw, reach * S, 0, (hookY - 0.05) * S), yaw, 0.11 * S, 0.06 * S, 0.09 * S, u < 0.36 === (Math.floor(rec.hoist ?? 0) % 2 === 0) ? BRICK : TIMBER);
  const left = 1 - rec.pct / 100;
  beam(L, beside(v, x, y, z, yaw, (reach + 0.02) * S, 0.24 * S), yaw, 0.16 * S, (0.02 + 0.13 * left) * S, 0.13 * S, BRICK);
  beam(L, beside(v, x, y, z, yaw, (reach + 0.02) * S, -0.24 * S), yaw + 0.3, 0.2 * S, (0.015 + 0.09 * left) * S, 0.08 * S, TIMBER);

  // Where the course is being laid: chips and a little dust off the top of the wall.
  if (working && Math.random() < dt * 5) {
    const a = ((wall / COURSE) % 1 - 0.5) * Math.PI * 2, r = footprint(def.geo) * 0.44 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
    beside(v, x, y, z, yaw, Math.cos(a) * r * S, Math.sin(a) * r * S, wall * S);
    view.effects.spark(v, 3, [1.9, 1.5, 0.8], 0.35);
    if (Math.random() < 0.4) view.effects.dust(v, 1, [0.7, 0.62, 0.5], 0.25);
  }
  return true;
}
