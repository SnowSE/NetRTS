// 3D match view: what grows and lies on the land. Firs and pines on the mountainsides and plateaus, aspen
// groves on the lower slopes (some turned gold), junipers and dead snags among them, boulders and slabs
// below the cliffs and along the lake, sage and rabbitbrush on the valley floor. Nothing stands where
// units walk except low brush and stones.
//
// Each kind is one instanced mesh: a small model with its own colors and baked shade (shade.js), tinted
// a little differently per plant. Trees and brush lean with the wind, more toward their tops.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { fbm, hash2, rng, smoothstep } from './noise.js';
import { bakeShade } from './shade.js';
import { UNDER_FOG } from './surface.js';

/** A primitive in one color, placed: the pieces a plant's model is merged from. */
function part(geo, hex, { at = [0, 0, 0], scale = [1, 1, 1], turn = 0 } = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  g.rotateY(turn).scale(...scale).translate(...at);
  const c = new THREE.Color(hex), n = g.attributes.position.count, colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

/** Pulls a model's corners in and out a little so it isn't a perfect solid; the same corner always moves the same way. */
function roughen(geo, amount, seed) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = 1 + (hash2(Math.round(p.getX(i) * 53), Math.round(p.getY(i) * 47) + Math.round(p.getZ(i) * 31), seed) - 0.5) * amount;
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k);
  }
  return geo;
}

const model = (parts, ground = true) => {
  const geo = bakeShade(mergeGeometries(parts), { strength: 0.55, ground });
  geo.computeVertexNormals();
  return geo;
};

const trunk = (h, r, hex = '#5a4030') => part(new THREE.CylinderGeometry(r * 0.7, r, h, 5), hex, { at: [0, h / 2, 0] });
const tier = (r, h, y, hex, turn = 0) => part(new THREE.ConeGeometry(r, h, 7), hex, { at: [0, y, 0], turn });
const blob = (r, hex, at, scale = [1, 1, 1], seed = 1) => part(roughen(new THREE.IcosahedronGeometry(r, 0), 0.3, seed), hex, { at, scale });

/** The models, by kind. Trees stand about one unit tall before they're scaled. */
const MODELS = {
  // A tall fir: four tiers of branches, each lighter than the one under it.
  fir: () => model([trunk(0.3, 0.05), tier(0.27, 0.36, 0.36, '#285238'), tier(0.22, 0.34, 0.54, '#2d5a3c', 0.5),
    tier(0.16, 0.3, 0.71, '#33633f', 1), tier(0.1, 0.26, 0.87, '#3b6e45', 1.5)]),
  // A pine: broader and shorter, three tiers.
  pine: () => model([trunk(0.26, 0.055), tier(0.34, 0.36, 0.36, '#2f5a36'), tier(0.26, 0.32, 0.54, '#37663b', 0.6), tier(0.16, 0.28, 0.7, '#3f7040', 1.2)]),
  // A quaking aspen: a pale trunk and a loose crown of leaves.
  aspen: () => model([trunk(0.62, 0.03, '#d6d2c2'), blob(0.2, '#5f8a3a', [0, 0.66, 0], [1, 1.15, 1], 2), blob(0.15, '#6c9a40', [0.1, 0.84, 0.04], [1, 1, 1], 3),
    blob(0.14, '#568036', [-0.1, 0.78, -0.06], [1, 1, 1], 4), blob(0.11, '#76a446', [0.0, 0.97, -0.03], [1, 1, 1], 5)]),
  // A juniper: squat, dark and wider than it is tall.
  juniper: () => model([trunk(0.16, 0.05, '#6a5140'), blob(0.24, '#3c5a3a', [0, 0.26, 0], [1.15, 0.8, 1.1], 6), blob(0.17, '#466642', [0.14, 0.36, 0.06], [1, 0.9, 1], 7),
    blob(0.16, '#35523a', [-0.13, 0.33, -0.08], [1, 0.9, 1], 8)]),
  // A dead tree, silvered by the weather.
  snag: () => model([trunk(0.8, 0.045, '#8d867c'),
    part(new THREE.CylinderGeometry(0.008, 0.02, 0.3, 4).rotateZ(-1), '#857e74', { at: [0.13, 0.52, 0] }),
    part(new THREE.CylinderGeometry(0.006, 0.016, 0.24, 4).rotateZ(1.1), '#857e74', { at: [-0.1, 0.66, 0.02] }),
    part(new THREE.CylinderGeometry(0.005, 0.014, 0.2, 4).rotateX(0.9), '#8d867c', { at: [0, 0.4, 0.09] })]),
  boulder: () => model([part(roughen(new THREE.IcosahedronGeometry(1, 1), 0.45, 3), '#756c62', { scale: [1, 0.7, 1] })], false),
  // A slab of sandstone broken off a cliff.
  slab: () => model([part(roughen(new THREE.DodecahedronGeometry(1, 0), 0.35, 9), '#9a7c5c', { scale: [1.2, 0.38, 0.85] }),
    part(roughen(new THREE.DodecahedronGeometry(0.55, 0), 0.35, 11), '#8a6e52', { at: [0.5, 0.2, 0.3], scale: [1, 0.45, 0.9] })], false),
  sage: () => model([0, 1, 2, 3].map((i) => {
    const a = (i / 4) * Math.PI * 2;
    return blob(0.12 + i * 0.015, i % 2 ? '#7f9070' : '#70835f', [Math.cos(a) * 0.08, 0.08 + (i % 2) * 0.04, Math.sin(a) * 0.08], [1, 0.85, 1], 20 + i);
  })),
  // Rabbitbrush: gray-green below, yellow with flowers on top.
  rabbitbrush: () => model([blob(0.13, '#7c8a55', [0, 0.09, 0], [1.1, 0.8, 1.1], 30), blob(0.1, '#b3a548', [0.04, 0.17, 0.02], [1.1, 0.6, 1.1], 31),
    blob(0.08, '#bfae4e', [-0.07, 0.15, -0.04], [1, 0.6, 1], 32)]),
};

