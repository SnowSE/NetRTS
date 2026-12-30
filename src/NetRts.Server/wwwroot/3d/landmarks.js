// 3D match view: landmarks of Sanpete County and Snow College, standing in the hills around the
// battlefield (Snow College theme only). The valley is laid out roughly as it is on a map, with the
// battlefield where Ephraim and the campus are: Fairview's mammoth, Spring City and Moroni's turkey farms
// to the north, the Ephraim Co-op and granary in town to the west, the Manti Temple on its hill and
// Palisade Reservoir to the south, and the Snow "S" on the mountainside to the east.
//
// They're scenery: off the map, never in a unit's way. The ground is leveled under each one (terrain.js
// asks landmarkSites before it shapes the hills), and the forest keeps clear of them.
import * as THREE from 'three';
import { col, Builder, box, cyl, ball, cone, prism } from './kit.js';
import { bakeShade } from './shade.js';
import { waterMaterial } from './water.js';

const C = {
  oolite: col('#e6dcc6'), ooliteShade: col('#cfc3a6'), stoneWarm: col('#cdb994'), stoneTan: col('#bfa77f'), stoneGray: col('#a8a196'),
  roofGray: col('#7d8288'), roofDark: col('#4f4a46'), shingle: col('#5a4636'), metal: col('#b9bec4'),
  glass: col('#36414d'), trim: col('#f1eee6'), brick: col('#9b4f3a'), lawn: col('#5d8a3a'), path: col('#cbbf9f'),
  pine: col('#2f5a3a'), pineLight: col('#3f6e44'), poplar: col('#5b8a3c'), trunk: col('#5a4030'),
  bone: col('#efe5cf'), boneShade: col('#d9cdb2'), white: col('#f3f1ea'),
  fence: col('#e9e4d8'), terrace: col('#7d6b52'), wood: col('#8a6440'), signRed: col('#7a2a2a'), sand: col('#c9b78f'),
};

/**
 * Where each landmark stands: which side of the map (n, s, e, w), how far along that side (0..1), how
 * far out past the edge, the radius of ground leveled for it, and how much it raises (a hill) or sinks
 * (a basin) that ground. `onSlope` landmarks lie on the hillside instead of on leveled ground.
 */
const SITES = [
  { key: 'mammoth', name: 'The Fairview mammoth', place: 'Fairview Museum of History and Art', side: 'n', along: 0.28, out: 8, r: 4.2, build: mammoth },
  { key: 'springCity', name: 'Spring City', place: 'A whole town on the National Register', side: 'n', along: 0.72, out: 8.5, r: 4.6, build: springCity },
  { key: 'moroni', name: 'Moroni turkey farms', place: 'Moroni, home of Sanpete’s turkey farms', side: 'w', along: 0.2, out: 8.5, r: 4.6, build: turkeyFarm },
  { key: 'coop', name: 'Ephraim Co-op', place: 'Main Street, Ephraim, and the Relief Society granary', side: 'w', along: 0.64, out: 7.5, r: 4.0, build: coop },
  { key: 'temple', name: 'Manti Temple', place: 'On Temple Hill, Manti', side: 's', along: 0.42, out: 9.5, r: 5.6, lift: 1.3, build: temple },
  { key: 'palisade', name: 'Palisade Reservoir', place: 'Palisade State Park, Sterling', side: 's', along: 0.84, out: 9, r: 5.4, lift: -0.55, build: reservoir },
  { key: 'snowS', name: 'The Snow “S”', place: 'On the hill east of campus since 1926', side: 'e', along: 0.5, out: 24.5, r: 0, onSlope: true },   // up the hill past the lake and its bank (water.js)
];

/** The leveled sites for a map: positions, the facing (toward the battlefield) and the ground height. */
export function landmarkSites(W, H, rawHeight) {
  return SITES.map((s) => {
    const x = s.side === 'w' ? -s.out : s.side === 'e' ? W + s.out : s.along * W;
    const z = s.side === 'n' ? -s.out : s.side === 's' ? H + s.out : s.along * H;
    return { ...s, x, z, yaw: Math.atan2(W / 2 - x, H / 2 - z), h: rawHeight(x, z), lift: s.lift ?? 0 };
  });
}

