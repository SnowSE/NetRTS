// 3D match view: chunks of masonry and timber thrown from falling buildings, shell craters and blows on
// walls. A chunk flies, bounces, rolls to a stop on one of its faces and lies where it fell; one at rest
// costs nothing until it sinks into the ground, or the pool is full and needs its place for a newer one.
import * as THREE from 'three';

const MAX = 900;
const REST = 40;      // seconds a chunk lies before it sinks away
const SINK = 2.5;
const FLYING = 1, RESTING = 2, SINKING = 3;
const QUARTER = Math.PI / 2;

/** Masonry, mortar, timber and char: what a wrecked building is made of. */
export const RUBBLE = [[0.42, 0.38, 0.33], [0.3, 0.27, 0.24], [0.5, 0.46, 0.4], [0.3, 0.19, 0.11], [0.12, 0.11, 0.1]];
/** Shapes a chunk can take (the block stretched): a brick, a slab, a plank, a lump. */
const SHAPES = [[1.5, 0.75, 0.9], [1.8, 0.45, 1.5], [2.6, 0.38, 0.5], [1, 0.9, 1.1]];

const rand = (a, b) => a + Math.random() * (b - a);
/** Eases an angle toward the nearest quarter turn, so a block comes to rest on a face rather than a corner. */
const flat = (a, k) => a + (Math.round(a / QUARTER) * QUARTER - a) * k;

