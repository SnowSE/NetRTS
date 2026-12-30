// 3D match view: the scars a match leaves on the field, kept until it ends. A crater where a shell or a
// blast landed, a burnt footprint strewn with rubble where a building fell, a dark trampled patch where
// several units died close together. By late game the map shows where the war was fought. They are
// flat decals in one instanced draw with a fixed budget: a ring of BUDGET slots, and the oldest fade out
// as new ones come. Nothing here runs per frame: a scar is written once, when it is made, and its fading
// is the shader comparing its number with the newest one. groundmarks.js owns them (GroundMarks.scars).
import * as THREE from 'three';
import { UNDER_FOG } from './surface.js';

const BUDGET = 384;        // scars kept; the next one takes the oldest's slot
const FADING = 0.25;       // the oldest quarter of them are on their way out
const LIFT = 0.035;        // above the ground, so the two don't fight over a pixel
const CELL = 2;            // tiles to a side of the squares deaths are counted in
const DEATHS_PER_PATCH = 3;

export const CRATER = 0, FOOTPRINT = 1, FALLEN = 2;

const VERT = `
  attribute vec4 aPlace;   // x, y, z, radius
  attribute vec4 aLook;    // kind, turn, number, strength
  varying vec2 vUv; varying vec2 vAt; varying vec4 vLook;
  #include <fog_pars_vertex>
  void main() {
    float c = cos(aLook.y), s = sin(aLook.y);
    vec2 q = vec2(position.x * c - position.z * s, position.x * s + position.z * c) * aPlace.w;
    vec4 world = modelMatrix * vec4(aPlace.x + q.x, aPlace.y, aPlace.z + q.y, 1.0);
    vUv = position.xz; vAt = world.xz; vLook = aLook;
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;

const FRAG = `
  uniform float uHead; uniform vec2 uMapSize; uniform sampler2D uVis; uniform float uVisOn;
  varying vec2 vUv; varying vec2 vAt; varying vec4 vLook;
  #include <fog_pars_fragment>
  ${UNDER_FOG}
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  void main() {
    float d = length(vUv);
    float n = vnoise(vAt * 3.1 + vLook.z) * 0.65 + vnoise(vAt * 9.0) * 0.35;
    vec3 burnt = vec3(0.012, 0.010, 0.008), earth = vec3(0.075, 0.052, 0.032);
    vec3 col; float a;
    if (vLook.x < 0.5) {
      // A crater: burnt in the middle, a ring of thrown earth, streaks running out from it.
      float ang = atan(vUv.y, vUv.x);
      float streak = vnoise(vec2(ang * 5.0 + vLook.z, 0.5));
      float edge = d + (n - 0.5) * 0.35 + streak * 0.22 * d;
      a = (1.0 - smoothstep(0.5, 0.95, edge)) * 0.82;
      float rim = smoothstep(0.3, 0.5, d) * (1.0 - smoothstep(0.5, 0.75, d));
      col = mix(burnt, earth, rim * 0.8 + n * 0.15);
    } else if (vLook.x < 1.5) {
      // Where a building stood: its square, burnt, with broken stone lying on it.
      float sq = mix(max(abs(vUv.x), abs(vUv.y)), d, 0.35);
      float edge = sq + (n - 0.5) * 0.3;
      a = (1.0 - smoothstep(0.62, 0.95, edge)) * 0.86;
      vec2 g = vUv * 9.0 + vLook.z;
      float stone = step(0.8, hash(floor(g))) * step(length(fract(g) - 0.5), 0.2 + 0.25 * hash(floor(g) + 7.0)) * step(sq, 0.72);
      col = mix(mix(burnt, earth, n * 0.35), vec3(0.15, 0.14, 0.125) * (0.6 + 0.6 * hash(floor(g) + 3.0)), stone);
      a = max(a, stone * 0.9);
    } else {
      // Where units fell: trampled, stained ground, in blotches.
      float edge = d + (n - 0.5) * 0.7;
      a = (1.0 - smoothstep(0.35, 0.95, edge)) * (0.3 + n * 0.3);
      col = mix(vec3(0.085, 0.014, 0.01), earth * 0.6, n * 0.6);
    }
    // The oldest go first: a scar's number against the newest one's.
    float age = uHead - vLook.z;
    a *= vLook.w * (1.0 - smoothstep(${(BUDGET * (1 - FADING)).toFixed(1)}, ${BUDGET.toFixed(1)}, age));
    if (a < 0.004) discard;
    gl_FragColor = vec4(underFog(col, vAt), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }`;

export class Scars {
  /** uniforms: the terrain's (map size, fog of war); heightAt: the ground's height at (x, z). */
  constructor(W, H, uniforms, heightAt) {
    this.heightAt = heightAt;
    this.head = 0;                          // scars made so far; the next one's number
    this.cw = Math.ceil(W / CELL); this.ch = Math.ceil(H / CELL);
    this.deaths = new Uint8Array(this.cw * this.ch);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), 3));
    geo.setIndex([0, 2, 1, 0, 3, 2]);
    this.place = new THREE.InstancedBufferAttribute(new Float32Array(BUDGET * 4), 4);
    this.look = new THREE.InstancedBufferAttribute(new Float32Array(BUDGET * 4), 4);
    this.place.setUsage(THREE.DynamicDrawUsage);
    this.look.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPlace', this.place);
    geo.setAttribute('aLook', this.look);
    geo.instanceCount = 0;
    this.uHead = { value: 0 };
    const material = new THREE.ShaderMaterial({
      fog: true,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uHead: this.uHead, uMapSize: uniforms.uMapSize, uVis: uniforms.uVis, uVisOn: uniforms.uVisOn },
      vertexShader: VERT, fragmentShader: FRAG,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;       // they lie all over the field
    this.mesh.renderOrder = -1;            // under the rings and bars drawn on the ground
  }

  /** A scar of a kind at (x, z), r tiles from middle to edge, turned by `turn`; strength 0..1 is how dark. */
  add(kind, x, z, r, turn = 0, strength = 1) {
    const i = (this.head % BUDGET) * 4, p = this.place.array, l = this.look.array;
    p[i] = x; p[i + 1] = this.heightAt(x, z) + LIFT; p[i + 2] = z; p[i + 3] = r;
    l[i] = kind; l[i + 1] = turn; l[i + 2] = this.head; l[i + 3] = strength;
    this.head++;
    this.uHead.value = this.head;
    this.mesh.geometry.instanceCount = Math.min(this.head, BUDGET);
    this.place.needsUpdate = true;
    this.look.needsUpdate = true;
  }

  /** A unit died at (x, z). One death leaves nothing; every few in the same patch of ground stain it, more each time. */
  fallen(x, z) {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
    if (cx < 0 || cz < 0 || cx >= this.cw || cz >= this.ch) return;
    const i = cz * this.cw + cx, n = this.deaths[i] = Math.min(250, this.deaths[i] + 1);
    if (n % DEATHS_PER_PATCH) return;
    this.add(FALLEN, x, z, 0.8 + Math.min(n, 18) * 0.05, n * 2.4, Math.min(1, 0.55 + n * 0.03));
  }

  /** Scrubbing a replay: the field is whole again. */
  clear() {
    this.head = 0;
    this.uHead.value = 0;
    this.deaths.fill(0);
    this.mesh.geometry.instanceCount = 0;
  }
}
