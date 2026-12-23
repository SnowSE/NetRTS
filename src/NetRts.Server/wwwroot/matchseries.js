// Score and army over a match, a sample every few ticks: what the graphs draw (matchgraph.js). The server
// keeps the same series as a match runs (ReplayFrameRecorder), so a replay has the whole match from its
// manifest and someone joining a live match gets what they missed. A match recorded before the server
// kept it is read ahead from its chunks instead, a few frames from each.
import { totalOf } from './util.js';
import { loadFrames } from './framechunks.js';

export const METRICS = {
  score: { name: 'Score', of: (sample, slot) => sample.score[slot] ?? 0 },
  army: { name: 'Army', of: (sample, slot) => sample.army[slot] ?? 0 },
};

/** step: ticks between samples. */
export function matchSeries(step = 5) {
  const samples = new Map();   // bucket -> { tick, score: [by slot], army: [by slot] }
  const slots = new Set();
  let sorted = null;
  return {
    step,
    version: 0,
    /** Whether tick's sample is still missing. */
    wants(tick) { return !samples.has(Math.floor(tick / step)); },
    /** Takes a frame (a spectator state) if its sample is missing, or to replace it; army is every unit that isn't a worker. */
    add(frame, replace = false) {
      const bucket = Math.floor(frame.tick / step);
      if ((samples.has(bucket) && !replace) || !frame.players?.length) return false;
      const score = [], army = [];
      for (const p of frame.players) { score[p.slot] = totalOf(p.score); army[p.slot] = 0; slots.add(p.slot); }
      for (const u of frame.units || []) if (u.type !== 'Worker') army[u.owner] = (army[u.owner] ?? 0) + 1;
      samples.set(bucket, { tick: frame.tick, score, army });
      sorted = null;
      this.version++;
      return true;
    },
    /**
     * Takes the server's own series ({ ticks, score, army }: a finished match's manifest carries it, a
     * running match gives it from /series): every sample this one's step wants, and the last tick's.
     */
    fill(dto) {
      const n = dto?.ticks?.length ?? 0;
      for (let i = 0; i < n; i++) {
        const t = dto.ticks[i], bucket = Math.floor(t / step);
        if (samples.has(bucket) && i < n - 1) continue;
        const score = dto.score[i] || [], army = dto.army[i] || [];
        for (let slot = 0; slot < score.length; slot++) slots.add(slot);
        samples.set(bucket, { tick: t, score, army });
      }
      if (n) { sorted = null; this.version++; }
    },
    /** The samples, oldest first. */
    list() { return (sorted ??= [...samples.values()].sort((a, b) => a.tick - b.tick)); },
    slots() { return [...slots].sort((a, b) => a - b); },
    /** The tick slot went ahead on score and stayed there to the end, or null if it led all along (or never). */
    leadFor(slot) {
      const list = this.list();
      let at = null;
      for (let i = list.length - 1; i >= 0; i--) {
        const s = list[i];
        if (s.score.some((v, other) => other !== slot && v > (s.score[slot] ?? 0))) return at;
        at = i === 0 ? null : s.tick;
      }
      return at;
    },
  };
}

/** The sample step for a replay of this length: about 150 to 250 points across the graph. */
export const replayStep = (last) => Math.max(5, Math.ceil(last / 240 / 5) * 5);

/** An idle moment: resolves with a function saying how many milliseconds of it are left. */
const idle = () => new Promise((done) => {
  if ('requestIdleCallback' in window) requestIdleCallback((deadline) => done(() => deadline.timeRemaining()), { timeout: 120 });
  else setTimeout(() => { const until = performance.now() + 6; done(() => until - performance.now()); }, 30);
});
const ROOM = 3;   // ms an idle moment must still have for one more frame to be parsed in it

/**
 * Fills series from a replay's chunks, one at a time and only while the browser has nothing better to do:
 * only the frames wanted are parsed, as many as an idle moment has room for (always one: a busy page still
 * gets its graph, eight frames a second). onChunk is called after each chunk. Stops when scope (the
 * page's mountScope) ends. The chunks never change, so the replay's own fetch of the same chunk comes from
 * the browser's cache.
 */
export async function sampleReplay(series, matchId, manifest, { scope, onChunk = null }) {
  const { lastTick: last, chunkTicks, chunkCount } = manifest;
  for (let i = 0; i < chunkCount && scope.alive; i++) {
    const first = i * chunkTicks, want = [];
    for (let t = Math.ceil(first / series.step) * series.step; t < first + chunkTicks && t <= last; t += series.step) {
      if (series.wants(t)) want.push(t - first);
    }
    if (last >= first && last < first + chunkTicks && want[want.length - 1] !== last - first) want.push(last - first);
    if (!want.length) continue;
    let left = await idle();
    try {
      const chunk = await scope.wait(loadFrames(matchId, i));   // fetched and cut into lines off this thread
      for (const k of want) {
        if (left() < ROOM) left = await idle();
        if (!scope.alive) return;
        try {
          const frame = chunk.frame(k);
          if (frame) series.add(frame, frame.tick === last);   // the final frame counts, whatever the step
        } catch { /* a torn line: skip it */ }
      }
    } catch { return; }
    onChunk?.();
  }
}
