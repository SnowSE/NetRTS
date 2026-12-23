// 3D match view: units far from the camera, drawn without the per-frame work. Up close every unit is
// placed and posed on the CPU each frame (unitframe.js). From the long view there can be thousands on
// screen and nobody can see a wrist turn, so those are handed to the graphics card instead: once a tick
// each one's recent path goes up, and the vertex shader walks it along that path, faces it the way it is
// going, stands it on the ground and swings its legs (the crowd half of material.js). The path is the same
// curve unitframe.js draws, so a unit doesn't jump when the camera comes close and it changes hands. Its
// team ring and its icon ride the same values (their looks are unitmarks.js's and icons.js's).
import * as THREE from 'three';
import { entityMaterial, entityDepthMaterial, CROWD_POINTS } from './material.js';
import { teamOf } from './team.js';
import { winnerSlot } from './celebrate.js';
import { iconShape } from './icons.js';

const NEAR = 38, FAR = 44;   // world units from the camera: handed over beyond FAR, taken back inside NEAR
const MOVED = 8;             // the camera has moved this far since the crowd was chosen: choose again
const SLICE_MS = 4;          // building the ground heights: this much a frame until it's done
const GRID = 2;              // ground heights to the tile: the open ground rolls gently, and nothing stands on a cliff
const NEVER = 1e9;
const VALUES = ['cPathA', 'cPathB', 'cPathC', 'cTeam', 'cMisc', 'cAct'];   // a unit's values (cAct is one number, the rest four)

export class Crowd {
  constructor(view) {
    this.view = view;
    this.ids = new Set();        // units the crowd is drawing
    this.layers = new Map();     // unit model -> { mesh, n, cap, and its instance attributes }
    this.times = [];             // when the last few ticks arrived (view time, ms), oldest first
    this.shared = {
      uCrowdT: { value: new Float32Array(CROWD_POINTS) }, uCrowdNow: { value: 0 }, uCrowdClock: { value: 0 },
      uCrowdGround: { value: null }, uCrowdGrid: { value: new THREE.Vector4(1, 1, 0, 0) }, uCrowdFar: { value: 1 },
    };
    this.mat = entityMaterial({ rim: true, crowd: this.shared });
    this.mat.userData.rim = view.unitMat.userData.rim;
    this.depthMat = entityDepthMaterial({ crowd: this.shared });
    this.at = new THREE.Vector3();
    this.heights = null;
    this.disabled = false;       // true: every unit is drawn the near way (for measuring the difference)
  }

  /** The ground's height as a texture the shader reads, built a slice a frame. */
  survey() {
    const T = this.view.terrain;
    const h = this.heights ??= { w: T.W * GRID + 1, d: T.H * GRID + 1, row: 0, data: new Uint16Array((T.W * GRID + 1) * (T.H * GRID + 1)) };
    const until = performance.now() + SLICE_MS;
    while (h.row < h.d && performance.now() < until) {
      for (let i = 0; i < h.w; i++) h.data[h.row * h.w + i] = THREE.DataUtils.toHalfFloat(T.groundAt(i / GRID, h.row / GRID));
      h.row++;
    }
    if (h.row < h.d) return;
    const tex = new THREE.DataTexture(h.data, h.w, h.d, THREE.RedFormat, THREE.HalfFloatType);
    tex.minFilter = tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    this.shared.uCrowdGround.value = this.ground = tex;
    this.shared.uCrowdGrid.value.set(GRID / h.w, GRID / h.d, 0.5 / h.w, 0.5 / h.d);
  }

  layer(def) {
    let l = this.layers.get(def);
    if (!l) this.layers.set(def, l = { def, n: 0, cap: 0 });
    return l;
  }

