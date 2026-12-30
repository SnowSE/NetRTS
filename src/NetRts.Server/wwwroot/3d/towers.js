// 3D match view: guard tower fire (which shots: ../towershots.js), and the square of ground a tower can
// hit, shown for the tower under the cursor.
import * as THREE from 'three';
import { TOWER_RANGE } from '../towershots.js';
import { teamOf } from './team.js';

const AIM_UP = new THREE.Vector3(0, 0.25, 0);   // at the body, not the feet

/**
 * A tower shot (towerShotsOf): a fireball from the tower's battlements to the target where it stands at the
 * end of the tick, or where it fell if the shot killed it. Not when both ends are in the viewer's fog.
 * q: the view's "play this when the picture reaches the tick".
 */
export function drawTowerShot(view, t, q) {
  if (view.vision != null && t.owner !== view.vision && !view.visibleTo(t.x, t.y) && !view.visibleTo(t.fromX, t.fromY)) return;
  const a = view.units.get(t.targetId);
  const at = view.ground(a?.tx ?? t.x + 0.5, a?.tz ?? t.y + 0.5).add(AIM_UP);
  const top = view.ground(t.fromX + 0.5, t.fromY + 0.5)
    .add(new THREE.Vector3(0, view.models.building('GuardTower', t.owner).height * view.buildingScale - 0.1, 0));
  q(() => view.effects.bolt(top, at, Math.min(0.45, view.interval * 0.0007 + 0.1)));
}

/** The guard tower under the cursor: on the hovered tile, or whose tower is drawn under the cursor. */
export function towerUnder(view, clientX, clientY, tile) {
  const towers = (view.state?.buildings || []).filter((b) => b.type === 'GuardTower'
    && (view.vision == null || b.owner === view.vision || view.visibleTo(b.x, b.y)));
  const onTile = tile && towers.find((b) => b.x === tile.x && b.y === tile.y);
  if (onTile) return onTile;
  const r = view.renderer.domElement.getBoundingClientRect();
  const v = new THREE.Vector3();
  let best = null, bd = 28;
  for (const b of towers) {
    const h = view.models.building('GuardTower', b.owner).height * view.buildingScale;
    for (const up of [0.3, 0.65, 0.95]) {
      v.copy(view.ground(b.x + 0.5, b.y + 0.5)).setY(view.terrain.heightAt(b.x + 0.5, b.y + 0.5) + h * up).project(view.camera);
      if (v.z > 1) continue;
      const d = Math.hypot(r.left + (v.x + 1) / 2 * r.width - clientX, r.top + (1 - v.y) / 2 * r.height - clientY);
      if (d < bd) { bd = d; best = b; }
    }
  }
  return best;
}
/**
 * Outline what a guard tower can hit: a square, since its reach counts diagonal steps like straight
 * ones. Draped over the ground in the owner's color, faint, with a fainter wash inside.
 */
export function showTowerRange(view, b) {
  if (view.range?.id === (b?.id ?? null)) return;
  if (view.range) {
    view.scene.remove(view.range.group);
    view.range.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    view.range = null;
  }
  if (!b || !view.terrain) return;
  const x0 = Math.max(0, b.x - TOWER_RANGE), z0 = Math.max(0, b.y - TOWER_RANGE);
  const x1 = Math.min(view.map.width, b.x + TOWER_RANGE + 1), z1 = Math.min(view.map.height, b.y + TOWER_RANGE + 1);
  const lift = 0.05;
  const col = teamOf(b.owner);
  const group = new THREE.Group();

  // The wash: a grid of quads, four to a tile, following the ground.
  const nx = (x1 - x0) * 4, nz = (z1 - z0) * 4;
  const fill = new THREE.PlaneGeometry(x1 - x0, z1 - z0, nx, nz).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
  const fp = fill.attributes.position;
  for (let i = 0; i < fp.count; i++) fp.setY(i, view.terrain.heightAt(fp.getX(i), fp.getZ(i)) + lift);
  group.add(new THREE.Mesh(fill, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.07, depthWrite: false })));

  // The edge: a narrow ribbon around the square, inset so it sits inside the outermost tiles.
  const w = 0.07, pts = [];
  const side = (ax, az, bx, bz) => {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) * 4));
    for (let i = 0; i < n; i++) pts.push([ax + (bx - ax) * i / n, az + (bz - az) * i / n]);
  };
  side(x0, z0, x1, z0); side(x1, z0, x1, z1); side(x1, z1, x0, z1); side(x0, z1, x0, z0);
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const pos = [], idx = [];
  for (const [px, pz] of pts) {
    // Step the inner edge toward the center along both axes, so corners stay square.
    const ix = px + Math.sign(cx - px) * w, iz = pz + Math.sign(cz - pz) * w;
    pos.push(px, view.terrain.heightAt(px, pz) + lift + 0.01, pz, ix, view.terrain.heightAt(ix, iz) + lift + 0.01, iz);
  }
  for (let i = 0; i < pts.length; i++) {
    const a = i * 2, c = ((i + 1) % pts.length) * 2;
    idx.push(a, c, a + 1, a + 1, c, c + 1);
  }
  const edge = new THREE.BufferGeometry();
  edge.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  edge.setIndex(idx);
  group.add(new THREE.Mesh(edge, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })));

  group.children.forEach((m) => { m.renderOrder = 2; });
  view.scene.add(group);
  view.range = { id: b.id, group };
}
