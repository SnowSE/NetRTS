// 3D match view: the pools of camera-facing sprites that effects.js draws smoke, dust, fire and sparks
// with. Everything moves on the CPU; the shaders give each sprite its shape: a puff of smoke that rolls
// and breaks up as it ages, a tongue of flame, the glint of steel on steel.
import * as THREE from 'three';

export const MAX_PARTICLES = 6000;

/** What a glowing sprite is drawn as (emit's `kind`): a soft disc, a tongue of flame, a four-pointed glint. */
export const DISC = 0, FLAME = 1, GLINT = 2;

const NOISE = `
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vn(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y);
        }`;

const GLOW = `
        varying vec4 vCol; varying vec3 vSeed;${NOISE}
        void main() {
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float r = dot(p, p);
          if (r > 1.0) discard;
          float a;
          if (vSeed.z < 0.5) {
            a = pow(1.0 - r, 1.6);
          } else if (vSeed.z < 1.5) {
            // A tongue of flame: broad at the foot, swaying to a point, its edge eaten by noise that
            // climbs through it, so no two frames of a fire are the same.
            float y = 1.0 - gl_PointCoord.y, t = vSeed.y * 3.0 + vSeed.x;
            float sway = (vn(vec2(y * 2.2 - t * 2.4, vSeed.x)) - 0.5) * 0.9 * y;
            float d = abs(p.x - sway) / mix(0.7, 0.05, pow(y, 0.75));
            float n = vn(vec2(p.x * 3.2 + vSeed.x, y * 4.5 - t * 3.6));
            a = smoothstep(1.0, 0.2, d + (n - 0.5) * 1.1) * smoothstep(0.0, 0.1, y) * smoothstep(1.0, 0.7, y);
            a *= 0.75 + 0.6 * (1.0 - y);   // hottest low down
          } else {
            // A glint: a hard little star, turned its own way.
            float c = cos(vSeed.x), s = sin(vSeed.x);
            vec2 q = mat2(c, -s, s, c) * p;
            a = (1.0 - r) * (0.022 / (abs(q.x * q.y) + 0.022)) + pow(1.0 - r, 6.0);
          }
          gl_FragColor = vec4(vCol.rgb * a * vCol.a, 1.0);
        }`;

const PUFF = `
        varying vec4 vCol; varying vec3 vSeed; varying float vLift;
        uniform vec3 uLight;${NOISE}
        void main() {
          // A billowing puff rather than a disc: a lumpy outline, turned its own way, lit from above. As
          // it ages (vSeed.y) its lumps roll up through it and the thin parts go first, so smoke churns
          // and tears into wisps instead of fading like a stamp.
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float age = vSeed.y;
          float c = cos(vSeed.x), s = sin(vSeed.x);
          vec2 q = mat2(c, -s, s, c) * p;
          vec2 roll = vec2(s, c) * age * 1.3;
          float n = vn(q * 2.3 + vSeed.x + roll) * 0.6 + vn(q * 5.1 - vSeed.x * 1.7 + roll * 2.1) * 0.4;
          float r = dot(p, p) + (n - 0.5) * (0.6 + age * 0.5);
          if (r > 1.0) discard;
          float a = smoothstep(1.0, 0.2, r) * smoothstep(age * 0.45 - 0.15, age * 0.45 + 0.3, n + (1.0 - r) * 0.45);
          // Thin out toward the ground, so a puff sitting on it has no hard line where the ground cuts it.
          a *= smoothstep(0.0, 0.7, vLift + 1.0 - 2.0 * gl_PointCoord.y);
          float light = mix(1.18, 0.7, gl_PointCoord.y) * (0.72 + n * 0.56);
          gl_FragColor = vec4(vCol.rgb * uLight * light, vCol.a * a);
        }`;

