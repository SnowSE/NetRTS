// 3D match view: where units stand. The simulation keeps units on tiles, and any number can share one; drawn
// on the tile they would be a single overlapping clump. So each tick every unit gets a place of its own
// near its tile: units push apart like a crowd, lean back toward their tile, keep off cliffs and buildings,
// and start from the place they had last tick, so an army holds its shape as it marches and a unit standing
// still stays still. It only changes the picture: the match is played on the tiles.

const CELL = 0.75;        // tiles: the squares units are sorted into to find their neighbors (wider than any two units)
const PULL = 0.03;        // how much of its way back to its tile a unit leans each pass
const SETTLED = 0.02;     // tiles: a place that moved less than this since last tick hasn't moved
const PASSES = 4, PASSES_FRESH = 14;   // each tick; and when there is no last tick to start from
const GOLDEN = 2.399963;  // radians: newcomers to a crowded tile fan out on a sunflower spiral
const FAN = 0.17;         // tiles: the spiral's spacing, which leaves newcomers about a unit apart
const NEARBY = 0.1;       // tiles: closer than this to touching, two units are in each other's company

/** How far from its tile's center a unit may stand when n share the tile: a crowd needs the room. */
const reachOf = (n) => Math.min(3.2, 0.3 + 0.18 * Math.sqrt(n - 1));

/** Is (x, z) somewhere unit u may not stand? Its own tile is where the match says it is, so that one is fine. */
function offLimits(u, x, z, blocked) {
  const tx = Math.floor(x), tz = Math.floor(z);
  return !(tx === u.x && tz === u.y) && blocked(tx, tz);
}

export class Formation {
  constructor() {
    this.offsets = new Map();   // unit id -> [dx, dz] from its tile's center, as of last tick
    this.size = 0;
  }

  /** Arrays for n units, kept between ticks. */
  room(n) {
    if (this.ax && n <= this.size) return;
    this.size = Math.max(256, n * 2);
    for (const k of ['ax', 'az', 'px', 'pz', 'r', 'reach']) this[k] = new Float32Array(this.size);
    for (const k of ['cell', 'next', 'order', 'ids', 'act']) this[k] = new Int32Array(this.size);
    this.busy = new Uint8Array(this.size);
  }

  /**
   * Places for a tick's units, in world units: { x, z }, arrays in the order of `units`, good until the
   * next call. radiusOf(u): the room a unit takes (tiles); blocked(x, z): a tile nothing may stand on (a
   * cliff, a building); fresh: there is no last tick to start from (a replay was scrubbed), so settle
   * from scratch.
   */
  place(units, { radiusOf, blocked, fresh = false }) {
    const n = units.length;
    if (fresh) this.offsets.clear();
    this.room(n);
    const { ax, az, px, pz, r, reach, cell, next, order, ids } = this;
    // Always in the same order, whatever order the frame lists them in: the same crowd settles the same way.
    // (Frames list them by id as a rule, and then there is nothing to sort.)
    let sorted = true, x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const u = units[i];
      order[i] = i; ids[i] = u.id;
      if (i && ids[i] < ids[i - 1]) sorted = false;
      if (u.x < x0) x0 = u.x; if (u.x > x1) x1 = u.x;
      if (u.y < z0) z0 = u.y; if (u.y > z1) z1 = u.y;
    }
    if (!sorted) order.subarray(0, n).sort((a, b) => ids[a] - ids[b]);
    // How many stand on each tile, and how many newcomers have been placed on it so far.
    const wide = x1 - x0 + 1, tiles = n ? wide * (z1 - z0 + 1) : 0;
    if (!this.crowd || this.crowd.length < tiles) { this.crowd = new Uint16Array(tiles); this.arrived = new Uint16Array(tiles); }
    const crowd = this.crowd.fill(0, 0, tiles), arrived = this.arrived.fill(0, 0, tiles);
    for (let i = 0; i < n; i++) crowd[(units[i].y - z0) * wide + units[i].x - x0]++;
    for (let o = 0; o < n; o++) {
      const i = order[o], u = units[i], tile = (u.y - z0) * wide + u.x - x0, here = crowd[tile];
      ax[i] = u.x + 0.5; az[i] = u.y + 0.5;
      r[i] = radiusOf(u);
      reach[i] = reachOf(here);
      const off = this.offsets.get(u.id);
      if (off) { px[i] = ax[i] + off[0]; pz[i] = az[i] + off[1]; }
      else if (here === 1) { px[i] = ax[i]; pz[i] = az[i]; }
      else {
        const k = arrived[tile]++;
        const d = FAN * Math.sqrt(k), a = k * GOLDEN + ((u.y * 4096 + u.x) % 7);
        px[i] = ax[i] + Math.cos(a) * d; pz[i] = az[i] + Math.sin(a) * d;
      }
    }
    // The squares cover every tile a unit could reach.
    x0 -= 4; z0 -= 4;
    const cols = Math.ceil((x1 + 5 - x0) / CELL) + 1, rows = Math.ceil((z1 + 5 - z0) / CELL) + 1;
    if (n && (!this.heads || this.heads.length < cols * rows)) this.heads = new Int32Array(cols * rows);
    const heads = this.heads;