/** Ground height at a distance `d` from a site's middle: level (or the hill or basin) inside r, blending out over 2.5 tiles. */
export function siteHeight(site, d, h) {
  if (!site.r || d > site.r + 2.5) return h;
  const level = site.h + site.lift * (1 - smoothstep(site.r * 0.75, site.r + 0.5, d));
  return h + (level - h) * (1 - smoothstep(site.r, site.r + 2.5, d));
}

/** Landmarks are drawn a little larger than the battlefield's buildings, so they read from the valley. */
const SCALE = 1.25;

const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** The landmarks' meshes (one per landmark) and where their name tags go. */
export function buildLandmarks(terrain) {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.8, metalness: 0.02 });
  const tags = [];
  for (const site of terrain.sites) {
    if (site.onSlope) {
      const mesh = snowS(terrain, site.x, site.z);
      mesh.userData = { plain: C.white.clone(), at: new THREE.Vector3(site.x, terrain.heightAt(site.x, site.z), site.z) };
      terrain.letter = mesh;   // customs.js colors it
      group.add(mesh);
      tags.push({ site, pos: new THREE.Vector3(site.x, terrain.heightAt(site.x, site.z) + 3.4, site.z) });
      continue;
    }
    const b = new Builder();
    const extra = site.build(b, site) || {};
    const mesh = new THREE.Mesh(bakeShade(b.build()), mat);
    const y = extra.rim ? site.h : site.h + site.lift;   // a basin's model stands on its rim
    mesh.position.set(site.x, y, site.z);
    mesh.rotation.y = site.yaw;
    mesh.scale.setScalar(SCALE);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    if (extra.head) {   // a part that turns by itself: the mammoth's skull (whimsy.js turns it)
      const head = new THREE.Mesh(bakeShade(extra.head.geometry, { ground: false }), mat);
      head.position.fromArray(extra.head.at);
      head.castShadow = true;
      mesh.add(head);
      terrain.watcher = head;
    }
    if (extra.flock) terrain.flock = { mesh, scale: SCALE, birds: extra.flock };
    if (extra.water) {
      const water = new THREE.Mesh(extra.water, waterMaterial(terrain.uniforms));
      water.position.set(site.x, y + extra.waterY * SCALE, site.z);
      water.scale.setScalar(SCALE);
      water.receiveShadow = true;
      group.add(water);
    }
    tags.push({ site, pos: new THREE.Vector3(site.x, y + (extra.top ?? 1.6) * SCALE + 0.4, site.z) });
  }
  return { group, tags };
}

// ---------------------------------------------------------------- shared bits

function pine(b, x, z, s = 1) {
  b.add(cyl(0.04 * s, 0.06 * s, 0.3 * s, 5), C.trunk, { at: [x, 0.15 * s, z] });
  [[0.32, 0.45, 0.45], [0.25, 0.4, 0.7], [0.16, 0.32, 0.92]].forEach(([r, h, y], i) =>
    b.add(cone(r * s, h * s, 7), i % 2 ? C.pineLight : C.pine, { at: [x, y * s, z] }));
}

/** A Lombardy poplar: the tall, narrow windbreak trees along Sanpete's fields and streets. */
function poplar(b, x, z, s = 1) {
  b.add(cyl(0.03 * s, 0.045 * s, 0.25 * s, 5), C.trunk, { at: [x, 0.12 * s, z] });
  b.add(ball(0.2 * s, 1), C.poplar, { at: [x, 0.75 * s, z], scale: [0.85, 3.2, 0.85] });
}

/** The leveled ground: a lawn on a terrace whose earth-and-stone sides show where the hill drops away. */
function lawn(b, w, d, color = C.lawn) {
  b.add(box(w, 0.06, d), color, { at: [0, 0.0, 0] });
  b.add(box(w - 0.04, 2.4, d - 0.04), C.terrace, { at: [0, -1.23, 0] });
}

/** A gabled stone house: walls, a steep roof along x, a chimney, windows and a door facing +z. */
function house(b, x, z, w, d, h, { wall = C.stoneWarm, roof = C.shingle, ry = 0 } = {}) {
  const at = (lx, ly, lz) => {
    const c = Math.cos(ry), s = Math.sin(ry);
    return [x + lx * c + lz * s, ly, z - lx * s + lz * c];
  };
  b.add(box(w, h, d), wall, { at: at(0, h / 2, 0), rot: [0, ry, 0] });
  b.add(prism(d + 0.08, h * 0.75, w + 0.08), roof, { at: at(0, h + h * 0.375, 0), rot: [0, ry + Math.PI / 2, 0] });
  b.add(box(0.08, h * 0.6, 0.08), C.stoneGray, { at: at(w * 0.3, h * 1.35, 0), rot: [0, ry, 0] });
  b.add(box(0.1, 0.2, 0.02), C.wood, { at: at(0, 0.1, d / 2 + 0.01), rot: [0, ry, 0] });
  for (const wx of [-w * 0.3, w * 0.3]) b.add(box(0.1, 0.12, 0.02), C.glass, { at: at(wx, h * 0.55, d / 2 + 0.01), rot: [0, ry, 0] });
}