/** A pool of camera-facing sprites, updated on the CPU: glowing ones that add light, or soft ones that hide what's behind. */
export class ParticlePool {
  constructor(additive) {
    this.n = 0;
    this.pos = new Float32Array(MAX_PARTICLES * 3);
    this.col = new Float32Array(MAX_PARTICLES * 4);
    this.size = new Float32Array(MAX_PARTICLES);
    this.vel = new Float32Array(MAX_PARTICLES * 3);
    this.life = new Float32Array(MAX_PARTICLES);
    this.max = new Float32Array(MAX_PARTICLES);
    this.grow = new Float32Array(MAX_PARTICLES);
    this.size0 = new Float32Array(MAX_PARTICLES);
    this.grav = new Float32Array(MAX_PARTICLES);
    this.drag = new Float32Array(MAX_PARTICLES);
    this.alpha0 = new Float32Array(MAX_PARTICLES);
    this.rgb = new Float32Array(MAX_PARTICLES * 3);
    this.cool = new Float32Array(MAX_PARTICLES);   // fire cools from yellow to red to smoke
    this.hot = new Float32Array(MAX_PARTICLES);    // smoke born in a fire glows with it for a moment
    this.swirl = new Float32Array(MAX_PARTICLES);  // embers wander on the air instead of flying straight
    this.seed = new Float32Array(MAX_PARTICLES * 3);   // each sprite's own shape and turn, its age (0 to 1), its kind
    this.floor = new Float32Array(MAX_PARTICLES);  // the ground under each puff, where it thins out instead of being cut off
    const geo = new THREE.BufferGeometry();
    const attr = (name, arr, w) => {
      const a = new THREE.BufferAttribute(arr, w).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    this.attrs = [attr('position', this.pos, 3), attr('pcolor', this.col, 4), attr('psize', this.size, 1), attr('pseed', this.seed, 3), attr('pfloor', this.floor, 1)];
    geo.setDrawRange(0, 0);
    this.material = new THREE.ShaderMaterial({
      uniforms: { uScale: { value: 600 }, uLight: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: `
        attribute vec4 pcolor; attribute float psize; attribute vec3 pseed; attribute float pfloor;
        uniform float uScale;
        varying vec4 vCol; varying vec3 vSeed; varying float vLift;
        void main() {
          vCol = pcolor; vSeed = pseed;
          vLift = (position.y - pfloor) / max(0.001, psize * 0.5);   // the puff's middle above the ground, in its own radii
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(psize * uScale / max(0.1, -mv.z), 0.0, 400.0);
        }`,
      fragmentShader: additive ? GLOW : PUFF,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 3 : 2;
    this.geo = geo;
  }

  emit(x, y, z, vx, vy, vz, { life = 1, size = 0.1, grow = 0, color = [1, 1, 1], alpha = 1, gravity = 0, drag = 0, cool = 0, hot = 0, swirl = 0, kind = DISC, floor = y - 0.1 } = {}) {
    if (this.n >= MAX_PARTICLES) return;
    const i = this.n++;
    this.floor[i] = floor;
    const k = i * 3;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.vel[k] = vx; this.vel[k + 1] = vy; this.vel[k + 2] = vz;
    this.rgb[k] = color[0]; this.rgb[k + 1] = color[1]; this.rgb[k + 2] = color[2];
    this.life[i] = life; this.max[i] = life;
    this.size0[i] = size; this.grow[i] = grow;
    this.grav[i] = gravity; this.drag[i] = drag;
    this.alpha0[i] = alpha; this.cool[i] = cool; this.hot[i] = hot; this.swirl[i] = swirl;
    this.seed[k] = Math.random() * 60; this.seed[k + 1] = 0; this.seed[k + 2] = kind;
  }

  update(dt) {
    let n = this.n;
    for (let i = 0; i < n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        // Swap the last live particle into this slot.
        n--;
        if (i !== n) this.move(n, i);
        i--;
        continue;
      }
      const t = 1 - this.life[i] / this.max[i];
      const d = Math.max(0, 1 - this.drag[i] * dt);
      const k = i * 3;
      if (this.swirl[i] > 0) {
        const w = this.seed[k] + this.life[i] * 5, sw = this.swirl[i] * dt;
        this.vel[k] += Math.sin(w) * sw; this.vel[k + 2] += Math.cos(w * 0.83) * sw;
      }
      this.vel[k] *= d; this.vel[k + 1] = this.vel[k + 1] * d - this.grav[i] * dt; this.vel[k + 2] *= d;
      this.pos[k] += this.vel[k] * dt; this.pos[k + 1] += this.vel[k + 1] * dt; this.pos[k + 2] += this.vel[k + 2] * dt;
      this.size[i] = this.size0[i] * (1 + this.grow[i] * t);
      this.seed[k + 1] = t;
      let r = this.rgb[k], g = this.rgb[k + 1], b = this.rgb[k + 2];
      if (this.cool[i] > 0) {
        // Fire: white-yellow core cooling through orange to deep red.
        const c = Math.min(1, t * this.cool[i]);
        r *= 1 - c * 0.2; g *= 1 - c * 0.75; b *= 1 - c * 0.95;
      }
      if (this.hot[i] > 0) {
        // Smoke out of a fire: lit orange from inside while it's young.
        const c = this.hot[i] * Math.max(0, 1 - t * 5);
        r += c * 1.8; g += c * 0.6; b += c * 0.1;
      }
      const fadeIn = Math.min(1, t * 8);
      const a = this.alpha0[i] * fadeIn * (1 - t) * (1 - t * 0.3);
      const j = i * 4;
      this.col[j] = r; this.col[j + 1] = g; this.col[j + 2] = b; this.col[j + 3] = a;
    }
    this.n = n;
    this.geo.setDrawRange(0, n);
    // Only the live sprites go to the GPU, not the whole pool.
    for (const a of this.attrs) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * a.itemSize);
      a.needsUpdate = true;
    }
  }

  move(from, to) {
    for (const [arr, w] of [[this.pos, 3], [this.vel, 3], [this.rgb, 3], [this.col, 4], [this.seed, 3]]) {
      for (let c = 0; c < w; c++) arr[to * w + c] = arr[from * w + c];
    }
    for (const arr of [this.size, this.life, this.max, this.grow, this.size0, this.grav, this.drag, this.alpha0, this.cool, this.hot, this.swirl, this.floor]) arr[to] = arr[from];
  }

  clear() { this.n = 0; this.geo.setDrawRange(0, 0); }
}
