// A match as it plays, for anything that draws it (the spectator page, the Block Bot cockpit): the map,
// then every tick's spectator frame from the server-sent-events stream, until the match ends.
import { api } from './util.js';

const FIRST_RETRY_MS = 2000;
const MAX_RETRY_MS = 30000;
const HIDDEN_GRACE_MS = 30000;

/**
 * Opens the feed for matchId. Callbacks (all optional):
 *   onMap(map)     the map, fetched first when this is given
 *   onState(s)     each spectator frame
 *   onEnd()        the match is over: after its final frame, or after the final snapshot when the stream
 *                  didn't bring it (that snapshot comes through onState first, while the server has it)
 *   onGone()       the match isn't on the server any more (a 404)
 *   onError(e)     the map couldn't load for another reason; the feed tries again, less and less often
 * live: false for a match already over: no stream, just the map and the final snapshot.
 * fog: true to have every player's vision in each frame (players[].visibility). It is most of a frame, so
 *      ask only while something draws it; setFog(on) changes it on an open feed.
 *
 * The feed closes itself when the match ends or is gone; close() stops it early (in a page's teardown).
 * end(): the caller has learned the match is over some other way (its summary says so): the feed stops
 * waiting for frames, shows the final snapshot and calls onEnd. (A match that ends without a new tick, by
 * a surrender, say, gets no last frame on the stream.) No callback runs after the feed has closed.
 *
 * A tab nobody is looking at stops streaming after HIDDEN_GRACE_MS and picks up again when it is shown:
 * every frame is the whole match, so nothing is missed but the play-by-play of the time away.
 */
export function openMatchFeed(matchId, { onMap, onState, onEnd, onGone, onError, live = true, fog = false } = {}) {
  let closed = false;
  let es = null;
  let timer = 0;
  let wait = FIRST_RETRY_MS;
  let ending = false;
  let mapped = !onMap;   // the map has been handed over (or wasn't asked for)
  let wantFog = !!fog;
  let streaming = false; // the stream is wanted: open, or waiting for the tab to be shown or for a retry
  let hiddenTimer = 0;

  const drop = () => { es?.close(); es = null; };
  const onVisibility = () => {
    clearTimeout(hiddenTimer);
    if (closed || !streaming) return;
    if (document.hidden) hiddenTimer = setTimeout(() => { if (document.hidden) { clearTimeout(timer); drop(); } }, HIDDEN_GRACE_MS);
    else if (!es) stream();
  };
  document.addEventListener('visibilitychange', onVisibility);

  const close = () => {
    closed = true;
    clearTimeout(timer);
    clearTimeout(hiddenTimer);
    document.removeEventListener('visibilitychange', onVisibility);
    drop();
  };
  const retry = (fn) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!closed) fn(); }, wait);
    wait = Math.min(wait * 2, MAX_RETRY_MS);
  };
  const gone = () => { close(); onGone?.(); };
  const frame = (s) => {
    wait = FIRST_RETRY_MS;   // connected again: the next drop starts the backoff over
    onState?.(s);
  };

  async function loadMap() {
    let map;
    try {
      map = await api(`/api/v1/matches/${matchId}/map`);
    } catch (e) {
      if (closed) return;
      if (e.status === 404) { gone(); return; }
      onError?.(e);
      retry(loadMap);
      return;
    }
    if (closed || ending) return;
    mapped = true;
    onMap(map);
    if (closed || ending) return;
    if (live) stream(); else finish();
  }

  const query = () => (wantFog ? '?fog=true' : '');

  function stream() {
    streaming = true;
    clearTimeout(timer);
    drop();
    if (document.hidden) return;   // opened when the tab is shown
    es = new EventSource(`/api/v1/matches/${matchId}/spectate/stream${query()}`);
    es.onmessage = (msg) => {
      if (closed) return;
      let s;
      try { s = JSON.parse(msg.data); } catch { return; }
      frame(s);
      if (s.status === 'Completed' && !closed) { close(); onEnd?.(); }
    };
    const mine = es;
    es.onerror = async () => {
      if (es !== mine) return;   // already replaced (fog changed, or the tab came back)
      drop();
      if (closed) return;
      // Why did it drop: the match is over, it's gone, or the network blinked?
      try {
        const summary = await api(`/api/v1/matches/${matchId}`);
        if (closed || es) return;
        if (summary.status === 'Completed') { finish(); return; }
      } catch (e) {
        if (closed || es) return;
        if (e.status === 404) { gone(); return; }
      }
      retry(stream);
    };
  }

  /** The match is over: its final positions, then onEnd. */
  async function finish() {
    if (closed || ending) return;
    ending = true;
    streaming = false;
    clearTimeout(timer);
    drop();
    try {
      if (!mapped) {
        const map = await api(`/api/v1/matches/${matchId}/map`);
        if (closed) return;
        mapped = true;
        onMap(map);
      }
      const s = await api(`/api/v1/matches/${matchId}/spectate?fog=true`);
      if (closed) return;
      frame(s);
    } catch { /* archived: only the result is left */ }
    if (closed) return;
    close();
    onEnd?.();
  }

  if (onMap) loadMap();
  else if (live) stream();
  else finish();

  return {
    close,
    end: finish,
    /** Ask for (or stop asking for) every player's vision; the stream starts over with the next frame. */
    setFog(on) {
      if (closed || wantFog === !!on) return;
      wantFog = !!on;
      if (streaming && !ending) stream();
    },
    get open() { return !closed; },
  };
}
