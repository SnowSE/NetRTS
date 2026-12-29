// 3D match view: grass on the valley floor. Small tufts of a few blades, thick in the meadows and thin on
// dry ground, swaying in the wind. They read the ground marks (groundmarks.js): where units have worn a
// path the grass is trodden flat, and where fire has been it's gone. Wildflowers grow in patches in the
// meadows, drawn the same way.
//
// The field is cut into square chunks, each its own instanced mesh. A chunk off screen isn't drawn at all,
// and a chunk far from the camera shows only part of its tufts, so the grass can be dense and fine where
// the camera is close (a badger stands knee-deep in it, not among weeds its own height) for less work than
// one thin field of big tufts drawn whole every frame. Each chunk's tufts are shuffled, so showing the
// first part of them (the view's level of detail, the distance) thins it evenly.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, rng, smoothstep } from './noise.js';
import { UNDER_FOG } from './surface.js';

const MAX_TUFTS = 360000;
const SPACING = 0.16;     // tiles between candidate tufts, before the meadows thin them
const CHUNK = 16;         // tiles along a chunk's side
const EDGE = 4;           // tiles of grass past the field's edge
const NEAR = 18;          // tiles from the camera within which a chunk shows all its tufts...
const FAR = 60;           // ...thinning to FAR_SHARE of them at this distance and beyond
const FAR_SHARE = 0.3;
// Sanpete's wildflowers: yarrow, mule's ears, lupine, paintbrush.
const FLOWERS = ['#e6e1d2', '#e8c53a', '#8e7fdc', '#dc5338'];

/** How much of a meadow (0 bare .. 1 lush) the ground is at a spot: the grass grows by it, and the ground under it is greener (terrain.js). */
export const meadowAt = (x, z, seed) => fbm(x * 0.11, z * 0.11, seed + 77);

/** One tuft: three short blades leaning out from the middle, dark at the root and light at the tip. */
function tuftGeometry() {
  const blades = [];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + i * 0.7;
    const lean = 0.02 + i * 0.012, h = 0.085 + (i % 2) * 0.03, w = 0.015;
    const ox = Math.cos(a) * 0.02, oz = Math.sin(a) * 0.02;
    const px = Math.cos(a + Math.PI / 2) * w, pz = Math.sin(a + Math.PI / 2) * w;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      ox - px, 0, oz - pz, ox + px, 0, oz + pz, ox + Math.cos(a) * lean, h, oz + Math.sin(a) * lean]), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array([0.62, 0.62, 0.6, 0.62, 0.62, 0.6, 1.2, 1.2, 1.05]), 3));
    // Every blade faces the sky, so a tuft takes the same light as the ground it grows from.
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    blades.push(g);
  }
  return mergeGeometries(blades);
}