function fenceLine(b, x0, z0, x1, z1) {
  const n = Math.max(2, Math.round(Math.hypot(x1 - x0, z1 - z0) / 0.25));
  const ang = Math.atan2(x1 - x0, z1 - z0);
  for (let i = 0; i <= n; i++) b.add(box(0.025, 0.14, 0.025), C.fence, { at: [x0 + ((x1 - x0) * i) / n, 0.07, z0 + ((z1 - z0) * i) / n] });
  const len = Math.hypot(x1 - x0, z1 - z0);
  b.add(box(0.015, 0.02, len), C.fence, { at: [(x0 + x1) / 2, 0.1, (z0 + z1) / 2], rot: [0, ang, 0] });
}

// ---------------------------------------------------------------- the landmarks

/**
 * The Manti Temple: cream oolite limestone on its terraced hill, a long hall between two tall square
 * towers, each rising to an octagonal stage and a cap.
 */
function temple(b) {
  lawn(b, 5.4, 4);
  // Terrace walls stepping down the hill in front.
  b.add(box(5.2, 0.2, 0.12), C.ooliteShade, { at: [0, 0.05, 2.1] });
  b.add(box(0.8, 0.04, 2.0), C.path, { at: [0, 0.04, 2.6] });
  const H = 1.15;
  b.add(box(3.1, 0.18, 1.5), C.ooliteShade, { at: [0, 0.09, 0] });
  b.add(box(2.9, H, 1.3), C.oolite, { at: [0, 0.18 + H / 2, 0] });
  b.add(prism(1.36, 0.32, 2.9), C.roofGray, { at: [0, 0.18 + H + 0.16, 0], rot: [0, Math.PI / 2, 0] });
  // Tall arched windows down both long sides.
  for (let i = -4; i <= 4; i++) {
    for (const zz of [0.656, -0.656]) {
      b.add(box(0.13, 0.5, 0.02), C.glass, { at: [i * 0.3, 0.75, zz] });
      b.add(cyl(0.065, 0.065, 0.02, 8, 1), C.glass, { at: [i * 0.3, 1.0, zz], rot: [Math.PI / 2, 0, 0] });
    }
  }
  for (const tx of [-1.85, 1.85]) {
    const top = 2.45;
    b.add(box(0.95, top, 0.95), C.oolite, { at: [tx, top / 2, 0] });
    b.add(box(1.02, 0.08, 1.02), C.ooliteShade, { at: [tx, top - 0.02, 0] });
    // Corner turrets.
    for (const [cx, cz] of [[-0.44, -0.44], [0.44, -0.44], [-0.44, 0.44], [0.44, 0.44]]) {
      b.add(cyl(0.07, 0.07, 0.3, 6), C.oolite, { at: [tx + cx, top + 0.13, cz] });
      b.add(cone(0.08, 0.16, 6), C.roofGray, { at: [tx + cx, top + 0.36, cz] });
    }
    b.add(cyl(0.34, 0.38, 0.5, 8), C.oolite, { at: [tx, top + 0.25, 0] });
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      b.add(box(0.08, 0.26, 0.02), C.glass, { at: [tx + Math.sin(a) * 0.36, top + 0.27, Math.cos(a) * 0.36], rot: [0, a, 0] });
    }
    b.add(cone(0.38, 0.42, 8), C.roofGray, { at: [tx, top + 0.71, 0] });
    b.add(cyl(0.015, 0.015, 0.22, 4), C.trim, { at: [tx, top + 1.02, 0] });
    for (let r = 0; r < 4; r++) {
      for (const zz of [0.481, -0.481]) b.add(box(0.12, 0.26, 0.02), C.glass, { at: [tx, 0.5 + r * 0.5, zz] });
    }
  }
  for (const [x, z] of [[-2.7, 1.7], [2.7, 1.7], [-2.8, -1.6], [2.8, -1.7], [-2.2, -2.0], [2.1, 1.9]]) pine(b, x, z, 1.2);
  return { top: 3.5 };
}

