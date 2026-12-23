// 3D match view: small lights that come and go. An explosion, a cannon's flash, a hall on fire and (after
// dark) a lit window each light the ground and whatever stands beside them. There are far more of those
// in a battle than a picture can afford lights for, so a fixed pool of point lights is handed each frame
// to the sources that show most from where the camera is. The pool never changes size while a rung
// stands (a different number of lights is a different shader for everything they fall on); the sizes the
// rungs use are compiled when the map loads (warm). None of them cast shadows.
import * as THREE from 'three';
import { RUNGS } from './pace.js';

const MOST = Math.max(...RUNGS.map((r) => r.lights ?? 0));
const EASE = 7;                // a lasting light comes up, and a light that lost its place goes down, in about 1/EASE seconds

const FLASH = '#ffb070', FIRE = '#ff8a3c';
const SPILLS = 256;            // patches of spilled light at once
const SPILL_REACH = 0.4, SPILL_POWER = 0.028;   // a patch's size by its light's reach, and its brightness by its power

const frustum = new THREE.Frustum(), m4 = new THREE.Matrix4(), ball = new THREE.Sphere(), tint = new THREE.Color();

// These lights are small and what they fall on is rough, so they light with the matte part of the shading
// alone. three.js would work out each one's shine on every pixel as well, the costlier half, lit or dark.
const SHINE = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
const MATTE = 'reflectedLight.directDiffuse += saturate( dot( geometryNormal, directLight.direction ) ) * directLight.color * BRDF_Lambert( material.diffuseColor );';
const chunk = THREE.ShaderChunk.lights_fragment_begin;
const shineAt = chunk.indexOf(SHINE, chunk.indexOf('getPointLightInfo('));   // the point lights' loop; the sun's comes later
if (chunk.includes('getPointLightInfo(') && shineAt > 0) THREE.ShaderChunk.lights_fragment_begin = chunk.slice(0, shineAt) + MATTE + chunk.slice(shineAt + SHINE.length);

