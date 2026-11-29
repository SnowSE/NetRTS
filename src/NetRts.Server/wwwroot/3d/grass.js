// 3D match view: grass on the valley floor. Tufts of a few blades, thick in the meadows and thin on dry
// ground, swaying in the wind. They read the ground marks (groundmarks.js): where units have worn a path
// the grass is trodden flat, and where fire has been it's gone. The tufts are shuffled, so showing the first
// part of them (mesh.count, set by the view's level of detail) thins the whole field evenly.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, rng, smoothstep } from './noise.js';

const MAX_TUFTS = 120000;
const SPACING = 0.28;   // tiles between candidate tufts, before the meadows thin them

/** One tuft: five blades leaning out from the middle, dark at the root and light at the tip. */
function tuftGeometry() {
  const blades = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + i * 0.7;
    const lean = 0.04 + (i % 3) * 0.02, h = 0.16 + (i % 2) * 0.06, w = 0.026;
    const ox = Math.cos(a) * 0.035, oz = Math.sin(a) * 0.035;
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

/** The grass for a terrain: one instanced mesh; mesh.userData.total tufts, of which the view shows mesh.count. */
export function buildGrass(terrain) {
  const { W, H, seed } = terrain;
  const R = rng(seed * 104729 + 7);
  const starts = terrain.map.startPositions || [];
  const items = [];
  for (let z = -4; z < H + 4; z += SPACING) {
    for (let x = -4; x < W + 4; x += SPACING) {
      const jx = x + (R() - 0.5) * 0.3, jz = z + (R() - 0.5) * 0.3;
      if (terrain.outside(jx, jz) > 3) continue;
      const h = terrain.heightAt(jx, jz);
      if (terrain.lastCliff > 0.04) continue;
      // Meadows and bare patches; a little thinner where bases start, so the yards read clearly.
      const meadow = fbm(jx * 0.11, jz * 0.11, seed + 77);
      const dry = smoothstep(0.62, 0.85, fbm(jx * 0.06 + 40, jz * 0.06, seed + 41));
      let dens = smoothstep(0.3, 0.6, meadow) * 0.85 + 0.15 - dry * 0.5;
      if (starts.some((p) => Math.hypot(p.x + 0.5 - jx, p.y + 0.5 - jz) < 2.5)) dens *= 0.35;
      if (R() > dens) continue;
      items.push({ x: jx, y: h, z: jz, s: 0.7 + R() * 0.7, r: R() * Math.PI * 2, meadow, dry });
    }
  }

  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(R() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  items.length = Math.min(items.length, MAX_TUFTS);

  const geo = tuftGeometry();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, side: THREE.DoubleSide });
  const u = terrain.uniforms;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uMarks: u.uMarks, uMapSize: u.uMapSize, uTime: u.uTime });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uMarks; uniform vec2 uMapSize; uniform float uTime;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec4 root = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 m = root.xz / uMapSize;
          float inMap = step(0.0, m.x) * step(0.0, m.y) * step(m.x, 1.0) * step(m.y, 1.0);
          vec2 mk = texture2D(uMarks, m).rg * inMap;
          // Trodden flat on a path; burned away.
          float keep = (1.0 - smoothstep(0.12, 0.55, mk.r)) * (1.0 - smoothstep(0.05, 0.3, mk.g));
          transformed.y *= keep;
          float sway = sin(uTime * 1.5 + root.x * 0.7 + root.z * 0.45) + 0.45 * sin(uTime * 2.6 + root.x * 1.9 - root.z * 0.8);
          transformed.xz += vec2(0.7, 0.35) * sway * 0.12 * position.y * keep;
        }`);
  };
  mat.customProgramCacheKey = () => 'netrts-grass';

  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  mesh.count = items.length;
  mesh.userData.total = items.length;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  const c = new THREE.Color(), lush = new THREE.Color('#4f7a2c'), fresh = new THREE.Color('#7da343'), straw = new THREE.Color('#a39a58');
  items.forEach((it, i) => {
    m.compose(v.set(it.x, it.y - 0.01, it.z), q.setFromAxisAngle(up, it.r), s.set(it.s, it.s * (0.8 + it.meadow * 0.6), it.s));
    mesh.setMatrixAt(i, m);
    c.copy(lush).lerp(fresh, smoothstep(0.35, 0.7, it.meadow)).lerp(straw, it.dry * 0.8);
    mesh.setColorAt(i, c);
  });
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.frustumCulled = false;
  mesh.name = 'grass';
  return mesh;
}
