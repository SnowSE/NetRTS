// 3D match view: the instanced meshes units and buildings are drawn with.
import * as THREE from 'three';
import { NO_CUT } from './material.js';

/** An instanced mesh with the per-instance attributes the entity material reads, growing as needed. */
export class Instances {
  constructor(scene, geo, mat, depthMat, cap = 64) {
    this.scene = scene; this.geo = geo; this.mat = mat; this.depthMat = depthMat;
    this.alloc(cap);
  }
  alloc(cap) {
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.dispose(); }
    this.cap = cap;
    const geo = this.geo.clone();
    // A vertex shader has sixteen attribute slots and the models use most, so values share one: the color
    // with the hit flash (iTeam), the cut height with the damage (iCut).
    this.team = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.cut = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.walk = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.draw = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iTeam', this.team);
    geo.setAttribute('iCut', this.cut);
    geo.setAttribute('iWalk', this.walk);
    geo.setAttribute('iDraw', this.draw);
    this.mesh = new THREE.InstancedMesh(geo, this.mat, cap);
    this.mesh.customDepthMaterial = this.depthMat;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.scene.add(this.mesh);
    this.n = 0;
  }
  begin() { this.n = 0; }
  /**
   * hurt: how damaged a building looks, 0 (whole) to 1 (about to fall), or 1 to 2 for a ruin going cold;
   * tall: its model's height, which the damage is laid out against.
   */
  push(matrix, color, flash = 0, cut = NO_CUT, walk = null, draw = null, hurt = 0, tall = 0) {
    if (this.n >= this.cap) this.alloc(this.cap * 2);
    const i = this.n++;
    this.mesh.setMatrixAt(i, matrix);
    this.team.setXYZW(i, color.r, color.g, color.b, flash);
    this.cut.setXYZ(i, cut, hurt, tall);
    if (walk) this.walk.setXYZ(i, walk[0], walk[1], walk[2]);
    else this.walk.setXYZ(i, 0, 0, 0);
    this.draw.setXY(i, draw ? draw[0] : 0, draw ? draw[1] : 0);
  }
  end() {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.team.needsUpdate = true;
    this.cut.needsUpdate = true;
    this.walk.needsUpdate = true;
    this.draw.needsUpdate = true;
  }
  dispose() { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh.dispose(); }
}