/** How far the top of each kind leans in the wind (0: not at all). */
const SWAY = { fir: 0.03, pine: 0.03, aspen: 0.05, juniper: 0.015, snag: 0.008, sage: 0.04, rabbitbrush: 0.04 };

function plantMaterial(uniforms, sway) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, flatShading: true });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, { uTime: uniforms.uTime, uMapSize: uniforms.uMapSize, uVis: uniforms.uVis, uVisOn: uniforms.uVisOn });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec2 uMapSize; uniform sampler2D uVis; uniform float uVisOn;' + UNDER_FOG)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        // The stones and brush on the field dim under the fog of war with the ground they stand on.
        vColor.rgb = underFog(vColor.rgb, (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz);
        if (${sway ? 'true' : 'false'}) {
          // The wind blows one way across the valley, in gusts that pass from plant to plant. The lean is
          // worked out in the plant's own turned and scaled space so that it comes out the same in the world's.
          vec4 root = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float gust = sin(uTime * 1.1 + root.x * 0.33 + root.z * 0.21) + 0.45 * sin(uTime * 2.4 + root.x * 0.9 - root.z * 0.6);
          vec3 wind = vec3(0.8, 0.0, 0.45) * mat3(instanceMatrix) / dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz);
          transformed += wind * gust * position.y * position.y * ${sway.toFixed(3)} * length(instanceMatrix[0].xyz);
        }`);
  };
  mat.customProgramCacheKey = () => `netrts-plant-${sway}`;
  return mat;
}

/** One instanced mesh of a kind: items are { x, y, z, s (size), tint (a THREE.Color, or none), tall (height over width), lean }. */
function stand(kind, items, uniforms, R) {
  const mesh = new THREE.InstancedMesh(MODELS[kind](), plantMaterial(uniforms, SWAY[kind] || 0), Math.max(1, items.length));
  mesh.count = items.length;
  mesh.name = kind;
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3(), white = new THREE.Color(1, 1, 1);
  items.forEach((it, i) => {
    const lean = it.lean ?? 0.12;
    e.set((R() - 0.5) * lean, R() * Math.PI * 2, (R() - 0.5) * lean);
    m.compose(v.set(it.x, it.y - (it.sink ?? 0.03) * it.s, it.z), q.setFromEuler(e), s.set(it.s, it.s * (it.tall ?? 1), it.s));
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, it.tint || white);
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/** A plant's own shade of its kind's colors: a little lighter or darker, warmer or cooler. */
const shadeOf = (R, spread = 0.2, warm = 0.08) => {
  const l = 1 - spread / 2 + R() * spread, w = (R() - 0.5) * warm;
  return new THREE.Color(l * (1 + w), l, l * (1 - w));
};
const GOLD = [1.5, 1.2, 0.42];   // what an aspen's green is multiplied by once it has turned

/** Everything that grows and lies on a terrain, as a group of instanced meshes. */
export function buildScenery(terrain, margin) {
  const { W, H, seed, lake } = terrain;
  const R = rng(seed * 7919 + 1);
  const starts = terrain.map.startPositions || [];
  const nearStart = (x, z, r) => starts.some((p) => Math.hypot(p.x + 0.5 - x, p.y + 0.5 - z) < r);
  const kinds = Object.fromEntries(Object.keys(MODELS).map((k) => [k, []]));
  const put = (kind, x, y, z, s, more) => kinds[kind].push({ x, y, z, s, ...more });
  const heightAt = (x, z) => terrain.heightAt(x, z);
  const slopeAt = (x, z) => {
    const e = 0.25;
    return Math.hypot(heightAt(x + e, z) - heightAt(x - e, z), heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  };
  const stone = (x, h, z, s) => (R() < 0.3
    ? put('slab', x, h, z, s * 0.9, { tint: shadeOf(R, 0.3), sink: -0.1, lean: 0.5 })
    : put('boulder', x, h, z, s, { tint: shadeOf(R, 0.3, 0.12), sink: -0.15, lean: 1 }));
  const lo = -margin + 4;
  for (let z = lo; z < H + margin - 4; z += 0.5) {
    for (let x = lo; x < W + margin - 4; x += 0.5) {
      const far = terrain.outside(x, z) > 2;
      // Mountainsides are sampled more coarsely, with the density scaled up to match.
      if (far && ((Math.floor(x * 2) | Math.floor(z * 2)) & 1)) continue;
      const jx = x + (R() - 0.5) * 0.5, jz = z + (R() - 0.5) * 0.5;
      const d = terrain.outside(jx, jz);
      if (d > 0 && terrain.nearSite(jx, jz)) continue;
      const h = heightAt(jx, jz);
      const c = terrain.lastCliff;
      const forest = fbm(jx * 0.09, jz * 0.09, seed + 61);
      const r = R();
      if (d > 1.5) {
        // The lake: nothing in the water, stones along its shore.
        const wet = lake ? lake.level - h : -9;
        if (wet > -0.04) continue;
        if (wet > -0.35) { if (r < 0.1) stone(jx, h, jz, 0.15 + R() * 0.3); continue; }
        // Mountainside forest thins out with height. Aspens keep to groves on the lower slopes; a grove turns together.
        const slope = slopeAt(jx, jz);
        const dens = 4 * (d > 30 ? 0.02 : smoothstep(0.35, 0.65, forest) * 0.4 * (1 - smoothstep(10, 20, h)) * (slope < 1.3 ? 1 : 0.2));
        const grove = fbm(jx * 0.07 + 9, jz * 0.07, seed + 83);
        if (r < dens) {
          const s = 1.1 + R() * 1.4, kind = R();
          if (grove > 0.56 && h < 9 && kind < 0.75) {
            const turned = fbm(jx * 0.05, jz * 0.05 + 5, seed + 87) > 0.55 ? 0.3 + R() * 0.7 : 0;
            put('aspen', jx, h, jz, s * 0.95, { tint: shadeOf(R, 0.2).lerp(new THREE.Color(...GOLD), turned), tall: 0.9 + R() * 0.35, lean: 0.08 });
          } else if (kind > 0.985) put('snag', jx, h, jz, s, { tint: shadeOf(R, 0.2), lean: 0.3 });
          else put(h > 6 || kind < 0.6 ? 'fir' : 'pine', jx, h, jz, s, { tint: shadeOf(R, 0.34, 0.1), tall: 0.85 + R() * 0.4 });
        } else if (r < dens + 0.015 && slope < 1.8) stone(jx, h, jz, 0.4 + R() * 0.9);
        else if (r < dens + 0.03 && slope < 1 && h < 8 && grove < 0.45) put('juniper', jx, h, jz, 0.9 + R() * 0.9, { tint: shadeOf(R, 0.3) });
      } else if (c > 0.92 && slopeAt(jx, jz) < 0.5) {
        if (r < 0.1 + smoothstep(0.4, 0.7, forest) * 0.25) {
          if (R() < 0.3) put('juniper', jx, h, jz, 0.7 + R() * 0.5, { tint: shadeOf(R, 0.3) });
          else put(R() < 0.5 ? 'fir' : 'pine', jx, h, jz, 0.7 + R() * 0.6, { tint: shadeOf(R, 0.34, 0.1), tall: 0.85 + R() * 0.4 });
        } else if (r < 0.2) put(R() < 0.3 ? 'rabbitbrush' : 'sage', jx, h, jz, 0.6 + R() * 0.6, { tint: shadeOf(R), tall: 0.8, lean: 0 });
      } else if (c > 0.15 && c < 0.6 && d === 0) {
        if (r < 0.06) stone(jx, h, jz, 0.12 + R() * 0.22);
      } else if (c < 0.05 && d === 0 && !nearStart(jx, jz, 5)) {
        if (r < 0.018) put(R() < 0.2 ? 'rabbitbrush' : 'sage', jx, h, jz, 0.35 + R() * 0.45, { tint: shadeOf(R), tall: 0.8, lean: 0 });
        else if (r < 0.022) stone(jx, h, jz, 0.06 + R() * 0.08);
      }
    }
  }
  const group = new THREE.Group();
  group.name = 'scenery';
  for (const [kind, items] of Object.entries(kinds)) if (items.length) group.add(stand(kind, items, terrain.uniforms, R));
  return group;
}