/**
 * Fairview's mammoth: a skeleton like the one found in the mountains east of Fairview in 1988, on a
 * plinth beside the museum that shows its replica.
 */
function mammoth(b) {
  lawn(b, 5, 4);
  b.add(box(2.9, 0.22, 1.3), col('#6f6a62'), { at: [0.2, 0.11, 0.4] });
  const y0 = 0.22;
  // Spine, from the hips up over the shoulders.
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    b.add(ball(0.075 - t * 0.01, 0), C.bone, { at: [-0.85 + t * 1.6, y0 + 1.15 + Math.sin(t * Math.PI * 0.9) * 0.28, 0.4] });
  }
  // Ribs hanging from it.
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const r = 0.3 + Math.sin(t * Math.PI) * 0.14;
    const x = -0.45 + t * 1.0;
    b.add(new THREE.TorusGeometry(r, 0.022, 4, 10, Math.PI), C.boneShade,
      { at: [x, y0 + 1.33 + Math.sin((x + 0.85) / 1.6 * Math.PI * 0.9) * 0.12, 0.4], rot: [Math.PI, Math.PI / 2, 0] });
  }
  // Legs, pelvis, skull and the great curling tusks.
  for (const [x, z] of [[0.55, 0.17], [0.55, 0.63], [-0.72, 0.17], [-0.72, 0.63]]) {
    b.add(cyl(0.05, 0.065, 0.5, 6), C.bone, { at: [x, y0 + 0.25, z] });
    b.add(cyl(0.06, 0.05, 0.5, 6), C.bone, { at: [x, y0 + 0.74, z] });
    b.add(ball(0.065, 0), C.boneShade, { at: [x, y0 + 0.5, z] });
  }
  b.add(box(0.3, 0.3, 0.6), C.boneShade, { at: [-0.85, y0 + 1.12, 0.4] });
  // The skull, the jaw and the tusks are a piece of their own, measured from the neck it turns on.
  const head = new Builder();
  head.add(ball(0.27, 1), C.bone, { at: [0.22, 0.12, 0], scale: [1.1, 1.05, 0.9] });
  head.add(box(0.2, 0.12, 0.3), C.boneShade, { at: [0.34, -0.13, 0] });
  for (const side of [-1, 1]) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.34, -0.1, side * 0.12), new THREE.Vector3(0.67, -0.45, side * 0.24),
      new THREE.Vector3(1.02, -0.4, side * 0.2), new THREE.Vector3(1.12, -0.05, side * 0.04)]);
    head.add(new THREE.TubeGeometry(curve, 12, 0.045, 5), C.bone);
  }
  // The museum: a low brick building behind.
  b.add(box(2.4, 0.75, 1.0), C.brick, { at: [0, 0.37, -1.3] });
  b.add(box(2.5, 0.06, 1.1), C.trim, { at: [0, 0.77, -1.3] });
  for (let i = -3; i <= 3; i++) b.add(box(0.18, 0.28, 0.02), C.glass, { at: [i * 0.32, 0.4, -0.79] });
  b.add(box(0.3, 0.4, 0.02), C.wood, { at: [1.0, 0.2, -0.79] });
  for (const [x, z] of [[-2.0, 1.4], [2.1, -1.5], [-2.1, -1.4], [2.2, 1.3]]) poplar(b, x, z, 1.1);
  return { top: 2.2, head: { geometry: head.build(), at: [0.78, y0 + 1.3, 0.4] } };
}

/**
 * Spring City: the whole town is on the National Register of Historic Places. Scandinavian stone houses
 * with steep roofs along a lane of poplars, and the old stone schoolhouse with its bell cupola.
 */
