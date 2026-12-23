// 3D match view: water. A long lake lies in the valley east of the battlefield, under the mountainside
// (in the Snow College theme, under the Snow "S"); the reservoir among the landmarks is the same water.
// It's scenery: off the map, never in a unit's way.
//
// The lake has a shape (Lake: where the shore is, how the ground is cut down to hold it) and a surface
// (waterMaterial: ripples that move, the sky in it by the angle it's seen at, shallows that show the bed
// and a soft line of foam at the shore). The surface takes its light from the scene, so it turns with
// the time of day like everything else.
import * as THREE from 'three';
import { fbm, smoothstep, clamp } from './noise.js';

const OUT = 5.4;         // tiles from the map's edge to the lake's middle
const HALF_WIDTH = 2.3;

/** The lake beside a map: lake.carve shapes the ground for it, lake.depth says how deep a spot is. */
export class Lake {
  /** rawHeight(x, z) is the ground before the lake is cut. */
  constructor(W, H, seed, rawHeight) {
    this.seed = seed;
    this.x = W + OUT;
    this.z = H / 2;
    this.halfLength = clamp(H * 0.36, 7, 26);
    // The water stands a little under the lowest of the bank between it and the field, so it lies in a hollow.
    let low = Infinity;
    for (let z = this.z - this.halfLength; z <= this.z + this.halfLength; z += 1) low = Math.min(low, rawHeight(W + 2, z));
    this.level = low - 0.12;
  }

  /** Tiles from the shore at (x, z): positive out in the water, negative up the bank. */
  shore(x, z) {
    const mid = this.x + Math.sin(z * 0.16 + this.seed) * 0.7;
    const u = (x - mid) / HALF_WIDTH, v = (z - this.z) / this.halfLength;
    // The shore wanders along the lake's sides and runs clean around its ends, where a wandering line would
    // close off pools of its own.
    const wander = (fbm(x * 0.3, z * 0.3, this.seed + 91) - 0.5) * 1.3 * (1 - smoothstep(0.6, 0.95, Math.abs(v)));
    return (1 - Math.sqrt(u * u + v * v * v * v)) * HALF_WIDTH + wander;
  }

  /** The ground at (x, z), d tiles outside the map, with the lake's bed and banks cut into height h. */
  carve(x, z, h, d) {
    if (Math.abs(x - this.x) > 9 || Math.abs(z - this.z) > this.halfLength + 6) return h;
    const s = this.shore(x, z);
    // The bed shelves down from the shore; the bank climbs gently away from it, then gives way to the hills.
    const bed = this.level - (s > 0 ? Math.min(s, 1.6) * 0.42 : s * 0.3);
    return h + (bed - h) * smoothstep(-4.5, -1.2, s) * smoothstep(1, 2.6, d);
  }

  /** How deep the water is at (x, z): negative on dry land. */
  depth(x, z, heightAt) { return this.level - heightAt(x, z); }

  /** The lake's surface: a sheet over the water and a little past the shore, with each corner's depth. */
  mesh(uniforms, heightAt) {
    const STEP = 0.4, x0 = this.x - 4.4, z0 = this.z - this.halfLength - 3;
    const nx = Math.round(10.4 / STEP) + 1, nz = Math.round((2 * this.halfLength + 6) / STEP) + 1;
    const pos = new Float32Array(nx * nz * 3), depth = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i, x = x0 + i * STEP, z = z0 + j * STEP;
        pos[k * 3] = x; pos[k * 3 + 1] = this.level; pos[k * 3 + 2] = z;
        // Only the lake's own hollow holds water: the battlefield beside it lies lower still, and stays dry.
        depth[k] = this.shore(x, z) < -1.5 ? -1 : this.depth(x, z, heightAt);
      }
    }
    // Only the squares that touch water.
    const idx = [];
    for (let j = 0; j < nz - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
        if (Math.max(depth[a], depth[b], depth[c], depth[d]) > -0.05) idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('depth', new THREE.BufferAttribute(depth, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, waterMaterial(uniforms));
    mesh.name = 'lake';
    mesh.receiveShadow = true;
    return mesh;
  }
}

/**
 * The surface of still water. The geometry gives each corner's `depth` (world units; the shore is where it
 * crosses 0); `uniforms.uTime` moves the ripples, and `uniforms.uWater` is how much of the sky and the sun
 * it gives back (a mood's `water`: 1 by day).
 */
export function waterMaterial(uniforms) {
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.3, metalness: 0, transparent: true });
  const own = { uTime: uniforms.uTime, uWater: uniforms.uWater, uDeep: { value: new THREE.Color('#1f4f61') }, uShallow: { value: new THREE.Color('#5f9c93') } };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, own);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float depth; varying float vDepth; varying vec2 vAt;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vDepth = depth;
        vAt = (modelMatrix * vec4(position, 1.0)).xz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vDepth; varying vec2 vAt;
        uniform float uTime; uniform float uWater; uniform vec3 uDeep; uniform vec3 uShallow;
        float whash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float wnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(whash(i), whash(i + vec2(1.0, 0.0)), f.x), mix(whash(i + vec2(0.0, 1.0)), whash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        // Two sheets of ripples crossing each other, one finer and quicker.
        float ripple(vec2 p) {
          return wnoise(p * 1.7 + vec2(uTime * 0.3, uTime * 0.17)) * 0.6 + wnoise(p * 4.3 - vec2(uTime * 0.25, -uTime * 0.38)) * 0.4;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float rip = ripple(vAt);
        vec2 lean = vec2(ripple(vAt + vec2(0.12, 0.0)), ripple(vAt + vec2(0.0, 0.12))) - rip;
        // Clear in the shallows, where the bed shows; a line of foam where the ripples reach the shore.
        float deep = smoothstep(0.0, 0.55, vDepth);
        diffuseColor.rgb = mix(uShallow, uDeep, deep);
        float foam = smoothstep(0.0, 0.015, vDepth) * (1.0 - smoothstep(0.03, 0.1, vDepth + (rip - 0.5) * 0.07));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.95, 0.94), foam * 0.55);
        diffuseColor.a = smoothstep(-0.01, 0.07, vDepth) * mix(0.62, 0.93, deep);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = normalize(normal + mat3(viewMatrix) * vec3(-lean.x, 0.0, -lean.y) * 0.8);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        // The sky in the water: more of it the flatter the water is seen, in whatever light the sky has now.
        #if NUM_HEMI_LIGHTS > 0
          float glance = pow(1.0 - max(dot(normal, normalize(vViewPosition)), 0.0), 4.0);
          totalEmissiveRadiance += hemisphereLights[0].skyColor * (0.05 + glance * 0.75) * uWater;
          diffuseColor.rgb *= 1.0 - glance * 0.6;
        #endif`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        // After dark the fill light is turned up so the field can be played on; the water would shine
        // back three times the sky it has, and glitter under the moon like noon. uWater holds it down.
        reflectedLight.directSpecular *= uWater;
        reflectedLight.indirectSpecular *= uWater;`);
  };
  mat.customProgramCacheKey = () => 'netrts-water';
  return mat;
}