export class Debris {
  constructor(scene, terrain) {
    this.scene = scene;
    this.terrain = terrain;
    // One block with its corners knocked about, so no two faces line up; each chunk stretches it its own way.
    const geo = new THREE.BoxGeometry(0.05, 0.05, 0.05);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const k = Math.sin(x * 911 + y * 577 + z * 353) * 43758.5453;   // the same for every copy of a corner
      const j = (k - Math.floor(k)) * 0.5 + 0.7;
      pos.setXYZ(i, x * j, y * (1.7 - j), z * (0.5 + j * 0.5));
    }
    geo.deleteAttribute('uv');
    geo.computeVertexNormals();
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.92, flatShading: true }), MAX);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3).fill(1), 3);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    scene.add(this.mesh);
    this.items = new Array(MAX).fill(null);
    this.next = 0;               // where the search for a chunk to give up starts, once the pool is full
    this.top = 0;                // one past the highest slot ever used: what the mesh draws
    this.free = [];              // slots whose chunks have sunk away
    this.moving = 0;
    this.onLand = null;          // (chunk) => void: its first bounce, for a puff of dust
    this.onTrail = null;         // (chunk) => void: a burning chunk in flight, for its smoke
    this.tmp = new THREE.Object3D();
    this.color = new THREE.Color();
  }

  /** A slot for a new chunk: an empty one, or with the pool full, the place of one at rest (the oldest, and not a keeper, if it can be). */
  slot() {
    if (this.free.length) return this.free.pop();
    if (this.top < MAX) return this.top++;
    let second = -1;
    for (let tries = 0; tries < 64; tries++) {
      const i = this.next, d = this.items[i];
      this.next = (i + 1) % MAX;
      if (!d || (d.state !== FLYING && !d.keep)) return i;
      if (second < 0 && d.state !== FLYING) second = i;
    }
    return second < 0 ? this.next : second;
  }

  /**
   * Throws one chunk. size is about a brick at 1; smoke > 0 trails smoke for that many seconds; rest: how
   * long it lies before it sinks away; keep: it lies there for good (a ruin's rubble).
   */
  throw(x, y, z, vx, vy, vz, { size = 1, color = RUBBLE[0], shape = SHAPES[Math.floor(Math.random() * SHAPES.length)], smoke = 0, rest = REST, keep = false } = {}) {
    const i = this.slot();
    this.items[i] = {
      state: FLYING, x, y, z, vx, vy, vz, size, shape, smoke, rest, keep, bounced: false, t: 0,
      rx: rand(0, 6), ry: rand(0, 6), rz: rand(0, 6), spin: rand(-14, 14),
    };
    this.mesh.setColorAt(i, this.color.setRGB(color[0], color[1], color[2]));
    this.mesh.instanceColor.needsUpdate = true;
  }

  /**
   * Throws n chunks out from around p: from a box `width` across and `height` tall, outward at up to
   * `speed`, upward at up to `lift`. colors: the mix to draw from; smoking: how many trail smoke.
   */
  burst(p, n, { width = 0.6, height = 0.4, speed = 2.6, lift = 4.5, size = 1, colors = RUBBLE, smoking = 0, rest = REST, keep = false } = {}) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, out = rand(0.25, 1) * speed;
      this.throw(p.x + rand(-0.5, 0.5) * width, p.y + rand(0.15, 1) * height, p.z + rand(-0.5, 0.5) * width,
        Math.cos(a) * out, rand(0.3, 1) * lift, Math.sin(a) * out,
        { size: rand(0.6, 1.7) * size, color: colors[Math.floor(Math.random() * colors.length)], smoke: i < smoking ? rand(0.8, 1.6) : 0, rest, keep });
    }
  }

  update(dt) {
    const m = this.tmp;
    let moving = 0;
    for (let i = 0; i < this.top; i++) {
      const d = this.items[i];
      if (!d) continue;
      d.t += dt;
      if (d.state === RESTING) {
        if (d.t > d.rest && !d.keep) { d.state = SINKING; d.t = 0; }
        continue;
      }
      let scale = d.size;
      if (d.state === SINKING) {
        if (d.t >= SINK) {
          this.items[i] = null;
          this.free.push(i);
          m.scale.setScalar(0);
          m.updateMatrix();
          this.mesh.setMatrixAt(i, m.matrix);
          moving++;
          continue;
        }
        d.y -= dt * 0.03 * d.size;
        scale *= 1 - d.t / SINK;
      } else {
        d.vy -= 9.8 * dt;
        d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
        d.rx += d.spin * dt; d.rz += d.spin * 0.7 * dt;
        if (d.smoke > 0) { d.smoke -= dt; this.onTrail?.(d); }
        const g = this.terrain.groundAt(d.x, d.z) + 0.012 * d.size * d.shape[1];
        if (d.y < g) {
          d.y = g;
          if (!d.bounced) { d.bounced = true; d.smoke = 0; this.onLand?.(d); }
          if (d.vy < -1.1) {
            // A bounce: most of the fall is lost, and some of the tumble with it.
            d.vy *= -0.32;
            d.vx *= 0.55; d.vz *= 0.55; d.spin *= 0.55;
          } else {
            // Sliding to a stop, turning onto a face as it goes.
            const k = Math.min(1, dt * 9);
            d.vy = 0;
            d.vx -= d.vx * k; d.vz -= d.vz * k; d.spin -= d.spin * k;
            d.rx = flat(d.rx, k); d.rz = flat(d.rz, k);
            if (Math.abs(d.vx) + Math.abs(d.vz) < 0.05) {
              d.state = RESTING;
              d.t = rand(0, d.rest * 0.3);
              d.rx = flat(d.rx, 1); d.rz = flat(d.rz, 1);
            }
          }
        }
      }
      m.position.set(d.x, d.y, d.z);
      m.rotation.set(d.rx, d.ry, d.rz);
      m.scale.set(d.shape[0] * scale, d.shape[1] * scale, d.shape[2] * scale);
      m.updateMatrix();
      this.mesh.setMatrixAt(i, m.matrix);
      moving++;
    }
    this.mesh.count = this.top;
    if (moving || this.moving) this.mesh.instanceMatrix.needsUpdate = true;
    this.moving = moving;
  }

  clear() {
    this.items.fill(null);
    this.next = this.top = 0;
    this.free.length = 0;
    this.mesh.count = 0;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