  /** Room for cap units in a layer. Its geometry is the model's own vertices with the crowd's per-unit values. */
  alloc(l, cap) {
    const view = this.view;
    this.drop(l);
    l.cap = cap;
    for (const k of VALUES) {
      const size = k === 'cAct' ? 1 : 4;
      l[k] = new THREE.InstancedBufferAttribute(new Float32Array(cap * size), size).setUsage(THREE.DynamicDrawUsage);
    }
    /** A mesh of `from`'s vertices, one for each unit in the layer. */
    const each = (from, keys, mat, order) => {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setIndex(from.index);
      for (const k of keys) geo.setAttribute(k, from.getAttribute(k));
      for (const k of VALUES) geo.setAttribute(k, l[k]);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      view.scene.add(mesh);
      return mesh;
    };
    l.mesh = each(l.def.geo, ['position', 'normal', 'color', 'team', 'glow', 'limb'], this.mat, 0);
    l.ring = each(view.rings.geo, ['position'], this.ringMat ??= view.rings.crowdMaterial(this.shared), view.rings.mesh.renderOrder);
    l.iconMat ??= view.icons.crowdMaterial(this.shared, iconShape(l.type), l.def.height);
    l.icon = each(view.icons.mesh.geometry, ['position'], l.iconMat, view.icons.mesh.renderOrder);
    l.mesh.customDepthMaterial = this.depthMat;
    l.mesh.castShadow = true;
    l.mesh.userData.moving = true;   // its shadow changes every frame (atmosphere.js caches the ones that don't)
  }

  /** Take a layer's meshes out of the scene. */
  drop(l) {
    for (const k of ['mesh', 'ring', 'icon']) if (l[k]) { this.view.scene.remove(l[k]); l[k].geometry.dispose(); l[k] = null; }
  }

  /** A tick arrived (or the view jumped to one): note when, and choose and upload the crowd. */
  tick(now, { jump, same }) {
    if (jump) this.times = [now];
    else if (!same) { this.times.push(now); if (this.times.length > CROWD_POINTS) this.times.shift(); }
    this.fill();
  }

  /** Who is far enough away, and their paths, to the graphics card. */
  fill() {
    const view = this.view, cam = view.camera.position, T = view.terrain;
    const was = this.ids, ids = this.ids = new Set();
    for (const l of this.layers.values()) l.n = 0;
    this.chosenAt = this.at.copy(cam).clone();
    const s = view.state;
    const off = this.disabled || !this.ground || view.manual || !s || this.times.length === 0 || winnerSlot(s) != null;
    if (!off) {
      const base = this.base = this.times[this.times.length - 1];
      const tT = this.shared.uCrowdT.value, lead = CROWD_POINTS - this.times.length;
      for (let i = 0; i < CROWD_POINTS; i++) tT[i] = i < lead ? this.times[0] - base - (lead - i) * 1000 : this.times[i - lead] - base;
      for (const a of view.units.values()) {
        const u = a.u, p = a.pos;
        if (!p || a.id === view.followed || view.highlight?.has(a.id) || u.effects?.includes('serum')) continue;
        const dx = p.x - cam.x, dz = p.z - cam.z, dy = cam.y;
        const d2 = dx * dx + dy * dy + dz * dz, lim = was.has(a.id) ? NEAR : FAR;
        if (d2 < lim * lim) continue;
        ids.add(a.id);
        if (view.vision != null && u.owner !== view.vision && !view.visibleTo(u.x, u.y)) continue;   // unseen: nobody draws it
        const def = view.unitDef(u), l = this.layer(def);
        l.type ??= u.type;
        if (l.n >= l.cap) { const keep = l.n; this.grow(l, Math.max(64, l.cap * 2)); l.n = keep; }
        this.put(l, l.n++, a, def, base);
      }
    }
    for (const l of this.layers.values()) {
      if (!l.mesh) continue;
      for (const k of ['mesh', 'ring', 'icon']) { l[k].geometry.instanceCount = l.n; l[k].visible = l.n > 0; }
      for (const k of VALUES) { l[k].clearUpdateRanges(); l[k].addUpdateRange(0, l.n * l[k].itemSize); l[k].needsUpdate = true; }
    }
  }

  /** A bigger layer, keeping what this fill has put in it so far. */
  grow(l, cap) {
    const old = l.mesh ? VALUES.map((k) => l[k].array) : null;
    this.alloc(l, cap);
    if (old) VALUES.forEach((k, i) => l[k].array.set(old[i]));
  }

