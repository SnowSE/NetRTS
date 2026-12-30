// 3D match view: the land. Open tiles are a gently rolling valley floor; rock tiles rise into
// sandstone plateaus with layered cliffs; past the map's edge the ground climbs into mountains so the
// battlefield sits in a basin, with a lake in the valley to the east (water.js). What the ground is made of
// up close is surface.js's; what grows on it is scenery.js's and grass.js's. Everything is derived from the
// map, so a match always looks the same.
import * as THREE from 'three';
import { fbm, noise2, hash2, smoothstep, clamp } from './noise.js';
import { GroundMarks } from './groundmarks.js';
import { Grass, meadowAt } from './grass.js';
import { landmarkSites, siteHeight, buildLandmarks } from './landmarks.js';
import { fieldCasterDepth } from './atmosphere.js';
import { groundMaterial, releaseSurface } from './surface.js';
import { buildScenery } from './scenery.js';
import { Lake } from './water.js';

const MARGIN = 44;          // tiles of scenery beyond each edge of the map

const C = (hex) => new THREE.Color(hex);
const PAL = {
  grassA: C('#5f8636'), grassB: C('#86a04a'), meadow: C('#4d7a2b'), dry: C('#a59a5c'), sage: C('#7d9268'),
  dirt: C('#7f6547'), path: C('#9a8462'),
  strata: [C('#b8946a'), C('#9a7656'), C('#c8a77f'), C('#866d57'), C('#a9825c')],
  rockDark: C('#5e5248'), scrub: C('#6e7d45'), peak: C('#8d8a84'),
};

export class Terrain {
  /**
   * relief scales the plateaus (1 = full height; lower keeps low camera shots clear); landmarks puts
   * Sanpete County's and Snow College's landmarks in the hills around the map (landmarks.js).
   */
  constructor(map, { relief = 1, landmarks = false } = {}) {
    this.relief = relief;
    this.map = map;
    this.W = map.width;
    this.H = map.height;
    this.rock = new Uint8Array(this.W * this.H);
    let seed = 7;
    for (let y = 0; y < this.H; y++) {
      const row = map.terrain[y] || '';
      for (let x = 0; x < this.W; x++) {
        const r = row[x] === '#';
        this.rock[y * this.W + x] = r ? 1 : 0;
        if (r) seed = (seed * 31 + x * 7 + y * 13) | 0;
      }
    }
    this.seed = seed & 0xffff;
    this.group = new THREE.Group();
    this.marks = new GroundMarks(this.W, this.H);   // paths worn and ground burned during the match
    this.uniforms = {
      uMarks: { value: this.marks.texture },
      uPathCol: { value: C('#8a7356') },
      uBurnCol: { value: C('#1d1812') },
      uGrid: { value: 0 },
      uWater: { value: 1 },
      uMapSize: { value: new THREE.Vector2(this.W, this.H) },
      uVis: { value: null },
      uVisOn: { value: 0 },
      uTime: { value: 0 },
    };
    this.sites = [];
    if (landmarks) this.sites = landmarkSites(this.W, this.H, (x, z) => this.heightAt(x, z));
    // The lake is cut into the hills as they'd be without it (its level comes from them), then everything is built.
    this.lake = null;
    this.lake = new Lake(this.W, this.H, this.seed, (x, z) => this.heightAt(x, z));
    for (const p of map.startPositions || []) this.marks.wearYard(p.x + 0.5, p.y + 0.5, 3.4, this.seed);
    this.buildGround();
    this.group.add(this.marks.layScars(this.uniforms, (x, z) => this.heightAt(x, z)));
    this.buildScenery();
    this.grass = new Grass(this);
    this.group.add(this.grass.group);
  }

  isRock(tx, ty) {
    if (tx < 0 || ty < 0 || tx >= this.W || ty >= this.H) return true;
    return this.rock[ty * this.W + tx] === 1;
  }

