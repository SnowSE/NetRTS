// A finished match's recorded frames, fetched off the page's own thread.
//
// A chunk is a hundred frames: late in a 16-player match, 13 MB of JSON. Read on the page's thread
// (fetch().text(), then JSON.parse of all hundred) each arriving chunk stopped the picture for 70 to 250 ms,
// most of it the browser handing the body over, which no idle callback can break up. So a worker (this
// same file, started below) fetches the chunk and passes its bytes back without copying them, and a frame
// is parsed when it is wanted: about a millisecond, and a chunk held costs its 13 MB, not a hundred parsed
// frames.
//
// The chunks never change and are kept by the browser, so two readers of one chunk (the replay and its
// graphs) download it once.

/** Where each line of an NDJSON body ends (the offset of its newline, or of the end). Blank lines are left out. */
function cut(bytes) {
  const ends = [], starts = [];
  for (let from = 0; from < bytes.length;) {
    const nl = bytes.indexOf(10, from), to = nl < 0 ? bytes.length : nl;
    if (to > from) { starts.push(from); ends.push(to); }
    from = to + 1;
  }
  return { starts: Int32Array.from(starts), ends: Int32Array.from(ends) };
}

async function fetchCut(url) {
  const reply = await fetch(url);
  if (!reply.ok) throw new Error(`HTTP ${reply.status}`);
  const buffer = await reply.arrayBuffer();
  return { buffer, ...cut(new Uint8Array(buffer)) };
}

if (typeof document === 'undefined') {
  // The worker's side: fetch, find the lines, hand the bytes over.
  self.onmessage = async ({ data: { id, url } }) => {
    try {
      const { buffer, starts, ends } = await fetchCut(url);
      self.postMessage({ id, buffer, starts, ends }, [buffer, starts.buffer, ends.buffer]);
    } catch (e) {
      self.postMessage({ id, error: e?.message || String(e) });
    }
  };
}

let worker = null;       // started with the first chunk asked for; false once it has failed to start
let asked = 0;
const waiting = new Map();   // request id → { url, done, fail }

function start() {
  try {
    worker = new Worker(import.meta.url, { type: 'module' });
  } catch {
    worker = false;
    return;
  }
  worker.onmessage = ({ data }) => {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) w?.fail(new Error(data.error)); else w?.done(data);
  };
  // The worker couldn't start (an old browser without module workers, say): the page's thread does it.
  worker.onerror = () => {
    worker.terminate();
    worker = false;
    for (const w of waiting.values()) fetchCut(w.url).then(w.done, w.fail);
    waiting.clear();
  };
}

const decoder = new TextDecoder();

/**
 * Chunk i of matchId's frames: { count, frame(k) }, where frame(k) parses the k-th frame of the chunk each
 * time it is asked (keep what it returns if it's wanted twice). Rejects when the chunk can't be fetched.
 */
export async function loadFrames(matchId, i) {
  const url = `/api/v1/matches/${matchId}/frames/${i}`;
  if (worker === null) start();
  const { buffer, starts, ends } = await (worker
    ? new Promise((done, fail) => { const id = ++asked; waiting.set(id, { url, done, fail }); worker.postMessage({ id, url }); })
    : fetchCut(url));
  const bytes = new Uint8Array(buffer);
  return {
    count: ends.length,
    frame: (k) => (k >= 0 && k < ends.length ? JSON.parse(decoder.decode(bytes.subarray(starts[k], ends[k]))) : undefined),
  };
}
