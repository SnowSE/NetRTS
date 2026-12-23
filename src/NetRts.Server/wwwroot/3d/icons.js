// 3D match view: unit icons for the long view. Zoomed far out, a soldier is a speck; so each unit also
// gets a small marker in its player's color, the same shape the 2D map and its key use (worker circle,
// soldier square, archer triangle, scout diamond, siege engine hexagon). They fade in as the camera pulls
// back and are gone up close, where the models speak for themselves.
import * as THREE from 'three';
import { smoothstep } from './noise.js';
import { CROWD_DECL, CROWD_PATH } from './material.js';

/** Icon shape by unit type, matching the 2D map's key. */
const SHAPE = { Worker: 0, Soldier: 1, Archer: 2, Scout: 3 };
export const iconShape = (type) => SHAPE[type] ?? 4;

/** Camera distances (world units) over which the icons fade in. */
const FADE_FROM = 26, FADE_TO = 44;

const FRAGMENT = `
        uniform float uOpacity;
        varying vec2 vP; varying vec4 vCol;
        float shape(vec2 p, float k) {
          if (k < 0.5) return length(p) - 0.78;                                  // worker: circle
          if (k < 1.5) return max(abs(p.x), abs(p.y)) - 0.7;                     // soldier: square
          if (k < 2.5) return max(abs(p.x) * 0.866 + (p.y + 0.18) * 0.5, -(p.y + 0.18)) - 0.48;  // archer: triangle
          if (k < 3.5) return abs(p.x) + abs(p.y) - 0.88;                        // scout: diamond
          vec2 q = abs(p); return max(q.x * 0.866 + q.y * 0.5, q.y) - 0.74;      // siege: hexagon
        }
        void main() {
          float d = shape(vP, vCol.a);
          float w = fwidth(d);
          float fill = 1.0 - smoothstep(-0.2 - w, -0.2 + w, d);
          float edge = 1.0 - smoothstep(-w, w, d);
          if (edge <= 0.0) discard;
          vec3 c = mix(vec3(0.06, 0.07, 0.09), vCol.rgb, fill);
          gl_FragColor = vec4(c, edge * uOpacity);
        }`;

export class UnitIcons {
  constructor(scene, cap = 2048) {
    this.scene = scene;
    this.alloc(cap);
  }

  /** Make room for cap icons, keeping the ones already placed this frame. */
  alloc(cap) {
    const keep = this.n ?? 0, oldPos = this.pos?.array, oldCol = this.col?.array;
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); }
    this.cap = cap;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.pos = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', this.pos);
    geo.setAttribute('iCol', this.col);   // rgb, shape
    geo.instanceCount = 0;
    this.material ??= new THREE.ShaderMaterial({
      uniforms: { uSize: { value: 0.011 }, uAspect: { value: 1.6 }, uOpacity: { value: 0 } },
      vertexShader: `
        attribute vec3 iPos; attribute vec4 iCol;
        uniform float uSize; uniform float uAspect;
        varying vec2 vP; varying vec4 vCol;
        void main() {
          vP = position.xy; vCol = iCol;
          vec4 c = projectionMatrix * viewMatrix * vec4(iPos, 1.0);
          // A fixed size on screen, however far away.
          c.xy += position.xy * uSize * vec2(1.0 / uAspect, 1.0) * c.w;
          gl_Position = c;
        }`,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
    this.scene.add(this.mesh);
    this.n = keep;
    if (oldPos) { this.pos.array.set(oldPos.subarray(0, keep * 3)); this.col.array.set(oldCol.subarray(0, keep * 4)); }
  }

  /** Start a frame: how far back the camera is decides whether icons show at all. */
  begin(dist, aspect) {
    this.n = 0;
    const o = smoothstep(FADE_FROM, FADE_TO, dist);
    this.material.uniforms.uOpacity.value = o;
    this.material.uniforms.uAspect.value = aspect;
    this.on = o > 0.01;
    this.mesh.visible = this.on;
  }

  push(x, y, z, color, shape) {
    if (!this.on) return;
    if (this.n >= this.cap) this.alloc(this.cap * 2);
    const i = this.n++;
    this.pos.setXYZ(i, x, y, z);
    this.col.setXYZW(i, color.r, color.g, color.b, shape);
  }

  end() {
    this.mesh.geometry.instanceCount = this.n;
    this.pos.needsUpdate = true;
    this.col.needsUpdate = true;
  }

  /**
   * The same icon over a unit the crowd draws (crowd.js), carried along the unit's path by the graphics
   * card. One per unit model: its shape and the model's height. `uniforms` are the crowd's.
   */
  crowdMaterial(uniforms, shape, height) {
    const { uSize, uAspect, uOpacity } = this.material.uniforms;
    return new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uSize, uAspect, uOpacity, uKind: { value: new THREE.Vector2(shape, height) } },
      vertexShader: `
        ${CROWD_DECL}
        uniform float uSize; uniform float uAspect; uniform vec2 uKind;
        varying vec2 vP; varying vec4 vCol;
        void main() {
          ${CROWD_PATH}
          vP = position.xy; vCol = vec4(cTeam.rgb, uKind.x);
          vec4 c = projectionMatrix * viewMatrix * vec4(cAt.x, cGround + uKind.y * cSize + 0.3, cAt.y, 1.0);
          c.xy += position.xy * uSize * vec2(1.0 / uAspect, 1.0) * c.w * step(0.0001, cSize);
          gl_Position = c;
        }`,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    });
  }

  dispose() { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.material.dispose(); }
}
