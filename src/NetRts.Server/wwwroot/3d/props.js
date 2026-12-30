// 3D match view: the small things whimsy.js puts on the field: a mortarboard, a top hat, a parking
// ticket, a pizza box, a turkey, a fly, a lit screen and a "z". One instanced mesh for each, filled
// afresh every frame (begin, put..., end) like the unit layers, so nothing here remembers anything.
import * as THREE from 'three';
import { col, Builder, box, cyl, ball, cone } from './kit.js';

const MAX = 96;   // of any one thing at a time; more are left out

const MODELS = {
  /** A graduate's cap: the board, the skull cap under it and a gold tassel. Stands on the head. */
  cap(b) {
    const black = col('#16171c');
    b.add(cyl(0.05, 0.054, 0.035, 8), black, { at: [0, 0.0175, 0] })
      .add(box(0.135, 0.01, 0.135), black, { at: [0, 0.04, 0], rot: [0, Math.PI / 4, 0] })
      .add(box(0.01, 0.045, 0.01), col('#e8b730'), { at: [0.07, 0.02, 0.0] });
  },
  /** A top hat with a red band. */
  hat(b) {
    const black = col('#1b1b20');
    b.add(cyl(0.07, 0.07, 0.01, 12), black, { at: [0, 0.005, 0] })
      .add(cyl(0.043, 0.04, 0.085, 12), black, { at: [0, 0.052, 0] })
      .add(cyl(0.043, 0.043, 0.018, 12), col('#b3261e'), { at: [0, 0.02, 0] });
  },
  /** A ticket under a wiper: a pale slip with an orange band. Flat against whatever faces +z. */
  ticket(b) {
    b.add(box(0.05, 0.075, 0.004), col('#f6efc9'))
      .add(box(0.05, 0.016, 0.005), col('#f58025'), { at: [0, 0.022, 0] });
  },
  /** A pizza box left on the ground, with a slice's worth of red on the lid. */
  pizza(b) {
    b.add(box(0.16, 0.022, 0.16), col('#c9a56b'), { at: [0, 0.011, 0] })
      .add(cyl(0.045, 0.045, 0.004, 10), col('#b3261e'), { at: [0, 0.024, 0] });
  },
  /** A white turkey, facing +z: body, fanned tail, head and wattle. */
  turkey(b) {
    const white = col('#f4f1ea');
    b.add(ball(0.055, 0), white, { at: [0, 0.07, 0], scale: [1, 1, 1.3] })
      .add(cone(0.07, 0.02, 7), col('#dedacf'), { at: [0, 0.1, -0.075], rot: [Math.PI / 2 + 0.5, 0, 0] })
      .add(ball(0.022, 0), white, { at: [0, 0.125, 0.07] })
      .add(ball(0.014, 0), col('#c8302a'), { at: [0, 0.105, 0.085] });
  },
  fly(b) {
    b.add(new THREE.OctahedronGeometry(0.018), col('#15130f'));
  },
};

/** A bold "z", white with a dark edge, for the sleepers. */
function zTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.font = 'italic 900 56px Georgia, serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 7;
  g.strokeStyle = 'rgba(20, 24, 40, 0.85)';
  g.strokeText('z', 32, 30);
  g.fillStyle = '#ffffff';
  g.fillText('z', 32, 30);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YXZ');
const v = new THREE.Vector3(), sc = new THREE.Vector3(), tint = new THREE.Color();

export class Props {
  constructor(scene) {
    this.group = new THREE.Group();
    this.kinds = {};
    const solid = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.85, metalness: 0 });
    for (const [name, build] of Object.entries(MODELS)) {
      const b = new Builder();
      build(b);
      this.add(name, b.build(), solid);
    }
    // A screen's light through a window, and the sleepers' z: flat cards that give their own light.
    this.add('screen', new THREE.PlaneGeometry(0.16, 0.09), new THREE.MeshBasicMaterial({ toneMapped: false }));
    this.add('z', new THREE.PlaneGeometry(0.16, 0.16), new THREE.MeshBasicMaterial({ map: zTexture(), transparent: true, depthWrite: false }));
    scene.add(this.group);
  }

  add(name, geometry, material) {
    const mesh = new THREE.InstancedMesh(geometry, material, MAX);
    mesh.count = 0;
    mesh.frustumCulled = false;   // a handful of small things, anywhere on the field
    this.kinds[name] = mesh;
    this.group.add(mesh);
  }

  begin() { for (const mesh of Object.values(this.kinds)) mesh.count = 0; }

  /** One of a kind at (x, y, z), turned by yaw, s times its size; pitch and roll tip it. */
  put(kind, x, y, z, yaw = 0, s = 1, pitch = 0, roll = 0) {
    return this.place(kind, v.set(x, y, z), q.setFromEuler(e.set(pitch, yaw, roll)), s);
  }

  /** A flat card (the z) turned to the camera. */
  facing(kind, x, y, z, s, camera) { return this.place(kind, v.set(x, y, z), camera.quaternion, s); }

  place(kind, at, turn, s) {
    const mesh = this.kinds[kind];
    if (mesh.count >= MAX) return false;
    mesh.setMatrixAt(mesh.count++, m.compose(at, turn, sc.set(s, s, s)));
    return true;
  }

  /** The color of the last one put of a kind (how bright a screen is just now). */
  tint(kind, r, g, b) {
    const mesh = this.kinds[kind];
    if (mesh.count) mesh.setColorAt(mesh.count - 1, tint.setRGB(r, g, b));
  }

  end() {
    for (const mesh of Object.values(this.kinds)) {
      if (!mesh.count && !mesh.userData.drawn) continue;
      mesh.userData.drawn = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }
}
