// 3D match view: where the director ("Follow the brawl") points the camera. Every part of the field gets
// a score for what there is to see in it: units fighting right now count most, an army on the march a
// good deal less, workers at work hardly at all. Explosions make a fight worth more, and on their own are
// worth a short look that fades: they mark where something just died, and a camera that follows them
// films smoke and scorch marks while the fight moves on.

const CELL = 4;          // tiles: units are counted in squares this size, and a scene is a 3 x 3 block of them
const BLAST_MS = 4000;   // how long an explosion counts
const BLAST_ALONE = 12;  // a fresh big explosion with nobody near it: worth about a four-unit fight, fading
const STAY = 1.3;        // the scene on camera is worth this much more than its score: no flicking between equals
const URGENT = 3;        // a scene elsewhere worth this many times the one on camera is worth cutting to early

/** What a unit is worth on screen. */
const weightOf = (u) => (u.activity === 'Attacking' ? 6 : u.type === 'Worker' ? 0.25 : u.type === 'Scout' ? 0.75 : 1.5);
const cellOf = (v) => Math.floor(v / CELL);
const keyOf = (cx, cy) => cx * 4096 + cy;

/**
 * The spot to film: { x, z, size, urgent, held } in world units, or null when there is nothing to see.
 * size: about how many units are the shot's subject. When the best spot isn't the scene at `near`: held
 * is where that scene is now ({ x, z, size }, null if it's over), for a camera that stays with it a
 * while longer, and urgent says the new spot is far more to look at, so worth leaving early. units: the
 * frame's units. blasts: recent explosions [{ x, z, t, size }] (t: when, on the same clock as now).
 * near: { x, z }, the scene on camera now, if any.
 */
export function directorSpot(units, blasts, now, near = null) {
  const cells = new Map();   // key -> { cx, cy, w, heat, units }
  const cellAt = (cx, cy) => {
    const key = keyOf(cx, cy);
    let cell = cells.get(key);
    if (!cell) cells.set(key, cell = { cx, cy, w: 0, heat: 0, units: [], blast: null });
    return cell;
  };
  for (const u of units) {
    const cell = cellAt(cellOf(u.x), cellOf(u.y));
    cell.w += weightOf(u);
    cell.units.push(u);
  }
  for (const b of blasts) {
    if (now - b.t >= BLAST_MS) continue;
    const cell = cellAt(cellOf(b.x), cellOf(b.z));
    cell.heat += (1 - (now - b.t) / BLAST_MS) * (b.size ?? 6) / 6;
    cell.blast = b;
  }
  if (!cells.size) return null;

  const nx = near ? cellOf(near.x) : null, ny = near ? cellOf(near.z) : null;
  let best = null, bestScore = -1, bestOnCamera = false, here = 0, hereCell = null;
  for (const c of [...cells.values()]) {
    let w = 0, heat = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const o = cells.get(keyOf(c.cx + dx, c.cy + dy));
        if (o) { w += o.w; heat += o.heat; }
      }
    }
    // A fight with things blowing up in it beats a quieter one of the same size, up to twice over.
    const score = w * (1 + Math.min(1, heat * 0.25)) + heat * BLAST_ALONE / 2;
    const onCamera = near && Math.abs(c.cx - nx) <= 1 && Math.abs(c.cy - ny) <= 1;
    if (onCamera && score > here) { here = score; hereCell = c; }
    const held = onCamera ? score * STAY : score;
    if (held > bestScore) { bestScore = held; best = c; bestOnCamera = onCamera; }
  }

  const urgent = !!near && !bestOnCamera && bestScore > here * URGENT;
  return { ...shot(cells, best), urgent, held: bestOnCamera || !hereCell ? null : shot(cells, hereCell) };
}

/**
 * The shot of a 3 x 3 block: its subject is the units that count most in it (the fighters of a fight, the
 * soldiers of an army), not the workers who happen to be near; with nobody left, the last thing to blow up.
 */
function shot(cells, at) {
  const group = [];
  let blast = null;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const o = cells.get(keyOf(at.cx + dx, at.cy + dy));
      if (!o) continue;
      group.push(...o.units);
      if (o.blast && (!blast || o.blast.t > blast.t)) blast = o.blast;
    }
  }
  if (!group.length) return { x: blast.x, z: blast.z, size: blast.size ?? 6 };
  const top = group.reduce((t, u) => Math.max(t, weightOf(u)), 0);
  const stars = group.filter((u) => weightOf(u) >= top / 2);
  return {
    x: stars.reduce((t, u) => t + u.x, 0) / stars.length + 0.5,
    z: stars.reduce((t, u) => t + u.y, 0) / stars.length + 0.5,
    size: Math.max(4, stars.length),
  };
}
