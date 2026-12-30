// 3D match view: projectiles, fires and explosions. Purely cosmetic: the frames say who is attacking
// whom and who lost hit points, and this file turns that into arrows, sparks, dust, smoke, fire and
// shockwaves. The sprites it's all made of are particles.js; the chunks thrown about are debris.js.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ParticlePool, FLAME, GLINT } from './particles.js';
import { Debris, RUBBLE } from './debris.js';

/** A smoke gray somewhere between two darknesses, a little warm: a column in one flat gray reads as a blob. */
const soot = (dark, light) => { const g = rand(dark, light); return [g, g * 0.95, g * 0.9]; };

/** A pool of instanced meshes driven by plain objects. */
class MeshPool {
  constructor(geo, mat, max) {
    this.mesh = new THREE.InstancedMesh(geo, mat, max);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.max = max;
    this.items = [];
  }
  clear() { this.items.length = 0; this.mesh.count = 0; }
}

const rand = (a, b) => a + Math.random() * (b - a);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const RING_MAX = 256;
/** Earth and stones thrown up from a crater. */
const CLODS = [[0.38, 0.3, 0.22], [0.3, 0.24, 0.17], [0.5, 0.47, 0.42]];

export class Effects {
  constructor(scene, terrain) {
    this.scene = scene;
    this.terrain = terrain;
    this.glow = new ParticlePool(true);
    this.soft = new ParticlePool(false);
    scene.add(this.glow.points, this.soft.points);
    this.shake = 0;
    this.emitters = [];          // smoke columns and the like that outlive a single burst

    // Arrows: a thin shaft with a steel head and white fletching.
    const shaft = new THREE.BoxGeometry(0.012, 0.012, 0.3);
    const tip = new THREE.ConeGeometry(0.018, 0.05, 4).rotateX(Math.PI / 2).translate(0, 0, 0.17);
    const fl = new THREE.BoxGeometry(0.004, 0.03, 0.06).translate(0, 0, -0.13);
    const arrowGeo = mergeGeometries([shaft, tip, fl].map((g) => { g.deleteAttribute('uv'); return g; }));
    this.arrows = new MeshPool(arrowGeo, new THREE.MeshStandardMaterial({ color: '#d8c39a', roughness: 0.6, emissive: '#3a2a10' }), 512);
    scene.add(this.arrows.mesh);

    // Chunks of masonry and timber: a puff of dust where each first lands, and smoke behind the ones that fly burning.
    this.debris = new Debris(scene, terrain);
    this.debris.onLand = (d) => {
      if (d.size < 0.9 && Math.random() < 0.5) return;
      this.soft.emit(d.x, d.y + 0.02, d.z, rand(-0.2, 0.2), rand(0.1, 0.3), rand(-0.2, 0.2),
        { life: rand(0.4, 0.8), size: 0.11 * d.size, grow: 1.6, color: [0.6, 0.54, 0.45], alpha: 0.35, drag: 2.5 });
    };
    this.debris.onTrail = (d) => {
      if (Math.random() < 0.5) return;
      this.soft.emit(d.x, d.y, d.z, rand(-0.1, 0.1), rand(0, 0.2), rand(-0.1, 0.1),
        { life: rand(0.5, 0.9), size: 0.07 * d.size, grow: 2.4, color: soot(0.12, 0.22), alpha: 0.5, drag: 1, hot: 0.8 });
      this.glow.emit(d.x, d.y, d.z, 0, 0, 0, { life: 0.12, size: 0.09 * d.size, color: [2.6, 1.6, 0.6] });
    };

    // Shockwave rings and spawn rings: one instanced mesh that stays in the scene, so its shader is built
    // with everything else when the map loads. (A material per ring, freed as it faded, made the shader
    // rebuild mid-match whenever the last ring had gone: a stall of up to a second each time.) The rings
    // add light, so fading one is just dimming its color.
    // A ring is a soft swell of light: brightest a little behind its leading edge, gone at the edge itself
    // and trailing off behind. (With a hard outer edge it drew a hairline hoop round every blast, and the
    // blast's light inside it read as a pale dome.)
    const ringGeo = new THREE.RingGeometry(0.62, 1, 64, 6).rotateX(-Math.PI / 2);
    const ringFade = new Float32Array(ringGeo.attributes.position.count * 3);
    for (let i = 0; i < ringFade.length / 3; i++) {
      const u = clamp01((Math.hypot(ringGeo.attributes.position.getX(i), ringGeo.attributes.position.getZ(i)) - 0.62) / 0.38);
      const k = Math.pow(u, 2.4) * Math.pow(clamp01((1 - u) / 0.22), 1.5) * 1.9;
      ringFade.fill(Math.min(1, k), i * 3, i * 3 + 3);
    }
    ringGeo.setAttribute('color', new THREE.BufferAttribute(ringFade, 3));
    this.rings = new MeshPool(ringGeo,
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }), RING_MAX);
    this.rings.mesh.castShadow = false;
    this.rings.mesh.renderOrder = 3;
    this.rings.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(RING_MAX * 3), 3);
    scene.add(this.rings.mesh);

    this.lights = null;          // the view's pool of small lights (lights.js): blasts and gunfire light the ground through it
    this.tmp = new THREE.Object3D();
    this.onSound = null;         // (kind, position) => void: the 3D view plays a sound for some effects
  }

  // ---------------------------------------------------------------- bursts

  /** Sparks where a blade or arrow lands. */
  spark(p, n = 8, color = [2.2, 1.7, 0.9], s = 1) {
    for (let i = 0; i < n; i++) {
      this.glow.emit(p.x, p.y, p.z, rand(-1.4, 1.4) * s, rand(0.4, 2.0) * s, rand(-1.4, 1.4) * s,
        { life: rand(0.18, 0.4), size: rand(0.03, 0.06) * s, color: color, gravity: 6 * s, drag: 2 });
    }
    this.glow.emit(p.x, p.y, p.z, 0, 0, 0, { life: 0.12, size: 0.35 * s, color: [1, 0.85, 0.6], alpha: 0.8 });
    // A real blow (not a pick or a hammer at work) glints: a hard star for a frame or two.
    if (n >= 6) this.glow.emit(p.x, p.y, p.z, 0, 0, 0, { life: 0.1, size: 0.55 * s, color: [0.9, 0.8, 0.62], kind: GLINT });
  }

  /** A blow landing on a wall: a flash, sparks, and chips of brick and dust thrown back. */
  chip(p, s = 1) {
    this.onSound?.('chip', p);
    this.spark(p, 10, [2.2, 1.6, 0.8], s * 1.3);
    for (let i = 0; i < 5; i++) {
      this.soft.emit(p.x, p.y, p.z, rand(-1.2, 1.2) * s, rand(0.6, 1.8) * s, rand(-1.2, 1.2) * s,
        { life: rand(0.35, 0.6), size: rand(0.04, 0.07) * s, color: [0.45, 0.25, 0.18], alpha: 0.95, gravity: 7 * s, drag: 1 });
    }
    this.dust(p, 3, [0.6, 0.52, 0.44], 0.5 * s);
    // A piece of the wall comes away and drops at its foot, with grit sliding down after it.
    if (Math.random() < 0.4) this.debris.throw(p.x, p.y, p.z, rand(-0.7, 0.7), rand(0.4, 1.4), rand(-0.7, 0.7), { size: rand(0.45, 0.8) * s, color: RUBBLE[Math.floor(Math.random() * 3)], rest: 5 });
    this.soft.emit(p.x, p.y - 0.02, p.z, rand(-0.05, 0.05), -0.25, rand(-0.05, 0.05),
      { life: rand(0.5, 0.8), size: 0.09 * s, grow: 1.2, color: [0.62, 0.55, 0.47], alpha: 0.45, gravity: 1.2, drag: 1, floor: this.terrain.groundAt(p.x, p.z) });
  }

  /** A puff of dust at a unit's feet. */
  dust(p, n = 4, color = [0.62, 0.55, 0.44], spread = 0.4) {
    for (let i = 0; i < n; i++) {
      this.soft.emit(p.x + rand(-0.1, 0.1), p.y + 0.03, p.z + rand(-0.1, 0.1), rand(-spread, spread), rand(0.1, 0.35), rand(-spread, spread),
        { life: rand(0.5, 1.0), size: rand(0.12, 0.2), grow: 1.8, color: color, alpha: 0.4, drag: 2.5 });
    }
  }

  /** A unit falls: a burst in its team color and a cloud of dust. */
  death(p, teamRGB) {
    this.onSound?.('death', p);
    this.terrain.marks.fallen(p.x, p.z);
    for (let i = 0; i < 14; i++) {
      this.glow.emit(p.x, p.y + 0.2, p.z, rand(-1.2, 1.2), rand(0.5, 2.2), rand(-1.2, 1.2),
        { life: rand(0.3, 0.6), size: rand(0.04, 0.08), color: teamRGB, gravity: 5, drag: 1.5 });
    }
    this.dust(p, 8, [0.55, 0.5, 0.42], 0.7);
    this.ring(p, teamRGB, 0.9, 0.45, 0.6);
  }

  /** A newly trained unit appears in a column of light. */
  spawn(p, teamRGB) {
    this.onSound?.('spawn', p);
    this.ring(p, teamRGB, 0.6, 0.6, 0.9);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      this.glow.emit(p.x + Math.cos(a) * 0.22, p.y + 0.02, p.z + Math.sin(a) * 0.22, 0, rand(0.6, 1.2), 0,
        { life: rand(0.5, 0.8), size: 0.06, color: teamRGB, drag: 1 });
    }
  }

  /** A building is finished: a flash of the seam color from top to bottom. */
  completed(p, teamRGB, height) {
    this.onSound?.('complete', p);
    this.ring(p, teamRGB, 1.4, 0.8, 0.7);
    for (let i = 0; i < 24; i++) {
      this.glow.emit(p.x + rand(-0.45, 0.45), p.y + rand(0, height), p.z + rand(-0.45, 0.45), 0, rand(0.2, 0.6), 0,
        { life: rand(0.5, 1.0), size: rand(0.04, 0.08), color: [1, 0.9, 0.6], drag: 1 });
    }
  }

  /**
   * Something blows up (a building's last moment, a siege engine): a flash, a fireball that swells and
   * turns to the smoke rolling up out of it, sparks and drifting embers, a shock racing out along the
   * ground, wreckage thrown wide, then a smoke column over a scorch mark.
   */
  explosion(p, teamRGB, big = true) {
    this.onSound?.(big ? 'explosionBig' : 'explosion', p);
    const s = big ? 1 : 0.55;
    const y = p.y + 0.3;
    // The flash: white for a frame or two, with a star of light through it.
    this.glow.emit(p.x, y, p.z, 0, 0, 0, { life: 0.12, size: 2.2 * s, color: [2.4, 2.1, 1.6], alpha: 0.9 });
    this.glow.emit(p.x, y, p.z, 0, 0, 0, { life: 0.2, size: 5 * s, color: [1.8, 1.4, 0.9], kind: GLINT });
    // The fireball swells and rises as it cools...
    for (let i = 0; i < 28 * s; i++) {
      const a = Math.random() * Math.PI * 2, u = Math.random(), sp = rand(0.4, 2.6) * s * Math.sqrt(1 - u * u);
      this.glow.emit(p.x, y, p.z, Math.cos(a) * sp, rand(0.5, 3) * s, Math.sin(a) * sp,
        { life: rand(0.45, 0.95), size: rand(0.26, 0.5) * s, grow: 1.4, color: [2.5, 1.8, 1.0], cool: 1.7, drag: 2.8, gravity: -0.8 });
    }
    // ...into the smoke that was inside it all along, still lit from within.
    for (let i = 0; i < 22 * s; i++) {
      const a = Math.random() * Math.PI * 2, sp = rand(0.1, 1.5) * s;
      this.soft.emit(p.x + rand(-0.2, 0.2), p.y + rand(0.15, 0.6), p.z + rand(-0.2, 0.2), Math.cos(a) * sp, rand(0.5, 2.2) * s, Math.sin(a) * sp,
        { life: rand(1.8, 3.4), size: rand(0.26, 0.44) * s, grow: 2, color: soot(0.1, 0.26), alpha: 0.7, drag: 1.5, gravity: -0.3, hot: 0.55, floor: p.y });
    }
    // Sparks thrown wide, and embers that hang on the air.
    for (let i = 0; i < 24 * s; i++) {
      this.glow.emit(p.x, y, p.z, rand(-4, 4) * s, rand(1, 5) * s, rand(-4, 4) * s,
        { life: rand(0.5, 1.2), size: rand(0.03, 0.06), color: [1, 0.7, 0.3], gravity: 7, drag: 0.6 });
    }
    this.embers(p.x, y, p.z, 14 * s, 1.6 * s);
    // The shock along the ground: a wave of light, and a skirt of dust racing out under it.
    for (let i = 0; i < 14 * s; i++) {
      const a = ((i + Math.random()) / (14 * s)) * Math.PI * 2, sp = rand(3, 4.6) * s, c = Math.cos(a), sn = Math.sin(a);
      this.soft.emit(p.x + c * 0.3 * s, p.y + 0.06, p.z + sn * 0.3 * s, c * sp, rand(0.05, 0.3), sn * sp,
        { life: rand(0.4, 0.75), size: rand(0.16, 0.26) * s, grow: 2.4, color: [0.6, 0.54, 0.45], alpha: 0.5, drag: 3.5, floor: p.y });
    }
    // (Kept dim: a bright ring this wide blooms into a lit disc.)
    this.ring(p, [1, 0.7, 0.4], 3.2 * s, 0.6, 0.3);
    this.ring(p, [1, 0.95, 0.85], 1.6 * s, 0.3, 0.3);
    this.debris.burst(p, Math.round(22 * s), { speed: 2.6 * s, lift: 4.5 * s, size: s, colors: [...RUBBLE, teamRGB.map((c) => c * 0.6)], smoking: big ? 5 : 2 });
    this.emitters.push({ kind: 'smoke', x: p.x, y: p.y + 0.3, z: p.z, life: big ? 7 : 4, rate: big ? 22 : 12, acc: 0 });
    this.scorch(p, big ? 1.1 : 0.7);
    this.lights?.flash({ x: p.x, y: p.y + 1.2, z: p.z }, big ? 40 : 18, 0.75);
    this.shake = Math.max(this.shake, big ? 1 : 0.5);
  }

  /** Embers: specks of fire that rise, wander and wink out. */
  embers(x, y, z, n, spread = 0.3) {
    for (let i = 0; i < n; i++) {
      this.glow.emit(x + rand(-0.2, 0.2) * spread, y, z + rand(-0.2, 0.2) * spread, rand(-1, 1) * spread, rand(0.4, 1.6), rand(-1, 1) * spread,
        { life: rand(1.1, 2.4), size: rand(0.022, 0.042), color: [2.4, 1.2, 0.35], gravity: -0.4, drag: 1.1, swirl: 3, cool: 0.6 });
    }
  }

  /** A charge going off against a wall before the building comes down: a crack of light, sparks, a bite of masonry. */
  squib(p, teamRGB) {
    this.onSound?.('squib', p);
    this.glow.emit(p.x, p.y, p.z, 0, 0, 0, { life: 0.1, size: 0.9, color: [2.4, 2.0, 1.4], alpha: 0.9 });
    this.spark(p, 12, [2.2, 1.6, 0.8], 1.4);
    this.debris.burst(p, 5, { width: 0.2, height: 0.2, speed: 2.2, lift: 2.6, size: 0.8, colors: [...RUBBLE, teamRGB.map((c) => c * 0.6)], smoking: 1, rest: 12 });
    this.dust(p, 4, [0.6, 0.54, 0.46], 0.9);
    this.lights?.flash({ x: p.x, y: p.y + 0.3, z: p.z }, 9, 0.25);
    this.shake = Math.max(this.shake, 0.22);
  }

  /** Windows going: glass thrown out from a face of the building, catching the light. */
  glass(p, dx, dz) {
    for (let i = 0; i < 9; i++) {
      this.glow.emit(p.x, p.y, p.z, dx * rand(0.8, 2.4) + rand(-0.6, 0.6), rand(-0.2, 1.4), dz * rand(0.8, 2.4) + rand(-0.6, 0.6),
        { life: rand(0.4, 0.8), size: rand(0.02, 0.04), color: [1.3, 1.7, 2.0], gravity: 6, drag: 0.8 });
    }
  }

  /** What was inside, on the wind after the blast: papers that flutter down over the next few seconds. */
  papers(p, height, n = 22) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = rand(0.4, 1.8);
      this.soft.emit(p.x, p.y + height * rand(0.5, 1), p.z, Math.cos(a) * sp, rand(1.2, 3.2), Math.sin(a) * sp,
        { life: rand(3.5, 6.5), size: rand(0.03, 0.045), color: [0.95, 0.94, 0.88], alpha: 0.95, gravity: 0.7, drag: 1.6, swirl: 4, floor: p.y + 0.02 });
    }
  }

  /** A floor giving way inside a falling building: dust driven out sideways all round, and a jolt. */
  pancake(p, width, at) {
    this.onSound?.('slab', p);
    for (let i = 0; i < 10; i++) {
      const a = ((i + Math.random()) / 10) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a), sp = rand(1.6, 3);
      this.soft.emit(p.x + c * width * 0.45, p.y + at, p.z + sn * width * 0.45, c * sp, rand(-0.1, 0.4), sn * sp,
        { life: rand(0.7, 1.3), size: rand(0.16, 0.26), grow: 2.2, color: [0.62, 0.56, 0.48], alpha: 0.55, drag: 3, floor: p.y });
    }
    this.shake = Math.max(this.shake, 0.3);
  }

  /** The sound of a building coming down, once as it starts to fall. */
  collapse(p, width = 0, yaw = 0) {
    this.onSound?.('collapse', p);
    if (width > 0) this.terrain.marks.footprint(p.x, p.z, width, yaw);
  }

  /**
   * A building giving way (buildingframe.js brings it down): pieces of it, from a box `width` across and
   * between `low` and `high` above p, tip out and fall, in masonry and the owner's color.
   */
  crumble(p, teamRGB, n, width, low, high) {
    this.debris.burst({ x: p.x, y: p.y + low, z: p.z }, n, { width, height: high - low, speed: 1.5, lift: 1.4, colors: [...RUBBLE, teamRGB.map((c) => c * 0.6)] });
  }

  /** What's left where a building stood: n big broken pieces lying in a footprint `width` across, for as long as there's room for them. */
  rubble(p, teamRGB, n, width) {
    this.debris.burst(p, n, { width: width * 0.8, height: 0.25, speed: 0.5, lift: 0.9, size: 2.2, colors: [...RUBBLE, RUBBLE[4], teamRGB.map((c) => c * 0.45)], keep: true });
  }

  /** The dust of a collapse: heavy clouds that roll out along the ground from a footprint `width` across and hang. */
  dustCloud(p, n, width) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a), sp = rand(0.5, 1.7);
      this.soft.emit(p.x + c * width * 0.4, p.y + rand(0.05, 0.25), p.z + sn * width * 0.4, c * sp, rand(0.1, 0.55), sn * sp,
        { life: rand(1.4, 2.6), size: rand(0.22, 0.36), grow: 2.2, color: [rand(0.5, 0.62), 0.5, 0.42], alpha: 0.5, drag: 1.7, floor: p.y });
    }
  }

  ring(p, rgb, radius, life, alpha) {
    const items = this.rings.items;
    if (items.length >= RING_MAX) items.shift();
    items.push({ x: p.x, y: p.y + 0.04, z: p.z, rgb, radius, life, max: life, alpha });
  }

  /** Burned ground, kept for the rest of the match (groundmarks.js). */
  scorch(p, r) {
    this.terrain.marks.scorch(p.x, p.z, r * 0.85);
    if (r >= 0.3) this.terrain.marks.crater(p.x, p.z, r * 1.5);   // a shell or an explosion, not a spark
  }

  // ---------------------------------------------------------------- projectiles

  /** An arrow lobbed from a to b, landing after `flight` seconds. */
  arrow(a, b, flight, s = 1) {
    if (this.arrows.items.length >= this.arrows.max) return;
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    this.onSound?.('arrow', a);
    this.arrows.items.push({ a: a.clone(), b: b.clone(), t: 0, flight: Math.max(0.12, flight), arc: 0.15 + dist * 0.12, kind: 'arrow', s });
  }

  /** An arrow strikes home at p, shot from `from`: a glint, and splinters and dust knocked back the way it came. */
  thud(p, from) {
    this.spark(p, 6);
    const dx = from.x - p.x, dz = from.z - p.z, l = Math.hypot(dx, dz) || 1;
    for (let i = 0; i < 4; i++) {
      const sp = rand(0.5, 1.5);
      this.soft.emit(p.x, p.y, p.z, (dx / l) * sp + rand(-0.5, 0.5), rand(0.4, 1.5), (dz / l) * sp + rand(-0.5, 0.5),
        { life: rand(0.3, 0.55), size: rand(0.03, 0.05), color: [0.52, 0.4, 0.24], alpha: 0.95, gravity: 7, drag: 1 });
    }
    this.soft.emit(p.x, p.y, p.z, (dx / l) * 0.3, 0.2, (dz / l) * 0.3, { life: rand(0.4, 0.7), size: 0.12, grow: 1.8, color: [0.66, 0.6, 0.5], alpha: 0.3, drag: 2 });
  }

  /** A guard tower fires: a flare at the battlements, then a fireball streaking down on its target. */
  bolt(a, b, flight) {
    this.onSound?.('tower', a);
    this.glow.emit(a.x, a.y, a.z, 0, 0, 0, { life: 0.22, size: 0.7, color: [2.6, 1.7, 0.8], alpha: 0.9 });
    this.glow.emit(a.x, a.y, a.z, 0, 0, 0, { life: 0.1, size: 0.3, color: [3, 2.8, 2.4] });
    for (let i = 0; i < 12; i++) {
      this.glow.emit(a.x, a.y, a.z, rand(-1.2, 1.2), rand(0, 1.4), rand(-1.2, 1.2),
        { life: rand(0.2, 0.45), size: rand(0.03, 0.06), color: [2.4, 1.5, 0.6], gravity: 3, drag: 2, cool: 1.2 });
    }
    this.soft.emit(a.x, a.y + 0.05, a.z, 0, 0.3, 0, { life: 0.8, size: 0.18, grow: 2.5, color: [0.25, 0.23, 0.22], alpha: 0.4, drag: 1 });
    this.ring(a, [1, 0.65, 0.3], 0.7, 0.3, 0.7);
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    this.arrows.items.push({ a: a.clone(), b: b.clone(), t: 0, flight: Math.max(0.1, flight), arc: 0.2 + dist * 0.06, kind: 'bolt', last: a.clone() });
  }

  /** A tower's fireball lands: a flash, a burst of fire and sparks, a ring of heat and a puff of smoke. */
  blast(p) {
    this.onSound?.('blast', p);
    this.spark(p, 18, [2.6, 1.5, 0.5], 1.2);
    for (let i = 0; i < 10; i++) {
      this.glow.emit(p.x + rand(-0.08, 0.08), p.y + rand(0, 0.1), p.z + rand(-0.08, 0.08), rand(-0.6, 0.6), rand(0.3, 1.1), rand(-0.6, 0.6),
        { life: rand(0.3, 0.55), size: rand(0.12, 0.22), grow: 0.8, color: [2.6, 1.9, 1.0], cool: 1.6, drag: 3 });
    }
    for (let i = 0; i < 4; i++) {
      this.soft.emit(p.x + rand(-0.1, 0.1), p.y + 0.05, p.z + rand(-0.1, 0.1), rand(-0.3, 0.3), rand(0.3, 0.6), rand(-0.3, 0.3),
        { life: rand(0.9, 1.4), size: rand(0.14, 0.22), grow: 2.5, color: [0.2, 0.18, 0.17], alpha: 0.45, drag: 1.5 });
    }
    const g = this.groundAt(p);
    this.ring(g, [1, 0.55, 0.2], 0.9, 0.4, 0.45);
    this.embers(p.x, p.y, p.z, 4, 0.5);
    this.debris.burst(g, 3, { width: 0.15, height: 0.1, speed: 1.4, lift: 2.4, size: 0.5, colors: CLODS, rest: 8 });
    this.scorch(g, 0.2);
    this.lights?.flash({ x: p.x, y: p.y + 0.5, z: p.z }, 6, 0.5, 6);
  }

  // ---------------------------------------------------------------- siege (the view flies the shells)

  /**
   * A siege engine fires from p: a cannon (Snow College) flashes and belches smoke along its barrel
   * (dir, a unit vector); a trebuchet's arm thumps into its stop and shakes dust from the frame.
   */
  shellLaunch(p, cannon, dir) {
    this.onSound?.(cannon ? 'cannon' : 'siege', p);
    if (cannon) {
      this.glow.emit(p.x, p.y, p.z, 0, 0, 0, { life: 0.12, size: 0.55, color: [3, 2.6, 1.8] });
      for (let i = 0; i < 14; i++) {
        const s = rand(1, 3.5);
        this.glow.emit(p.x, p.y, p.z, dir.x * s + rand(-0.4, 0.4), dir.y * s + rand(-0.2, 0.5), dir.z * s + rand(-0.4, 0.4),
          { life: rand(0.12, 0.3), size: rand(0.08, 0.16), grow: 0.6, color: [3, 1.9, 0.8], cool: 2, drag: 5 });
      }
      for (let i = 0; i < 8; i++) {
        const s = rand(0.4, 1.4);
        this.soft.emit(p.x, p.y, p.z, dir.x * s + rand(-0.2, 0.2), dir.y * s + rand(0.1, 0.4), dir.z * s + rand(-0.2, 0.2),
          { life: rand(1.2, 2), size: rand(0.12, 0.2), grow: 2.8, color: [0.72, 0.7, 0.68], alpha: 0.55, drag: 2 });
      }
      this.lights?.flash({ x: p.x, y: p.y + 0.2, z: p.z }, 5, 0.4, 6);
    } else {
      this.dust(this.groundAt(p), 6, [0.62, 0.55, 0.44], 0.5);
    }
  }

  /** A shell's trail as it flies: a wisp of smoke behind a cannonball, grit behind a stone. */
  shellTrail(p, cannon) {
    if (cannon) this.soft.emit(p.x, p.y, p.z, rand(-0.05, 0.05), rand(0, 0.1), rand(-0.05, 0.05), { life: rand(0.5, 0.8), size: 0.07, grow: 2.2, color: [0.5, 0.48, 0.46], alpha: 0.3, drag: 1 });
    else this.soft.emit(p.x, p.y, p.z, 0, 0, 0, { life: 0.3, size: 0.04, grow: 1, color: [0.55, 0.5, 0.42], alpha: 0.35 });
  }

  /**
   * A shell lands on p (on the ground): a heavy thud, a crater of thrown earth and stones, a shockwave
   * and a shake; a cannonball also bursts in a short fireball.
   */
  shellImpact(p, cannon, s = 1) {
    this.onSound?.('shellHit', p);
    if (cannon) {
      this.onSound?.('explosion', p);
      for (let i = 0; i < 26 * s; i++) {
        const a = Math.random() * Math.PI * 2, sp = rand(0.4, 2) * s;
        this.glow.emit(p.x, p.y + 0.1, p.z, Math.cos(a) * sp, rand(0.5, 2.2) * s, Math.sin(a) * sp,
          { life: rand(0.35, 0.7), size: rand(0.16, 0.32) * s, grow: 1, color: [3, 2.3, 1.4], cool: 1.8, drag: 2.6, gravity: -0.4 });
      }
      this.glow.emit(p.x, p.y + 0.15, p.z, 0, 0, 0, { life: 0.16, size: 2.4 * s, color: [1.4, 1.1, 0.7], kind: GLINT });
      this.embers(p.x, p.y + 0.1, p.z, 5 * s, s);
    }
    this.spark(p, 10, [2.2, 1.6, 0.8], 1.2 * s);
    // Earth thrown up in a ring, then a hanging cloud of dust.
    for (let i = 0; i < 24 * s; i++) {
      const a = Math.random() * Math.PI * 2, sp = rand(0.6, 2) * s;
      this.soft.emit(p.x, p.y + 0.05, p.z, Math.cos(a) * sp, rand(1, 3) * s, Math.sin(a) * sp,
        { life: rand(0.5, 0.9), size: rand(0.04, 0.08) * s, color: [0.4, 0.31, 0.22], alpha: 0.95, gravity: 7, drag: 0.8 });
    }
    this.dust(p, 14, [0.6, 0.53, 0.42], 1.1 * s);
    this.debris.burst(p, Math.round(9 * s), { width: 0.2, height: 0.1, speed: 1.8 * s, lift: 3.5 * s, size: 0.8 * s, colors: CLODS, smoking: cannon ? 2 : 0 });
    this.ring(p, [1, 0.85, 0.6], 1.5 * s, 0.45, 0.55);
    this.scorch(p, cannon ? 0.42 : 0.32);
    this.lights?.flash({ x: p.x, y: p.y + 0.6, z: p.z }, cannon ? 10 : 4, 0.6);
    this.shake = Math.max(this.shake, 0.3 * s);
  }

  groundAt(p) { return new THREE.Vector3(p.x, this.terrain.heightAt(p.x, p.z), p.z); }

  // ---------------------------------------------------------------- continuous

  /**
   * Called every frame for a damaged building, at one of the places it's burning: a wisp of gray smoke
   * when it's only hurt, thickening and blackening as severity goes to 1, with flames from about a third
   * and embers off the worst of it.
   */
  burning(p, severity, dt) {
    if (Math.random() < dt * (3 + 11 * severity)) {
      this.soft.emit(p.x + rand(-0.12, 0.12), p.y + rand(0.1, 0.3), p.z + rand(-0.12, 0.12), rand(-0.1, 0.1) + 0.12, rand(0.4, 0.8), rand(-0.1, 0.1),
        { life: rand(1.8, 3.2), size: rand(0.12, 0.19) * (0.8 + 0.5 * severity), grow: 2.3, color: soot(0.34 - 0.22 * severity, 0.52 - 0.26 * severity),
          alpha: 0.25 + 0.5 * severity, drag: 0.4, hot: severity > 0.35 ? 0.25 : 0 });
    }
    if (severity <= 0.35) return;
    const f = (severity - 0.35) / 0.65;
    if (Math.random() < dt * (8 + 18 * f)) {
      const size = rand(0.2, 0.34) * (0.7 + 0.6 * f);
      this.glow.emit(p.x + rand(-0.1, 0.1), p.y + size * 0.4, p.z + rand(-0.1, 0.1), rand(-0.06, 0.06), rand(0.2, 0.55), rand(-0.06, 0.06),
        { life: rand(0.35, 0.6), size, grow: -0.25, color: [2.6, 1.9, 1.0], cool: 1.3, drag: 0.5, kind: FLAME });
    }
    if (Math.random() < dt * 5 * f) this.embers(p.x, p.y + 0.15, p.z, 1, 0.35);
  }

  update(dt) {
    if (dt <= 0) return;   // paused: everything holds still, and nothing new is thrown off
    dt = Math.min(dt, 0.1);
    this.glow.update(dt);
    this.soft.update(dt);
    this.shake = Math.max(0, this.shake - dt * 1.8);

    // Projectiles.
    const m = this.tmp;
    const arrows = this.arrows;
    let ai = 0;
    for (let i = 0; i < arrows.items.length; i++) {
      const p = arrows.items[i];
      p.t += dt / p.flight;
      if (p.t >= 1) {
        if (p.kind === 'bolt') this.blast(p.b);
        else { this.thud(p.b, p.a); this.onSound?.('arrowHit', p.b); }
        continue;
      }
      const x = p.a.x + (p.b.x - p.a.x) * p.t, z = p.a.z + (p.b.z - p.a.z) * p.t;
      const y = p.a.y + (p.b.y - p.a.y) * p.t + Math.sin(Math.PI * p.t) * p.arc;
      if (p.kind === 'bolt') {
        // A white-hot core, and a burning tail laid evenly along the path flown since the last frame.
        this.glow.emit(x, y, z, 0, 0, 0, { life: 0.05, size: 0.24, color: [3, 2.7, 2.2] });
        const steps = Math.max(1, Math.ceil(Math.hypot(x - p.last.x, y - p.last.y, z - p.last.z) / 0.04));
        for (let k = 1; k <= steps; k++) {
          const f = k / steps;
          const tx = p.last.x + (x - p.last.x) * f, ty = p.last.y + (y - p.last.y) * f, tz = p.last.z + (z - p.last.z) * f;
          this.glow.emit(tx, ty, tz, rand(-0.1, 0.1), rand(0, 0.2), rand(-0.1, 0.1), { life: rand(0.2, 0.32), size: rand(0.12, 0.17), grow: -0.6, color: [2.6, 1.8, 0.8], cool: 1.5 });
          if (Math.random() < 0.3) {
            this.soft.emit(tx, ty, tz, rand(-0.1, 0.1), rand(0.1, 0.3), rand(-0.1, 0.1), { life: rand(0.5, 0.8), size: 0.08, grow: 2.5, color: [0.22, 0.2, 0.19], alpha: 0.3, drag: 1 });
          }
        }
        if (Math.random() < 0.5) {
          this.glow.emit(x, y, z, rand(-0.5, 0.5), rand(0, 0.6), rand(-0.5, 0.5), { life: rand(0.3, 0.5), size: 0.035, color: [2, 1.2, 0.4], gravity: 3, cool: 1 });
        }
        p.last.set(x, y, z);
      } else {
        const t2 = Math.min(1, p.t + 0.02);
        m.position.set(x, y, z);
        m.lookAt(p.a.x + (p.b.x - p.a.x) * t2, p.a.y + (p.b.y - p.a.y) * t2 + Math.sin(Math.PI * t2) * p.arc, p.a.z + (p.b.z - p.a.z) * t2);
        m.scale.setScalar(p.s ?? 1);
        // A faint streak behind it, so it reads in flight.
        this.glow.emit(x, y, z, 0, 0, 0, { life: 0.2, size: 0.016 * (p.s ?? 1), color: [1.8, 1.6, 1.2], alpha: 0.7 });
        m.updateMatrix();
        arrows.mesh.setMatrixAt(ai++, m.matrix);
      }
    }
    arrows.items = arrows.items.filter((p) => p.t < 1);
    arrows.mesh.count = ai;
    arrows.mesh.instanceMatrix.needsUpdate = true;

    this.debris.update(dt);
    const color = new THREE.Color();

    // Rings expand and fade.
    const rings = this.rings;
    rings.items = rings.items.filter((r) => (r.life -= dt) > 0);
    rings.items.forEach((r, i) => {
      const t = 1 - r.life / r.max;
      m.position.set(r.x, r.y, r.z);
      m.rotation.set(0, 0, 0);
      m.scale.setScalar(0.05 + r.radius * (1 - Math.pow(1 - t, 3)));
      m.updateMatrix();
      rings.mesh.setMatrixAt(i, m.matrix);
      const k = r.alpha * (1 - t);
      rings.mesh.setColorAt(i, color.setRGB(r.rgb[0] * k, r.rgb[1] * k, r.rgb[2] * k));
    });
    rings.mesh.count = rings.items.length;
    rings.mesh.instanceMatrix.needsUpdate = true;
    rings.mesh.instanceColor.needsUpdate = true;

    // Smoke columns.
    this.emitters = this.emitters.filter((e) => {
      e.life -= dt;
      e.acc += dt * e.rate * Math.min(1, e.life / 2);
      while (e.acc >= 1) {
        e.acc -= 1;
        this.soft.emit(e.x + rand(-0.2, 0.2), e.y, e.z + rand(-0.2, 0.2), rand(-0.1, 0.1) + 0.15, rand(0.6, 1.1), rand(-0.1, 0.1),
          { life: rand(2.5, 4), size: rand(0.18, 0.28), grow: 2.4, color: soot(0.14, 0.34), alpha: 0.5, drag: 0.3, hot: 0.2, floor: e.y - 0.3 });
        // The wreck burns on underneath, dying down with the column.
        if (Math.random() < 0.35) {
          const size = rand(0.2, 0.34) * Math.min(1, 0.4 + e.life / 4);
          this.glow.emit(e.x + rand(-0.25, 0.25), e.y - 0.25 + size * 0.4, e.z + rand(-0.25, 0.25), 0, rand(0.2, 0.5), 0,
            { life: rand(0.3, 0.6), size, grow: -0.25, color: [2.4, 1.6, 0.8], cool: 1.4, kind: FLAME });
        }
        if (Math.random() < 0.08) this.embers(e.x, e.y, e.z, 1, 0.4);
      }
      return e.life > 0;
    });
  }

  /** The point size scale depends on the viewport height and field of view. */
  resize(heightPx, fovDeg) {
    const s = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.glow.material.uniforms.uScale.value = s;
    this.soft.material.uniforms.uScale.value = s;
  }

  /** Smoke and dust take the color of the day's light (a mood from atmosphere.js): warm at golden hour, flat and cool on a gray day. */
  setLight(mood) {
    const sky = new THREE.Color(mood.hemi[0]);
    this.soft.material.uniforms.uLight.value.set(mood.sunColor).lerp(sky, 0.4).multiplyScalar(0.9 + 0.2 * mood.shadow);
  }

  /** Scrubbing the replay: forget everything in flight. */
  clear() {
    this.glow.clear();
    this.soft.clear();
    this.arrows.clear();
    this.debris.clear();
    this.emitters.length = 0;
    this.rings.clear();
    this.terrain.marks.clear();
    this.lights?.clear();
    this.shake = 0;
  }

  dispose() {
    this.clear();
    this.debris.dispose();
    for (const o of [this.glow.points, this.soft.points, this.arrows.mesh, this.rings.mesh]) {
      this.scene.remove(o);
      o.geometry?.dispose();
      o.material?.dispose();
    }
  }
}
