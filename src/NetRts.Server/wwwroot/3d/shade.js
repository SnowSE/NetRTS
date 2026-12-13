// 3D match view: shade baked into a model's own colors. The sun's shadow map is too coarse to reach into
// a doorway or under an eave, so a model lit by it alone looks like its parts are floating beside each
// other. bakeShade darkens each corner by how closed in it is: where a wall meets the ground or a porch,
// under a roof's overhang, between a wheel and its axle. It's worked out once, when the model is made,
// and costs nothing to draw.
//
// How closed in: the model's surface is marked into a grid of small cells, and each corner counts the
// marked cells in the half-ball in front of its face. An open wall counts none; the inside of a right
// angle counts a full measure.
import * as THREE from 'three';

const REACH = 4;        // cells a corner looks out
const CLEAR = 1.3;      // cells in front of its own face it looks past (its own surface, marked a little unevenly)
const CELLS = 44;       // cells along the model's longest side

// Every cell within REACH of a corner, and how much it counts (nearer counts more).
const BALL = [];
let FULL = 0;           // what a wall standing square on the corner's face counts
for (let z = -REACH; z <= REACH; z++) {
  for (let y = -REACH; y <= REACH; y++) {
    for (let x = -REACH; x <= REACH; x++) {
      const d = Math.hypot(x, y, z);
      if (d > REACH || d === 0) continue;
      const w = 1 - d / (REACH + 0.5);
      BALL.push(x, y, z, w);
      if (x === 0 && y >= CLEAR) FULL += w;
    }
  }
}
FULL *= 1.5;            // a marked wall is one to two cells thick

/**
 * Darkens a geometry's vertex colors in its creases, on its undersides and (with `ground`) where it meets
 * the ground at y = 0. Self-lit parts (`glow`) are left alone. Returns the geometry it shaded: the same
 * one, or an unshared copy if it came with an index. `strength` is how dark the deepest crease gets.
 */
export function bakeShade(geometry, { strength = 0.55, ground = true } = {}) {
  const geo = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos = geo.attributes.position.array, n = geo.attributes.position.count;
  if (!geo.attributes.color) geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  const color = geo.attributes.color.array, glow = geo.attributes.glow?.array;
  geo.computeBoundingBox();
  const { min, max } = geo.boundingBox;
  const cell = Math.max(max.x - min.x, max.y - min.y, max.z - min.z, 1e-3) / CELLS;
  const pad = REACH + 1;
  const ox = min.x - pad * cell, oy = min.y - pad * cell, oz = min.z - pad * cell;
  const nx = Math.ceil((max.x - min.x) / cell) + 2 * pad + 1, ny = Math.ceil((max.y - min.y) / cell) + 2 * pad + 1, nz = Math.ceil((max.z - min.z) / cell) + 2 * pad + 1;
  const grid = new Uint8Array(nx * ny * nz);
  const mark = (x, y, z) => { grid[(Math.floor((z - oz) / cell) * ny + Math.floor((y - oy) / cell)) * nx + Math.floor((x - ox) / cell)] = 1; };

  // Mark the surface: points across every triangle, closer together than a cell.
  for (let t = 0; t < n; t += 3) {
    const a = t * 3, b = a + 3, c = a + 6;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const steps = Math.max(1, Math.ceil(Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(ux - vx, uy - vy, uz - vz)) / (cell * 0.9)));
    for (let i = 0; i <= steps; i++) {
      for (let j = 0; j <= steps - i; j++) {
        const s = i / steps, r = j / steps;
        mark(pos[a] + ux * s + vx * r, pos[a + 1] + uy * s + vy * r, pos[a + 2] + uz * s + vz * r);
      }
    }
  }
  // The ground the model stands on, one cell thick.
  const gy = Math.floor((-0.5 * cell - oy) / cell);
  if (ground && gy >= 0 && gy < ny) for (let z = 0; z < nz; z++) grid.fill(1, (z * ny + gy) * nx, (z * ny + gy) * nx + nx);

  // Corners that share a place and a face share an answer, and faces that look the same way share the list
  // of cells they look at (most of a building's faces look one of six ways).
  const known = new Map(), looks = new Map();
  for (let t = 0; t < n; t += 3) {
    const a = t * 3;
    const ux = pos[a + 3] - pos[a], uy = pos[a + 4] - pos[a + 1], uz = pos[a + 5] - pos[a + 2];
    const vx = pos[a + 6] - pos[a], vy = pos[a + 7] - pos[a + 1], vz = pos[a + 8] - pos[a + 2];
    let fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const len = Math.hypot(fx, fy, fz) || 1;
    fx /= len; fy /= len; fz /= len;
    const face = (Math.round(fx * 7) + 7) * 225 + (Math.round(fy * 7) + 7) * 15 + Math.round(fz * 7) + 7;
    let look = looks.get(face);
    if (!look) {
      const at = [], weight = [];
      for (let o = 0; o < BALL.length; o += 4) {
        if (BALL[o] * fx + BALL[o + 1] * fy + BALL[o + 2] * fz < CLEAR) continue;
        at.push((BALL[o + 2] * ny + BALL[o + 1]) * nx + BALL[o]);
        weight.push(BALL[o + 3]);
      }
      looks.set(face, look = { at: Int32Array.from(at), weight: Float32Array.from(weight), under: 1 - 0.14 * Math.max(0, -fy) });
    }
    for (let k = t; k < t + 3; k++) {
      if (glow && glow[k] > 0) continue;
      const px = (pos[k * 3] - ox) / cell, py = (pos[k * 3 + 1] - oy) / cell, pz = (pos[k * 3 + 2] - oz) / cell;
      const key = ((Math.round(px * 4) * 512 + Math.round(py * 4)) * 512 + Math.round(pz * 4)) * 4096 + face;
      let shade = known.get(key);
      if (shade === undefined) {
        const home = (Math.floor(pz) * ny + Math.floor(py)) * nx + Math.floor(px), { at, weight } = look;
        let sum = 0;
        for (let o = 0; o < at.length; o++) if (grid[home + at[o]]) sum += weight[o];
        // Closed in, and a little more for a face that looks at the ground.
        shade = (1 - strength * Math.min(1, sum / FULL)) * look.under;
        known.set(key, shade);
      }
      color[k * 3] *= shade; color[k * 3 + 1] *= shade; color[k * 3 + 2] *= shade;
    }
  }
  geo.attributes.color.needsUpdate = true;
  return geo;
}