  /** 0 on open ground .. 1 on rock, bilinear between tile centers. Off the map counts as rock. */
  rockiness(x, z) {
    const u = x - 0.5, v = z - 0.5;
    const x0 = Math.floor(u), z0 = Math.floor(v);
    const fx = u - x0, fz = v - z0;
    const a = this.isRock(x0, z0), b = this.isRock(x0 + 1, z0);
    const c = this.isRock(x0, z0 + 1), d = this.isRock(x0 + 1, z0 + 1);
    return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
  }

  outside(x, z) {
    const dx = Math.max(0, -x, x - this.W), dz = Math.max(0, -z, z - this.H);
    return Math.hypot(dx, dz);
  }

  /** How much of the plateau is here: 0 valley floor .. 1 plateau top. */
  cliff(x, z) {
    const s = this.seed;
    const jitter = (fbm(x * 0.45, z * 0.45, s) - 0.5) * 0.3;
    return smoothstep(0.37, 0.63, this.rockiness(x, z) + jitter);
  }

  /** Ground height. Also leaves the cliff value it worked out in this.lastCliff, so callers that need both don't pay for it twice. */
  heightAt(x, z) {
    const s = this.seed;
    const c = this.cliff(x, z);
    this.lastCliff = c;
    const ground = (fbm(x * 0.08, z * 0.08, s + 3) - 0.5) * 0.4;
    // Open ground, most of the map, has no plateau in it and doesn't work one out.
    const plateau = c === 0 ? 0 : 1.3 + fbm(x * 0.1, z * 0.1, s + 5) * 1.3 + (noise2(x * 1.1, z * 1.1, s + 9) - 0.5) * 0.14;
    let h = ground * (1 - c * 0.6) + c * plateau * this.relief;
    const d = this.outside(x, z);
    if (d > 0) {
      const k = smoothstep(0.5, 7, d);
      const ridges = 1 - Math.abs(noise2(x * 0.07, z * 0.07, s + 21) * 2 - 1);
      h += k * Math.pow(d, 1.12) * 0.4 * (0.45 + fbm(x * 0.05, z * 0.05, s + 11) * 0.8 + ridges * 0.45);
      // Leveled ground for the landmarks, eased in so the map's own edge never moves.
      for (const site of this.sites) {
        if (!site.r) continue;
        const sd = Math.hypot(x - site.x, z - site.z);
        if (sd < site.r + 2.5) h += (siteHeight(site, sd, h) - h) * smoothstep(0.3, 1.5, d);
      }
      if (this.lake) h = this.lake.carve(x, z, h, d);
    }
    return h;
  }