    // The first pass looks at everyone and finds who has company; the rest are for them alone. Most of a
    // match's units are on their own somewhere, and they stay where they are.
    let list = order, m = n;
    const busy = this.busy.fill(0, 0, n);
    for (let pass = fresh ? PASSES_FRESH : PASSES; pass > 0 && m > 1; pass--) {
      // Lean back toward the tile, and never further from it than the crowd there needs.
      for (let o = 0; o < m; o++) {
        const i = list[o];
        let dx = (px[i] - ax[i]) * (1 - PULL), dz = (pz[i] - az[i]) * (1 - PULL);
        const d2 = dx * dx + dz * dz;
        if (d2 > reach[i] * reach[i]) { const k = reach[i] / Math.sqrt(d2); dx *= k; dz *= k; }
        px[i] = ax[i] + dx; pz[i] = az[i] + dz;
        // Off the cliffs and out of the buildings as it goes, so the crowd spreads over the open side instead.
        if (d2 > 0.2 && offLimits(units[i], px[i], pz[i], blocked)) { px[i] = (px[i] + ax[i]) / 2; pz[i] = (pz[i] + az[i]) / 2; }
      }
      // Sort into squares (each a chain of units, lowest id first), then step apart from whoever is too close.
      heads.fill(-1, 0, cols * rows);
      for (let o = m - 1; o >= 0; o--) {
        const i = list[o], c = Math.floor((px[i] - x0) / CELL) * rows + Math.floor((pz[i] - z0) / CELL);
        cell[i] = c; next[i] = heads[c]; heads[c] = i;
      }
      for (let o = 0; o < m; o++) {
        const i = list[o], c = cell[i], id = ids[i];
        for (let ex = -1; ex <= 1; ex++) {
          for (let ez = -1; ez <= 1; ez++) {
            for (let j = heads[c + ex * rows + ez]; j >= 0; j = next[j]) {
              if (ids[j] <= id) continue;
              let dx = px[j] - px[i], dz = pz[j] - pz[i];
              const gap = r[i] + r[j], d2 = dx * dx + dz * dz;
              if (d2 >= (gap + NEARBY) * (gap + NEARBY)) continue;
              busy[i] = busy[j] = 1;
              if (d2 >= gap * gap) continue;
              let d = Math.sqrt(d2);
              if (d < 1e-4) { const a = (id * 0.618 + ids[j] * 0.382) * 6.283; dx = Math.cos(a); dz = Math.sin(a); d = 1; }
              const push = (gap - d) / 2 / d;
              px[i] -= dx * push; pz[i] -= dz * push;
              px[j] += dx * push; pz[j] += dz * push;
            }
          }
        }
      }
      if (list === order) {
        list = this.act; m = 0;
        for (let o = 0; o < n; o++) if (busy[order[o]]) list[m++] = order[o];
      }
    }

    for (let i = 0; i < n; i++) {
      const u = units[i];
      // Not on a cliff or inside a building, whatever the pushing did.
      for (let back = 0; back < 4 && offLimits(u, px[i], pz[i], blocked); back++) {
        px[i] = back === 3 ? ax[i] : (px[i] + ax[i]) / 2;
        pz[i] = back === 3 ? az[i] : (pz[i] + az[i]) / 2;
      }
      const dx = px[i] - ax[i], dz = pz[i] - az[i];
      const was = this.offsets.get(u.id);
      if (!was) this.offsets.set(u.id, [dx, dz]);
      else if (Math.abs(was[0] - dx) < SETTLED && Math.abs(was[1] - dz) < SETTLED) { px[i] = ax[i] + was[0]; pz[i] = az[i] + was[1]; }
      else { was[0] = dx; was[1] = dz; }
      was ? (was.tick = this.tick) : (this.offsets.get(u.id).tick = this.tick);
    }
    if (this.offsets.size > n) for (const [id, off] of this.offsets) if (off.tick !== this.tick) this.offsets.delete(id);
    this.tick = (this.tick || 0) + 1;
    return { x: px, z: pz };
  }
}
