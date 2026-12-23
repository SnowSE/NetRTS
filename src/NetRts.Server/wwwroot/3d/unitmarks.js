// 3D match view: the flat marks drawn with units and buildings: the team ring on the ground under each
// unit (and under a shell's target), and the health bar over whatever is hurt. One instance each, filled
// afresh every frame, and both grow with the armies: a big brawl passes a thousand units.
import * as THREE from 'three';
import { CROWD_DECL, CROWD_PATH } from './material.js';

const START = 1024;

/** A copy of a typed array with room for `length` items, keeping what was in it. */
function grown(array, length) {
  const next = new array.constructor(length);
  next.set(array);
  return next;
}

/** Team rings: begin(), add() one per unit, end(); a later add() and end() in the same frame appends. */
export class TeamRings {
  constructor(scene) {
    this.scene = scene;
    this.geo = new THREE.RingGeometry(0.15, 0.2, 24).rotateX(-Math.PI / 2);
    this.mat = new THREE.MeshBasicMaterial({
      transparent: true, opacity: 0.8, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, toneMapped: false,
    });
    this.n = 0;
    this.alloc(START);
  }

  alloc(cap) {
    const old = this.mesh;
    const mesh = new THREE.InstancedMesh(this.geo, this.mat, cap);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    if (old) {
      mesh.instanceMatrix.array.set(old.instanceMatrix.array);
      mesh.instanceColor.array.set(old.instanceColor.array);
      this.scene.remove(old);
      old.dispose();
    }
    mesh.frustumCulled = false;
    mesh.count = this.n;
    mesh.renderOrder = 1;
    this.scene.add(mesh);
    this.mesh = mesh;
    this.cap = cap;
  }

  begin() { this.n = 0; }

  add(matrix, color) {
    if (this.n >= this.cap) this.alloc(this.cap * 2);
    this.mesh.setMatrixAt(this.n, matrix);
    this.mesh.setColorAt(this.n, color);
    this.n++;
  }

  end() {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor.needsUpdate = true;
  }

  /**
   * The same ring under a unit the crowd draws (crowd.js): the graphics card walks it along the unit's
   * path, so nothing is placed here for it. `uniforms` are the crowd's.
   */
  crowdMaterial(uniforms) {
    return new THREE.ShaderMaterial({
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...uniforms },
      vertexShader: `
        #include <common>
        #include <fog_pars_vertex>
        ${CROWD_DECL}
        varying vec3 vCol;
        void main() {
          ${CROWD_PATH}
          vCol = cTeam.rgb;
          vec4 mvPosition = viewMatrix * vec4(cAt.x + position.x * cSize, cGround + 0.02, cAt.y + position.z * cSize, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: `
        #include <common>
        #include <fog_pars_fragment>
        varying vec3 vCol;
        void main() {
          gl_FragColor = vec4(vCol, ${this.mat.opacity.toFixed(2)});
          #include <fog_fragment>
        }`,
      fog: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, toneMapped: false,
    });
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geo.dispose();
    this.mat.dispose();
  }
}

/** Health bars: camera-facing quads, one instance per damaged unit or building. */
export class HealthBars {
  constructor(scene) {
    this.scene = scene;
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({
      vertexShader: `
        attribute vec3 iPos; attribute vec3 iData;
        varying vec2 vUv; varying vec3 vData;
        void main() {
          vUv = uv; vData = iData;
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          vec3 p = iPos + right * position.x * iData.y + up * position.y * 0.045;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `
        varying vec2 vUv; varying vec3 vData;
        void main() {
          float px = 0.06;
          vec2 e = min(vUv, 1.0 - vUv);
          if (e.y < 0.18 || e.x < px * 0.12) { gl_FragColor = vec4(0.05, 0.06, 0.07, 0.85 * vData.z); return; }
          float f = vData.x;
          vec3 good = vec3(0.37, 0.86, 0.55), mid = vec3(1.0, 0.8, 0.25), bad = vec3(1.0, 0.3, 0.25);
          vec3 c = f > 0.5 ? mix(mid, good, (f - 0.5) * 2.0) : mix(bad, mid, f * 2.0);
          gl_FragColor = vUv.x <= f ? vec4(c * 1.4, vData.z) : vec4(0.12, 0.13, 0.15, 0.7 * vData.z);
        }`,
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.n = 0;
    this.alloc(START);
    scene.add(this.mesh);
  }

  alloc(cap) {
    const geo = this.mesh.geometry;
    const attribute = (old) => new THREE.InstancedBufferAttribute(old ? grown(old.array, cap * 3) : new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.pos = attribute(this.pos);
    this.data = attribute(this.data);   // fraction, width, opacity
    if (this.cap) geo.dispose();        // the smaller buffers on the graphics card; the new ones upload with the next frame
    geo.setAttribute('iPos', this.pos);
    geo.setAttribute('iData', this.data);
    this.cap = cap;
  }

  begin() { this.n = 0; }

  /** A bar at (x, y, z): how full (0-1), how wide, how opaque. */
  add(x, y, z, fraction, width, opacity) {
    if (this.n >= this.cap) this.alloc(this.cap * 2);
    this.pos.setXYZ(this.n, x, y, z);
    this.data.setXYZ(this.n, fraction, width, opacity);
    this.n++;
  }

  end() {
    this.mesh.geometry.instanceCount = this.n;
    this.pos.needsUpdate = true;
    this.data.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