  /**
   * Ground height off a grid that fills in as it's asked about: points a quarter tile apart, mixed between.
   * The frame asks this for every unit; heightAt's layers of noise, for thousands of them, cost more than
   * drawing them. Off the grid (out in the mountains) it's heightAt.
   */
  groundAt(x, z) {
    const g = this.grid ??= { n: (this.W + 8) * 4 + 1, nz: (this.H + 8) * 4 + 1, h: new Float32Array(((this.W + 8) * 4 + 1) * ((this.H + 8) * 4 + 1)).fill(NaN) };
    const fx = (x + 4) * 4, fz = (z + 4) * 4, i = Math.floor(fx), j = Math.floor(fz);
    if (i < 0 || j < 0 || i >= g.n - 1 || j >= g.nz - 1) return this.heightAt(x, z);
    const k = j * g.n + i, h = g.h;
    if (h[k] !== h[k] || h[k + 1] !== h[k + 1] || h[k + g.n] !== h[k + g.n] || h[k + g.n + 1] !== h[k + g.n + 1]) {
      for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) h[k + dj * g.n + di] = this.heightAt((i + di) / 4 - 4, (j + dj) / 4 - 4);
    }
    const tx = fx - i, tz = fz - j;
    return (h[k] * (1 - tx) + h[k + 1] * tx) * (1 - tz) + (h[k + g.n] * (1 - tx) + h[k + g.n + 1] * tx) * tz;
  }

  /**
   * The ground as it is drawn at (x, z): on the mesh's own triangles. Out in the hills the mesh is coarse
   * (a tile and a half between corners) and cuts across what heightAt says, so anything laid flat on the
   * land there (the Snow "S") stands on this.
   */
  meshAt(x, z) {
    const cell = (at, v) => { let i = 0; while (i < at.length - 2 && at[i + 1] <= v) i++; return i; };
    const xs = this.xs, zs = this.zs, i = cell(xs, x), j = cell(zs, z);
    const tx = clamp((x - xs[i]) / (xs[i + 1] - xs[i]), 0, 1), tz = clamp((z - zs[j]) / (zs[j + 1] - zs[j]), 0, 1);
    const a = this.heightAt(xs[i], zs[j]), b = this.heightAt(xs[i + 1], zs[j]), c = this.heightAt(xs[i], zs[j + 1]), d = this.heightAt(xs[i + 1], zs[j + 1]);
    // The same diagonal buildGround cuts each square along.
    if ((i + j) & 1) return tx + tz <= 1 ? a + (b - a) * tx + (c - a) * tz : d + (c - d) * (1 - tx) + (b - d) * (1 - tz);
    return tz >= tx ? a + (c - a) * tz + (d - c) * tx : a + (b - a) * tx + (d - b) * tz;
  }

  /** Grid coordinates: dense over the map, stretching out into the mountains. */
  static axis(len, res) {
    const out = [];
    const inner0 = -3, inner1 = len + 3;
    const outer = 30;
    for (let i = outer; i >= 1; i--) out.push(inner0 - (MARGIN + inner0) * Math.pow(i / outer, 1.6));
    const n = Math.round((inner1 - inner0) * res);
    for (let i = 0; i <= n; i++) out.push(inner0 + (i / n) * (inner1 - inner0));
    for (let i = 1; i <= outer; i++) out.push(inner1 + (MARGIN - 3) * Math.pow(i / outer, 1.6));
    return out;
  }

  buildGround() {
    const { W, H } = this;
    const res = clamp(Math.floor(560 / (Math.max(W, H) + 6)), 2, 5);
    const xs = Terrain.axis(W, res), zs = Terrain.axis(H, res);
    this.xs = xs; this.zs = zs;
    const nx = xs.length, nz = zs.length;
    const pos = new Float32Array(nx * nz * 3);
    const cliffs = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i, x = xs[i], z = zs[j];
        pos[k * 3] = x; pos[k * 3 + 1] = this.heightAt(x, z); pos[k * 3 + 2] = z;
        cliffs[k] = this.lastCliff;
      }
    }
    const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    let t = 0;
    for (let j = 0; j < nz - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        // Alternate the diagonal so slopes don't all crease the same way.
        if ((i + j) & 1) { idx[t++] = a; idx[t++] = c; idx[t++] = b; idx[t++] = b; idx[t++] = c; idx[t++] = d; }
        else { idx[t++] = a; idx[t++] = c; idx[t++] = d; idx[t++] = a; idx[t++] = d; idx[t++] = b; }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();

    const col = new Float32Array(nx * nz * 3);
    const surf = new Float32Array(nx * nz * 2);   // how much bare earth, how dry: the shader paints by them (surface.js)
    const tmp = new THREE.Color(), tmp2 = new THREE.Color();
    const s = this.seed;
    for (let k = 0; k < nx * nz; k++) {
      const x = pos[k * 3], h = pos[k * 3 + 1], z = pos[k * 3 + 2];
      const c = cliffs[k];
      const d = this.outside(x, z);
      // Valley floor: grass with dry patches and a little dirt.
      const patch = fbm(x * 0.13, z * 0.13, s + 31);
      tmp.copy(PAL.grassA).lerp(PAL.grassB, smoothstep(0.35, 0.7, patch));
      // Deeper green under the meadows, so the blades growing there (grass.js) stand in grass, not on a lawn.
      tmp.lerp(PAL.meadow, smoothstep(0.3, 0.6, meadowAt(x, z, s)) * 0.45);
      const dry = smoothstep(0.62, 0.85, fbm(x * 0.06 + 40, z * 0.06, s + 41));
      tmp.lerp(PAL.dry, dry * 0.7);
      tmp.lerp(PAL.sage, smoothstep(0.55, 0.8, noise2(x * 0.5, z * 0.5, s + 7)) * 0.35);
      // Plateau tops: scrub.
      const top = c > 0.5 ? smoothstep(0.7, 0.98, c) : 0;
      if (top > 0) tmp.lerp(tmp2.copy(PAL.scrub).lerp(PAL.sage, noise2(x * 0.7, z * 0.7, s + 13)), top);
      // Dirt gathers at the foot of the cliffs. It, and the sandstone of the cliff faces, are the shader's to paint.
      surf[k * 2] = smoothstep(0.02, 0.3, c) * 0.75 * (1 - top);
      surf[k * 2 + 1] = dry * (1 - top);
      // High mountains turn gray.
      if (d > 0) tmp.lerp(PAL.peak, smoothstep(9, 22, h) * 0.8);
      // Tiny per-vertex variation breaks up flat color.
      const v = 0.93 + hash2(Math.round(x * 7), Math.round(z * 7), s) * 0.12;
      col[k * 3] = tmp.r * v; col[k * 3 + 1] = tmp.g * v; col[k * 3 + 2] = tmp.b * v;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('surf', new THREE.BufferAttribute(surf, 2));

    const mat = groundMaterial(this.uniforms, PAL);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.name = 'ground';
    this.ground = mesh;
    this.group.add(mesh);
  }

  /** What stands on the land: plants and stones (scenery.js), the lake, and the landmarks. */
  buildScenery() {
    const { W, H } = this;
    this.group.add(buildScenery(this, MARGIN), this.lake.mesh(this.uniforms, (x, z) => this.heightAt(x, z)));
    if (this.sites.length) {
      const { group, tags } = buildLandmarks(this);
      this.group.add(group);
      this.landmarkTags = tags;
    }
    // Only what stands on the field shades it (fieldCasterDepth).
    const depth = fieldCasterDepth(W, H);
    this.group.traverse((o) => { if (o.isMesh && o.castShadow) o.customDepthMaterial = depth; });
  }

  /** Whether (x, z) is on a landmark's ground (or across the "S"), where the forest keeps clear. */
  nearSite(x, z) {
    return this.sites.some((s) => Math.hypot(x - s.x, z - s.z) < (s.onSlope ? 6 : s.r + 2));
  }

  /** Visibility rows ('1' seen / '0' fogged) for the fog-of-war overlay, or null to clear it. */
  setVisibility(rows) {
    if (!rows?.length) { this.uniforms.uVisOn.value = 0; return; }
    const { W, H } = this;
    if (!this.visTex) {
      this.visData = new Uint8Array(W * H * 4);
      this.visTex = new THREE.DataTexture(this.visData, W, H);
      this.visTex.magFilter = THREE.LinearFilter;
      this.visTex.minFilter = THREE.LinearFilter;
      this.uniforms.uVis.value = this.visTex;
    }
    for (let y = 0; y < H; y++) {
      const row = rows[y] || '';
      for (let x = 0; x < W; x++) {
        const v = row[x] === '0' ? 0 : 255;
        const k = (y * W + x) * 4;
        this.visData[k] = v; this.visData[k + 1] = v; this.visData[k + 2] = v; this.visData[k + 3] = 255;
      }
    }
    this.visTex.needsUpdate = true;
    this.uniforms.uVisOn.value = 1;
  }

  dispose() {
    this.group.traverse((o) => {
      o.geometry?.dispose();
      if (o.material) [].concat(o.material).forEach((m) => { m.map?.dispose(); m.dispose(); });
    });
    this.grass.dispose();
    releaseSurface();
    this.visTex?.dispose();
    this.marks.dispose();
  }
}