/** A few wildflowers: each a thin stem with a small flat head on top, which takes the color of its patch. */
function flowerGeometry() {
  const pos = [], col = [], nrm = [];
  for (let i = 0; i < 3; i++) {
    const a = i * 2.2 + 0.4, x = Math.cos(a) * 0.045 * i, z = Math.sin(a) * 0.045 * i, h = 0.1 + (i % 2) * 0.035, r = 0.03 - i * 0.004;
    pos.push(x - 0.004, 0, z, x + 0.004, 0, z, x, h, z);
    for (let k = 0; k < 3; k++) col.push(0.32, 0.4, 0.28);
    // The head: five petals round a darker heart, tipped a little toward the south. (A square on its
    // corner read as confetti from above.)
    const at = (dx, dz, c) => { pos.push(x + dx, h + dz * 0.3, z + dz); col.push(c, c, c); };
    for (let k = 0; k < 5; k++) {
      const t = i * 0.7 + k * Math.PI * 0.4;
      at(0, 0, 0.8); at(Math.cos(t - 0.5) * r, Math.sin(t - 0.5) * r, 1); at(Math.cos(t + 0.5) * r, Math.sin(t + 0.5) * r, 1);
    }
    for (let k = 0; k < 3; k++) { const t = k * Math.PI * 2 / 3; pos.push(x + Math.cos(t) * r * 0.3, h + 0.004 + Math.sin(t) * r * 0.09, z + Math.sin(t) * r * 0.3); col.push(0.42, 0.34, 0.16); }
    for (let k = 0; k < 21; k++) nrm.push(0, 1, 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  return g;
}

function grassMaterial(terrain) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, side: THREE.DoubleSide });
  const u = terrain.uniforms;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uMarks: u.uMarks, uMapSize: u.uMapSize, uTime: u.uTime, uVis: u.uVis, uVisOn: u.uVisOn });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uMarks; uniform vec2 uMapSize; uniform float uTime; uniform sampler2D uVis; uniform float uVisOn;' + UNDER_FOG)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec4 root = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 m = root.xz / uMapSize;
          float inMap = step(0.0, m.x) * step(0.0, m.y) * step(m.x, 1.0) * step(m.y, 1.0);
          vec3 mk = texture2D(uMarks, m).rgb * inMap;
          // Trodden flat on a path or in a base's yard; burned away.
          float keep = (1.0 - smoothstep(0.12, 0.55, max(mk.r, mk.b))) * (1.0 - smoothstep(0.05, 0.3, mk.g));
          transformed.y *= keep;
          float sway = sin(uTime * 1.5 + root.x * 0.7 + root.z * 0.45) + 0.45 * sin(uTime * 2.6 + root.x * 1.9 - root.z * 0.8);
          transformed.xz += vec2(0.7, 0.35) * sway * 0.12 * position.y * keep;
          // Under the fog of war the grass dims with the ground it stands on (surface.js).
          vColor.rgb = underFog(vColor.rgb, root.xz);
        }`);
  };
  mat.customProgramCacheKey = () => 'netrts-grass';
  return mat;
}

/**
 * The lie of the land where grass may grow, read once on a half-tile grid: at(x, z) fills `out` with the
 * height, how much of a cliff, how much of a meadow and how dry it is there, between the grid's points.
 * (Asking the terrain itself for each of a third of a million tufts took over a second on a big map; the
 * valley floor is smooth, so the grid is as good.)
 */
function survey(terrain) {
  const { W, H, seed } = terrain;
  const STEP = 0.5, x0 = -EDGE - 1, z0 = -EDGE - 1;
  const nx = Math.ceil((W + 2 * EDGE + 2) / STEP) + 1, nz = Math.ceil((H + 2 * EDGE + 2) / STEP) + 1;
  const height = new Float32Array(nx * nz), cliff = new Float32Array(nx * nz), meadow = new Float32Array(nx * nz), dry = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * STEP, z = z0 + j * STEP, k = j * nx + i;
      height[k] = terrain.heightAt(x, z);
      cliff[k] = terrain.lastCliff;
      meadow[k] = meadowAt(x, z, seed);
      dry[k] = smoothstep(0.62, 0.85, fbm(x * 0.06 + 40, z * 0.06, seed + 41));
    }
  }
  const out = { height: 0, cliff: 0, meadow: 0, dry: 0 };
  return (x, z) => {
    const fx = (x - x0) / STEP, fz = (z - z0) / STEP;
    const i = Math.min(nx - 2, Math.max(0, Math.floor(fx))), j = Math.min(nz - 2, Math.max(0, Math.floor(fz)));
    const tx = fx - i, tz = fz - j, a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    const mix = (f) => (f[a] * (1 - tx) + f[b] * tx) * (1 - tz) + (f[c] * (1 - tx) + f[d] * tx) * tz;
    out.height = mix(height);
    out.meadow = mix(meadow);
    out.dry = mix(dry);
    out.cliff = Math.max(cliff[a], cliff[b], cliff[c], cliff[d]);   // none of it on or under a cliff
    return out;
  };
}

/** Where the tufts grow: [{ x, y, z, s, r, meadow, dry }], shuffled, no more than MAX_TUFTS. */
function plant(terrain) {
  const { W, H, seed } = terrain;
  const R = rng(seed * 104729 + 7);
  const starts = terrain.map.startPositions || [];
  const at = survey(terrain);
  // The tiles within reach of a base's yard, so that only tufts there measure how far each base is.
  const yards = new Set();
  for (const p of starts) for (let j = -4; j <= 4; j++) for (let i = -4; i <= 4; i++) yards.add((p.y + j) * 4096 + p.x + i);
  const items = [];
  for (let z = -EDGE; z < H + EDGE; z += SPACING) {
    for (let x = -EDGE; x < W + EDGE; x += SPACING) {
      const jx = x + (R() - 0.5) * 0.18, jz = z + (R() - 0.5) * 0.18;
      if (terrain.outside(jx, jz) > 3) continue;
      const { height, cliff, meadow, dry } = at(jx, jz);
      if (cliff > 0.04) continue;
      // Meadows and bare patches; a little thinner where bases start, so the yards read clearly.
      let dens = smoothstep(0.3, 0.6, meadow) * 0.85 + 0.15 - dry * 0.5;
      if (yards.has(Math.floor(jz) * 4096 + Math.floor(jx)) && starts.some((p) => Math.hypot(p.x + 0.5 - jx, p.y + 0.5 - jz) < 2.5)) dens *= 0.35;
      if (R() > dens) continue;
      // Flowers keep to the lush meadows, in drifts, each drift mostly one color.
      const drift = meadow > 0.52 ? fbm(jx * 0.4, jz * 0.4, seed + 123) : 0;
      const flower = drift > 0.6 && R() < (drift - 0.6) * 3 ? 1 + Math.floor((fbm(jx * 0.13, jz * 0.13, seed + 131) * 9 + R() * 1.2) % FLOWERS.length) : 0;
      items.push({ x: jx, y: height, z: jz, s: 0.7 + R() * 0.7, r: R() * Math.PI * 2, meadow, dry, flower });
    }
  }
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  items.length = Math.min(items.length, MAX_TUFTS);
  return items;
}

/** The grass of a terrain: group goes in the scene; setShare and update decide how much of it is drawn. */
export class Grass {
  constructor(terrain) {
    this.group = new THREE.Group();
    this.group.name = 'grass';
    this.share = 1;
    this.chunks = [];
    const byChunk = new Map();
    for (const it of plant(terrain)) {
      const key = `${Math.floor((it.x + EDGE) / CHUNK)},${Math.floor((it.z + EDGE) / CHUNK)}`;
      let list = byChunk.get(key);
      if (!list) byChunk.set(key, list = []);
      list.push(it);
    }
    this.geo = tuftGeometry();
    this.flowers = flowerGeometry();
    this.mat = grassMaterial(terrain);
    const petals = FLOWERS.map((hex) => new THREE.Color(hex));
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Color(), lush = new THREE.Color('#4f7a2c'), fresh = new THREE.Color('#7da343'), straw = new THREE.Color('#a39a58');
    // A chunk's grass is one mesh and its flowers, if it has any, another.
    const lots = [];
    for (const items of byChunk.values()) lots.push(items.filter((it) => !it.flower), items.filter((it) => it.flower));
    for (const items of lots) {
      if (!items.length) continue;
      const mesh = new THREE.InstancedMesh(items[0].flower ? this.flowers : this.geo, this.mat, items.length);
      items.forEach((it, i) => {
        m.compose(v.set(it.x, it.y - 0.01, it.z), q.setFromAxisAngle(up, it.r), s.set(it.s, it.s * (0.8 + it.meadow * 0.6), it.s));
        mesh.setMatrixAt(i, m);
        if (it.flower) c.copy(petals[it.flower - 1]);
        else c.copy(lush).lerp(fresh, smoothstep(0.35, 0.7, it.meadow)).lerp(straw, it.dry * 0.8);
        mesh.setColorAt(i, c);
      });
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.computeBoundingSphere();   // of every tuft in it: what the camera's frustum is tested against
      const { center, radius } = mesh.boundingSphere;
      this.chunks.push({ mesh, n: items.length, x: center.x, y: center.y, z: center.z, r: radius });
      this.group.add(mesh);
    }
    this.total = this.chunks.reduce((t, k) => t + k.n, 0);
  }

  /** The share of the tufts the view's level of detail allows (0 to 1). */
  setShare(share) { this.share = share; }

  /** Every frame: each chunk shows the share of its tufts its distance from the camera calls for. */
  update(camera) {
    const p = camera.position;
    this.shown = 0;
    for (const k of this.chunks) {
      const d = Math.hypot(p.x - k.x, p.y - k.y, p.z - k.z) - k.r;
      const lod = d <= NEAR ? 1 : d >= FAR ? FAR_SHARE : 1 - (1 - FAR_SHARE) * (d - NEAR) / (FAR - NEAR);
      const n = Math.round(k.n * this.share * lod);
      k.mesh.count = n;
      k.mesh.visible = n > 0;
      this.shown += n;
    }
  }

  dispose() {
    for (const k of this.chunks) k.mesh.dispose();
    this.geo.dispose();
    this.flowers.dispose();
    this.mat.dispose();
  }
}