function springCity(b) {
  lawn(b, 6, 5);
  b.add(box(5.2, 0.03, 0.4), C.path, { at: [0, 0.04, 0.6] });
  house(b, -1.7, 1.5, 0.75, 0.6, 0.5);
  house(b, -0.4, 1.6, 0.65, 0.55, 0.48, { wall: C.stoneTan });
  house(b, 1.9, 1.55, 0.8, 0.6, 0.52, { roof: C.roofDark });
  house(b, 1.7, -0.6, 0.7, 0.55, 0.5, { ry: Math.PI, wall: C.stoneTan });
  // The schoolhouse: two stories of stone, a hipped roof and a bell cupola.
  b.add(box(1.3, 0.95, 0.9), C.oolite, { at: [-0.9, 0.475, -0.6] });
  b.add(cone(Math.SQRT1_2, 0.4, 4).rotateY(Math.PI / 4), C.shingle, { at: [-0.9, 1.15, -0.6], scale: [1.45, 1, 1.05] });
  b.add(box(0.26, 0.3, 0.26), C.trim, { at: [-0.9, 1.45, -0.6] });
  b.add(cone(0.23, 0.26, 4).rotateY(Math.PI / 4), C.roofDark, { at: [-0.9, 1.73, -0.6] });
  for (let r = 0; r < 2; r++) for (let i = -2; i <= 2; i++) b.add(box(0.12, 0.2, 0.02), C.glass, { at: [-0.9 + i * 0.24, 0.3 + r * 0.42, -0.14] });
  for (let i = -5; i <= 5; i++) poplar(b, i * 0.48, 0.15, 0.9 + (i % 2) * 0.12);
  fenceLine(b, -2.5, 2.2, 2.6, 2.2);
  return { top: 2.0 };
}

/** Moroni's turkey farms: long white barns with metal roofs, feed silos, and a yard of white turkeys. */
function turkeyFarm(b) {
  lawn(b, 6, 5, col('#6d8a42'));
  for (const z of [-1.4, -0.4, 0.6]) {
    b.add(box(3.2, 0.36, 0.62), C.white, { at: [-0.4, 0.18, z] });
    b.add(prism(0.7, 0.2, 3.3), C.metal, { at: [-0.4, 0.46, z], rot: [0, Math.PI / 2, 0] });
    for (let i = -6; i <= 6; i++) b.add(box(0.12, 0.06, 0.02), C.glass, { at: [-0.4 + i * 0.24, 0.24, z + 0.315] });
  }
  for (const [x, z] of [[1.75, -1.3], [1.75, -0.7]]) {
    b.add(cyl(0.22, 0.22, 1.1, 10), C.metal, { at: [x, 0.55, z] });
    b.add(cone(0.24, 0.22, 10), C.metal, { at: [x, 1.21, z] });
  }
  // The yard and its flock: where each bird stands and which way it faces (whimsy.js draws them).
  let seed = 11;
  const r = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const flock = Array.from({ length: 46 }, () => [-1.9 + r() * 3.6, 1.25 + r() * 0.85, r() * Math.PI * 2]);
  fenceLine(b, -2.1, 1.1, 2.0, 1.1);
  fenceLine(b, -2.1, 2.25, 2.0, 2.25);
  fenceLine(b, -2.1, 1.1, -2.1, 2.25);
  fenceLine(b, 2.0, 1.1, 2.0, 2.25);
  for (const x of [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5]) poplar(b, x, -2.2, 1.0);
  return { top: 1.5, flock };
}

/**
 * Ephraim's Main Street: the United Order Cooperative building, two stories of local oolite limestone
 * with shop windows below, and the stone Relief Society granary beside it, which the women of the
 * Relief Society owned.
 */
function coop(b) {
  lawn(b, 5, 4.6);
  b.add(box(4.6, 0.03, 0.8), C.roofDark, { at: [0, 0.04, 1.5] });   // Main Street
  b.add(box(1.8, 1.15, 1.1), C.stoneWarm, { at: [-0.4, 0.575, 0] });
  for (const side of [-1, 1]) for (let r = 0; r < 2; r++) for (const zz of [-0.25, 0.2]) {
    b.add(box(0.02, 0.24, 0.14), C.glass, { at: [-0.4 + side * 0.91, 0.32 + r * 0.55, zz] });
  }
  b.add(box(1.86, 0.18, 0.12), C.ooliteShade, { at: [-0.4, 1.2, 0.5] });   // the parapet
  b.add(box(0.7, 0.14, 0.1), C.ooliteShade, { at: [-0.4, 1.35, 0.5] });
  b.add(box(1.5, 0.12, 0.02), C.signRed, { at: [-0.4, 0.62, 0.56] });
  for (let i = -2; i <= 2; i++) {
    b.add(box(0.26, 0.38, 0.02), C.glass, { at: [-0.4 + i * 0.34, 0.27, 0.56] });
    b.add(box(0.14, 0.26, 0.02), C.glass, { at: [-0.4 + i * 0.34, 0.9, 0.56] });
    b.add(box(0.18, 0.03, 0.03), C.trim, { at: [-0.4 + i * 0.34, 0.76, 0.57] });
  }
  // The granary next door (c. 1872): two stories of stone, now Granary Arts.
  b.add(box(0.66, 0.85, 0.6), C.stoneWarm, { at: [1.35, 0.425, -0.1] });
  b.add(prism(0.7, 0.32, 0.72), C.shingle, { at: [1.35, 1.01, -0.1], rot: [0, Math.PI / 2, 0] });
  b.add(box(0.14, 0.24, 0.02), C.wood, { at: [1.35, 0.12, 0.21] });
  b.add(box(0.12, 0.16, 0.02), C.glass, { at: [1.35, 0.6, 0.21] });
  for (const x of [-2.0, -1.0, 0.0, 1.0, 2.0]) poplar(b, x, 2.05, 0.85);
  for (const [x, z] of [[1.9, -1.3], [-1.9, -1.4]]) pine(b, x, z, 1.0);
  return { top: 1.7 };
}