  /** One unit's values: its last few places (oldest first), color, facing at rest, stride, size, and when it is born and falls. */
  put(l, i, a, def, base) {
    const P = a.path, n = P.length, u = a.u, at = i * 4;
    const A = l.cPathA.array, B = l.cPathB.array, C = l.cPathC.array;
    let walked = 0, rest = a.yaw, lx = 0, lz = 0;
    for (let k = 0; k < CROWD_POINTS; k++) {
      const p = P[n - CROWD_POINTS + k] || P[0], x = p.x, z = p.z;
      const to = k < 2 ? A : k < 4 ? B : C, o = at + (k & 1) * 2;
      to[o] = x; to[o + 1] = z;
      if (k > 0 && (x !== lx || z !== lz)) { walked += Math.sqrt((x - lx) * (x - lx) + (z - lz) * (z - lz)); rest = Math.atan2(x - lx, z - lz); }
      lx = x; lz = z;
    }
    // Stride keeps step from tick to tick: the odometer counts every tile this unit has walked in the crowd
    // (seven radians of stride to the tile, here and in the shader, as unitframe.js strides).
    const newest = P[n - 1];
    if (a.odoAt !== newest.t) {
      const prev = P[n - 2];
      a.odo = (a.odo ?? a.id * 0.37) + (prev && a.odoAt != null ? Math.sqrt((newest.x - prev.x) * (newest.x - prev.x) + (newest.z - prev.z) * (newest.z - prev.z)) : 0);
      a.odoAt = newest.t;
    }
    const fighting = u.activity === 'Attacking' && a.tgt;
    // A fighter at rest faces what it is hitting: a building where it stands, another unit where it was last frame.
    const foe = fighting ? (a.tgt.unit ? this.view.positions.get(a.tgt.id) : a.tgt) : null;
    if (foe && (Math.abs(foe.x - lx) > 0.05 || Math.abs(foe.z - lz) > 0.05)) rest = Math.atan2(foe.x - lx, foe.z - lz);
    a.yaw = rest;
    a.unseen = true;   // when the camera comes close, unitframe.js picks it up already facing its way
    const c = teamOf(u.owner), T = l.cTeam.array, M = l.cMisc.array;
    T[at] = c.r; T[at + 1] = c.g; T[at + 2] = c.b; T[at + 3] = rest;
    M[at] = (a.odo - walked) * 7; M[at + 1] = def.scale || 1;
    M[at + 2] = a.bornT === -Infinity ? -NEVER : a.bornT - base; M[at + 3] = a.deathT == null ? NEVER : a.deathT - base;
    l.cAct.array[i] = def.vehicle ? 0 : fighting ? (u.type === 'Archer' ? 3 : 1) : u.carrying > 0 ? 2 : 0;
  }

  /** Is the crowd drawing this unit? (unitframe.js then leaves its body alone.) */
  has(id) { return this.ids.has(id); }

  /** Every frame: the time the picture is showing, and a fresh choice if the camera has gone somewhere else. */
  frame(now) {
    const view = this.view;
    if (!this.ground) { this.survey(); return; }
    if (this.chosenAt && this.chosenAt.distanceTo(view.camera.position) > MOVED) this.fill();
    this.shared.uCrowdNow.value = now - view.lag - (this.base ?? now);
    this.shared.uCrowdClock.value = (now / 1000) % 1000;
    this.shared.uCrowdFar.value = view.unitScale * view.farScale;
    for (const l of this.layers.values()) if (l.icon) l.icon.visible = l.n > 0 && view.icons.on;   // icons are for the long view
  }

  /** A new map: nothing carries over. */
  reset() {
    this.ids.clear();
    this.times = [];
    this.heights = null;
    this.ground?.dispose();
    this.shared.uCrowdGround.value = this.ground = null;
    for (const l of this.layers.values()) { this.drop(l); l.iconMat?.dispose(); }
    this.layers.clear();
    this.ringMat?.dispose();
    this.ringMat = null;
  }

  dispose() {
    this.reset();
    this.mat.dispose();
    this.depthMat.dispose();
  }
}
