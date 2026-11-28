// 3D match view: the words floating over the field. Player names over their headquarters, the small tags
// saying what a building is working on, and the names of landmarks; and the tidying that keeps them
// readable: a label behind a hill or under a more important one is faded out rather than piled on top.
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { hqName, unitName, upgradeName } from '../lore.js';
import { teamOf } from './team.js';

/** Player names float over their headquarters. */
export function updateNameTags(view) {
  const names = view.names();
  const want = new Map();
  for (const b of view.state?.buildings || []) {
    if (b.type !== 'CommandCenter' || want.has(b.owner)) continue;
    want.set(b.owner, b);
  }
  for (const [slot, obj] of view.labelObjs) {
    if (!want.has(slot)) { obj.removeFromParent(); view.labelObjs.delete(slot); }
  }
  for (const [slot, b] of want) {
    let obj = view.labelObjs.get(slot);
    if (!obj) {
      const el = document.createElement('div');
      el.className = 'map3d-label';
      el.style.setProperty('--pc', `#${teamOf(slot).getHexString(THREE.SRGBColorSpace)}`);
      obj = new CSS2DObject(el);
      view.scene.add(obj);
      view.labelObjs.set(slot, obj);
    }
    const who = names.get(slot) ?? `Player ${slot + 1}`;
    const where = view.badger ? hqName(slot) : '';
    if (obj.element.dataset.text !== who + where) {
      obj.element.dataset.text = who + where;
      obj.element.replaceChildren(document.createTextNode(who));
      if (where) {
        const sub = document.createElement('small');
        sub.textContent = where;
        obj.element.append(sub);
      }
    }
    const x = b.x + 0.5, z = b.y + 0.5;
    obj.position.set(x, view.terrain.heightAt(x, z) + view.models.building('CommandCenter', slot).height * view.buildingScale + 0.45, z);
  }
}

/**
 * What a building is working on, as a small see-through tag over it: the unit it's training (or the
 * class it's taking, the upgrade it's researching) with a thin progress bar, "+2" when more are
 * queued. Kept quiet on purpose, and hidden when zoomed far out. In a player's own view (vision set)
 * only their buildings show it; a spectator sees everyone's.
 */
export function updateWorkTags(view) {
  if (!view.workObjs || !view.terrain) return;
  const want = new Map();
  for (const b of view.state?.buildings || []) {
    if (!b.completed || (view.vision != null && b.owner !== view.vision)) continue;
    const q = b.production?.[0];
    const job = q ? { label: unitName(q.unitType), pct: q.percent, more: b.production.length - 1 }
      : b.research ? { label: upgradeName(b.research.upgrade), pct: b.research.percent, more: 0 } : null;
    if (job) want.set(b.id, { b, job });
  }
  for (const [id, obj] of view.workObjs) {
    if (!want.has(id)) { obj.removeFromParent(); view.workObjs.delete(id); }
  }
  for (const [id, { b, job }] of want) {
    let obj = view.workObjs.get(id);
    if (!obj) {
      const el = document.createElement('div');
      el.className = `map3d-work${b.type === 'CommandCenter' ? ' under-name' : ''}`;
      el.style.setProperty('--pc', `#${teamOf(b.owner).getHexString(THREE.SRGBColorSpace)}`);
      el.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span');
      text.className = 'map3d-work-text';
      const bar = document.createElement('span');
      bar.className = 'map3d-work-bar';
      bar.append(document.createElement('span'));
      el.append(text, bar);
      obj = new CSS2DObject(el);
      view.scene.add(obj);
      view.workObjs.set(id, obj);
    }
    const text = job.more > 0 ? `${job.label} +${job.more}` : job.label;
    const [t, bar] = obj.element.children;
    if (t.textContent !== text) t.textContent = text;
    bar.firstChild.style.width = `${Math.max(0, Math.min(100, job.pct))}%`;
    const x = b.x + 0.5, z = b.y + 0.5;
    // Over the roof; an HQ's sits under the player's name, which floats a little higher.
    const top = view.models.building(b.type, b.owner).height * view.buildingScale;
    obj.position.set(x, view.terrain.heightAt(x, z) + top + (b.type === 'CommandCenter' ? 0.45 : 0.2), z);
  }
}

/** A landmark's name, and what and where it is, on a small card (shown when the camera is near). */
export function landmarkTag({ site, pos }) {
  const el = document.createElement('div');
  el.className = 'map3d-landmark map3d-hidden';
  const name = document.createElement('b');
  name.textContent = site.name;
  const place = document.createElement('small');
  place.textContent = site.place;
  el.append(name, place);
  const obj = new CSS2DObject(el);
  obj.position.copy(pos);
  return obj;
}

const at = new THREE.Vector3(), pt = new THREE.Vector3();

/** Whether the land rises between the camera and p (a label behind a plateau or a mountain). */
function behindLand(terrain, from, p) {
  for (let k = 1; k <= 12; k++) {
    pt.lerpVectors(p, from, k / 14);
    if (terrain.heightAt(pt.x, pt.z) > pt.y) return true;
  }
  return false;
}

/** A label's size on screen, measured once per text. */
function sizeOf(el) {
  const key = el.textContent;
  if (el._sizeKey !== key) { el._sizeKey = key; el._w = el.offsetWidth; el._h = el.offsetHeight; }
  return [el._w, el._h];
}

/**
 * A few times a second: fade out labels the land hides, landmark names beyond `reach`, and any label
 * that would overlap a more important one (player names, then work tags, then landmarks; nearer first).
 * w, h: the view's size in CSS pixels.
 */
export function declutter(view, w, h, reach = 34) {
  const cam = view.camera, from = cam.position;
  const items = [];
  const add = (obj, rank, dy = 0) => {
    at.copy(obj.position).project(cam);
    if (at.z > 1) return;   // behind the camera: the renderer hides it anyway
    const dist = from.distanceTo(obj.position);
    const hidden = (rank === 1 && dist > reach) || behindLand(view.terrain, from, obj.position);
    const [ew, eh] = sizeOf(obj.element);
    const x = (at.x + 1) / 2 * w, y = (1 - at.y) / 2 * h + dy;
    items.push({ obj, rank, dist, hidden, r: [x - ew / 2 - 3, y - eh / 2 - 3, x + ew / 2 + 3, y + eh / 2 + 3] });
  };
  for (const o of view.labelObjs?.values() || []) add(o, 3);
  for (const o of view.workObjs?.values() || []) add(o, 2, o.element.classList.contains('under-name') ? 46 : 0);
  for (const o of view.landmarkLabels || []) add(o, 1);
  // Close to a landmark, its card matters more than the tags on the battlefield behind it.
  for (const it of items) if (it.rank === 1 && it.dist < 16) it.rank = 4;
  items.sort((a, b) => b.rank - a.rank || a.dist - b.dist);
  const shown = [];
  for (const it of items) {
    if (!it.hidden) {
      const [x0, y0, x1, y1] = it.r;
      it.hidden = shown.some((r) => x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]);
      if (!it.hidden) shown.push(it.r);
    }
    if (it.obj.element.classList.contains('map3d-hidden') !== it.hidden) it.obj.element.classList.toggle('map3d-hidden', it.hidden);
  }
}