/** Palisade Reservoir: a mountain lake in a hollow, with a dock, a canoe, a sandy shore and pines. */
function reservoir(b) {
  b.add(new THREE.CircleGeometry(3.9, 28).rotateX(-Math.PI / 2), C.sand, { at: [0, -0.52, 0] });
  b.add(box(0.3, 0.05, 1.5), C.wood, { at: [1.6, -0.08, 1.9], rot: [0, -0.5, 0] });
  b.add(box(0.15, 0.06, 0.6), col('#b8532e'), { at: [0.6, -0.17, 1.2], rot: [0, 0.9, 0] });
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + 0.3;
    if (Math.abs(Math.sin(a) - 0.7) < 0.25 && Math.cos(a) > 0) continue;   // leave the shore by the dock open
    pine(b, Math.cos(a) * 4.3, Math.sin(a) * 4.3, 0.9 + (i % 3) * 0.2);
  }
  // The water's surface (water.js draws it): deepest in the middle, nothing at the sand.
  const water = new THREE.CircleGeometry(3.4, 40).rotateX(-Math.PI / 2);
  const p = water.attributes.position;
  water.setAttribute('depth', new THREE.BufferAttribute(Float32Array.from({ length: p.count }, (_, i) => (1 - Math.hypot(p.getX(i), p.getZ(i)) / 3.4) * 0.9), 1));
  return { top: 1.4, water, waterY: -0.15, rim: true };
}

/**
 * The Snow "S": the big white letter students laid out on the hill east of campus in 1926. It lies on
 * the mountainside facing the valley, built point by point on the slope.
 */
function snowS(terrain, cx, cz) {
  // The letter in its own plane: u across (toward +z, the right of someone looking east), v up the hill (+x).
  const R = 2.3, w = 1.0, pts = [];
  for (let i = 0; i <= 28; i++) { const a = THREE.MathUtils.degToRad(25 + (i / 28) * 245); pts.push([Math.cos(a) * R, R + Math.sin(a) * R]); }
  for (let i = 1; i <= 28; i++) { const a = THREE.MathUtils.degToRad(90 - (i / 28) * 245); pts.push([Math.cos(a) * R, -R + Math.sin(a) * R]); }
  const pos = [];
  const place = (u, v) => { const x = cx + v * 1.1, z = cz + u; return [x, terrain.meshAt(x, z) + 0.12, z]; };
  for (let i = 0; i < pts.length - 1; i++) {
    const [u0, v0] = pts[i], [u1, v1] = pts[i + 1];
    const du = u1 - u0, dv = v1 - v0, len = Math.hypot(du, dv) || 1;
    const nu = -dv / len * w / 2, nv = du / len * w / 2;
    // Three strips across the stroke, each corner on the ground as it is drawn (terrain.meshAt): laid on
    // the finer ground of heightAt, the lower half of the letter lay buried under the hill's coarse mesh.
    for (let k = 0; k < 3; k++) {
      const e0 = 1 - (k * 2) / 3, e1 = 1 - ((k + 1) * 2) / 3;
      const a = place(u0 + nu * e0, v0 + nv * e0), b2 = place(u0 + nu * e1, v0 + nv * e1), c = place(u1 + nu * e0, v1 + nv * e0), d = place(u1 + nu * e1, v1 + nv * e1);
      pos.push(...a, ...b2, ...c, ...b2, ...d, ...c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: C.white, roughness: 0.9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }));
  mesh.receiveShadow = true;
  return mesh;
}