export class Lights {
  constructor(scene) {
    // Each of the pool: its light, the source it is lit for, and how far up it has come (0 to 1).
    this.pool = Array.from({ length: MOST }, () => {
      const light = new THREE.PointLight('#ffffff', 0, 9, 1.6);
      light.visible = false;
      scene.add(light);
      return { light, src: null, shown: 0 };
    });
    this.size = 0;
    this.sources = [];         // every light asked for: { pos, color, power, reach, ... }
    this.held = new Map();     // key -> the lasting ones among them
    this.frame = 0;
    this.time = 0;
    // A lasting light the pool has no room for still spills on the ground: a soft warm patch, not a light.
    this.spill = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      vertexShader: `
        varying vec2 vP; varying vec3 vCol;
        void main() { vP = position.xz; vCol = instanceColor; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        varying vec2 vP; varying vec3 vCol;
        void main() { float f = max(0.0, 1.0 - dot(vP, vP)); gl_FragColor = vec4(vCol * f * f, 1.0); }`,
      blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4,
    }), SPILLS);
    this.spill.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(SPILLS * 3), 3);
    this.spill.frustumCulled = false;
    this.spill.count = 0;
    this.spill.renderOrder = 1;
    scene.add(this.spill);
  }

  /** How many of the pool are in the scene (a rung's `lights`). */
  setSize(n) {
    this.size = Math.min(n, MOST);
    this.pool.forEach((s, i) => {
      s.light.visible = i < this.size;
      if (i >= this.size) { s.src = null; s.shown = 0; s.light.intensity = 0; }
    });
  }

  /** A flash at pos: `power` (a point light's intensity) at once, gone in `seconds`. reach: tiles it lights. */
  add(pos, color, power, seconds, reach = 9) {
    if (!this.size) return;
    this.sources.push({ pos: new THREE.Vector3().copy(pos), color: new THREE.Color(color), power, reach, age: 0, life: seconds, score: 0 });
  }

  /** The flash of a blast or a gun: add, in the color of fire. */
  flash(pos, power, seconds, reach) { this.add(pos, FLASH, power, seconds, reach); }

  /** A building burning at pos, `severity` 0 to 1: a held light that flickers. key: the building's id. */
  fire(key, pos, severity) { this.hold(`fire${key}`, pos, FIRE, 3 + 7 * severity, 5.5, 0.45); }

  /**
   * A light that lasts (a fire, a window): call it every frame it burns, with the same key. It flickers
   * by `flicker` of its power, and goes out when a frame passes without the call. ground: the height of
   * the ground under it, for one that spills there when the pool has no light for it (a window).
   */
  hold(key, pos, color, power, reach = 6, flicker = 0, ground = null) {
    let s = this.held.get(key);
    if (!s) {
      s = { key, pos: new THREE.Vector3(), color: new THREE.Color(), reach, score: 0, lasting: true, phase: this.held.size * 2.4 };
      this.held.set(key, s);
      this.sources.push(s);
    }
    s.pos.copy(pos);
    s.color.set(color);
    s.steady = power;
    s.flicker = flicker;
    s.reach = reach;
    s.ground = ground;
    s.seen = this.frame;
  }

  /** How bright a source is now. */
  powerOf(s) {
    if (!s.lasting) return s.power * (1 - s.age / s.life) ** 3;
    const t = this.time * 9 + s.phase;
    return s.steady * (1 - s.flicker * (0.5 + 0.3 * Math.sin(t) + 0.2 * Math.sin(t * 2.7 + 1.3)));
  }

  /** Once a frame. dt: seconds on the wall clock; gameDt: seconds of the match (none while it is paused, when a flash holds as the sparks do). */
  update(dt, gameDt, camera) {
    this.time += gameDt;
    const live = [];
    for (const s of this.sources) {
      if (s.lasting ? s.seen === this.frame : (s.age += gameDt) < s.life) live.push(s);
      else { s.dead = true; if (s.lasting) this.held.delete(s.key); }
    }
    this.sources = live;
    this.frame++;

    // What each is worth: how bright, and how big its pool of light is on screen. Out of shot: nothing.
    frustum.setFromProjectionMatrix(m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const s of live) {
      s.now = this.powerOf(s);
      const far = Math.max(4, camera.position.distanceTo(s.pos));
      s.score = frustum.intersectsSphere(ball.set(s.pos, s.reach)) ? s.now * (s.reach / far) ** 2 : 0;
      s.won = false;
    }
    const best = live.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, this.size);
    for (const s of best) s.won = true;

    // The ones already lit keep their light; a light whose source lost its place dims before it moves, so
    // nothing jumps across the field. A flash can't wait: it takes the dimmest of those on their way out.
    const pool = this.pool.slice(0, this.size);
    const k = Math.min(1, dt * EASE);
    for (const p of pool) {
      if (p.src && (p.src.dead || !p.src.won)) {
        p.shown = p.src.dead ? 0 : Math.max(0, p.shown - k);
        if (p.shown <= 0.02) p.src = null;
      } else if (p.src) p.shown = Math.min(1, p.shown + k);
    }
    const lit = new Set(pool.map((p) => p.src));
    for (const s of best) {
      if (lit.has(s)) continue;
      let p = pool.find((q) => !q.src);
      if (!p && !s.lasting) p = pool.filter((q) => !q.src.won).sort((a, b) => a.shown - b.shown)[0];
      if (!p) continue;
      p.src = s;
      p.shown = s.lasting ? k : 1;
    }
    for (const p of pool) {
      if (!p.src) { p.light.intensity = 0; continue; }
      p.light.position.copy(p.src.pos);
      p.light.color.copy(p.src.color);
      p.light.distance = p.src.reach;
      p.light.intensity = p.src.now * p.shown;
    }

    // The rest spill: as much as the pool isn't showing of each, so one gives way to the other smoothly.
    const shown = new Map(pool.map((p) => [p.src, p.shown]));
    let n = 0;
    for (const s of live) {
      const part = s.ground == null || s.score <= 0 ? 0 : 1 - (shown.get(s) ?? 0);
      if (part < 0.02 || n >= SPILLS) continue;
      const r = s.reach * SPILL_REACH;
      this.spill.setMatrixAt(n, m4.makeScale(r, 1, r).setPosition(s.pos.x, s.ground + 0.03, s.pos.z));
      this.spill.setColorAt(n++, tint.copy(s.color).multiplyScalar(Math.min(1, s.now * SPILL_POWER) * part));
    }
    this.spill.count = n;
    this.spill.visible = n > 0;
    this.spill.instanceMatrix.needsUpdate = this.spill.instanceColor.needsUpdate = n > 0;
  }

  /**
   * Start building the scene's shaders for the other pool sizes the rungs use, so a move between rungs
   * later has them ready. Nothing waits for it: where the browser compiles in the background it costs no
   * frame; where it can't, the work is put off until the rung that needs it (a pause of a second or two,
   * once). Leaves the pool at the size it had.
   */
  warm(renderer, scene, camera) {
    const size = this.size;
    for (const n of new Set(RUNGS.map((r) => r.lights ?? 0))) {
      if (n === size) continue;
      this.setSize(n);
      renderer.compileAsync(scene, camera).catch(() => {});
    }
    this.setSize(size);
  }

  /** Scrubbing the replay: nothing is lit. */
  clear() {
    this.sources = [];
    this.held.clear();
    for (const p of this.pool) { p.src = null; p.shown = 0; p.light.intensity = 0; }
    this.spill.count = 0;
  }
}
