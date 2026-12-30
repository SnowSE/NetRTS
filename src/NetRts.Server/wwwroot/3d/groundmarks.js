// 3D match view: what a match does to the ground. Units wear paths into the grass where they walk
// (more where more of them walk), and fires and shells leave scorch marks. Both live in one texture over
// the map, four texels to a tile, that the ground and the grass read (terrain.js, grass.js), so a match's
// history shows on the field: the roads between bases, the worn yards around mines, the burned ground
// where a base fell. A third mark is there from the start and stays: the yard around each base, worn bare
// before the match began. Over the texture lie the scars (scars.js): craters, the burnt footprints of fallen
// buildings and the stained ground where units died, drawn as decals.
import * as THREE from 'three';
import { hash2, noise2 } from './noise.js';
import { Scars, CRATER, FOOTPRINT } from './scars.js';

const RES = 4;              // texels per tile
const UPLOAD_EVERY = 0.2;   // seconds between texture uploads
// How much one tile of walking wears: about fifteen passes make a dirt path.
const WEAR_PER_TILE = 0.07;
// Standing about wears the ground too, slowly (workers at a mine, an army waiting at home).
const WEAR_PER_SECOND_IDLE = 0.004;

export class GroundMarks {
  constructor(W, H) {
    this.W = W; this.H = H;
    this.w = W * RES; this.h = H * RES;
    this.wear = new Float32Array(this.w * this.h);
    this.burn = new Float32Array(this.w * this.h);
    this.data = new Uint8Array(this.w * this.h * 4);
    this.texture = new THREE.DataTexture(this.data, this.w, this.h);
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
    this.dirty = false;
    this.since = 0;
    this.scars = null;
  }

  /** The scars' mesh, for the terrain to add: uniforms are the terrain's, heightAt the ground's height. */
  layScars(uniforms, heightAt) {
    this.scars = new Scars(this.W, this.H, uniforms, heightAt);
    return this.scars.mesh;
  }

  /** A shell or a blast landed at (x, z): a crater r tiles from middle to edge. */
  crater(x, z, r) { this.scars?.add(CRATER, x, z, r, x * 12.9 + z * 78.2); }

  /** A building `width` tiles across, turned by yaw, fell at (x, z). */
  footprint(x, z, width, yaw = 0) { this.scars?.add(FOOTPRINT, x, z, width * 0.78, -yaw); }

  /** A unit died at (x, z). */
  fallen(x, z) { this.scars?.fallen(x, z); }

  /** A unit moved from (x0, z0) to (x1, z1) this frame (world units = tiles); weight: a cart counts more than a scout. */
  walk(x0, z0, x1, z1, weight, dt) {
    const d = Math.sqrt((x1 - x0) ** 2 + (z1 - z0) ** 2);
    if (d > 2) return;                 // a jump (a replay scrub, a unit placed), not a walk
    const amount = (d * WEAR_PER_TILE + dt * WEAR_PER_SECOND_IDLE) * weight;
    if (amount > 0) this.stamp(this.wear, x1, z1, amount);
  }

  /** Wear around (x, z), soft-edged over a 3x3 block of texels; it saturates rather than adds. */
  stamp(field, x, z, amount) {
    const cx = x * RES - 0.5, cz = z * RES - 0.5;
    const ix = Math.round(cx), iz = Math.round(cz);
    for (let dz = -1; dz <= 1; dz++) {
      const tz = iz + dz;
      if (tz < 0 || tz >= this.h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const tx = ix + dx;
        if (tx < 0 || tx >= this.w) continue;
        const r2 = (tx - cx) ** 2 + (tz - cz) ** 2;
        const k = Math.max(0, 1 - r2 / 2.6);
        if (k <= 0) continue;
        const i = tz * this.w + tx;
        field[i] += amount * k * (1 - field[i]);
      }
    }
    this.dirty = true;
  }

  /** A scorch mark of radius r (tiles) at (x, z): darkest in the middle, thinning to nothing at a ragged edge. */
  scorch(x, z, r) {
    const R = r * RES;
    const cx = x * RES - 0.5, cz = z * RES - 0.5;
    const seed = Math.round(x * 13 + z * 7);
    for (let tz = Math.max(0, Math.floor(cz - R)); tz <= Math.min(this.h - 1, Math.ceil(cz + R)); tz++) {
      for (let tx = Math.max(0, Math.floor(cx - R)); tx <= Math.min(this.w - 1, Math.ceil(cx + R)); tx++) {
        const d = Math.hypot(tx - cx, tz - cz) / R;
        const ragged = d + (hash2(tx, tz, seed) - 0.5) * 0.2;
        const k = Math.min(1, Math.max(0, 1 - ragged * ragged));
        if (k <= 0) continue;
        const i = tz * this.w + tx;
        this.burn[i] = Math.max(this.burn[i], k);
        this.wear[i] = Math.max(this.wear[i], k * 0.6);   // fire takes the grass too
      }
    }
    this.dirty = true;
  }

  /**
   * The yard of a base at (x, z), about r tiles across: bare in the middle where everyone crosses it,
   * breaking up into patches toward the grass. It's the texture's blue, set once; a replay scrub leaves it.
   */
  wearYard(x, z, r, seed) {
    const R = r * RES, cx = x * RES - 0.5, cz = z * RES - 0.5;
    for (let tz = Math.max(0, Math.floor(cz - R)); tz <= Math.min(this.h - 1, Math.ceil(cz + R)); tz++) {
      for (let tx = Math.max(0, Math.floor(cx - R)); tx <= Math.min(this.w - 1, Math.ceil(cx + R)); tx++) {
        const d = Math.hypot(tx - cx, tz - cz) / R;
        const patchy = noise2(tx * 0.22, tz * 0.22, seed) * 0.7 + noise2(tx * 0.6, tz * 0.6, seed + 1) * 0.3;
        const k = Math.min(1, Math.max(0, (1.15 - d * 1.4) * (0.3 + patchy * 1.1))) * 0.75;
        const i = (tz * this.w + tx) * 4 + 2;
        this.data[i] = Math.max(this.data[i], k * 255);
      }
    }
    this.texture.needsUpdate = true;
  }

  /** Send changes to the GPU, at most a few times a second. */
  update(dt) {
    this.since += dt;
    if (!this.dirty || this.since < UPLOAD_EVERY) return;
    this.since = 0;
    this.dirty = false;
    const { wear, burn, data } = this;
    for (let i = 0, n = wear.length; i < n; i++) {
      data[i * 4] = wear[i] * 255;
      data[i * 4 + 1] = burn[i] * 255;
    }
    this.texture.needsUpdate = true;
  }

  /** Scrubbing a replay: the ground starts over. */
  clear() {
    this.wear.fill(0);
    this.burn.fill(0);
    this.scars?.clear();
    this.dirty = true;
    this.since = UPLOAD_EVERY;
  }

  dispose() { this.texture.dispose(); }
}
