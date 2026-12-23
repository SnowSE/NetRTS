// The match as a story, beside the map: its moments (matchmoments.js), score and army over time
// (matchseries.js) drawn in the side column (matchgraph.js), and the end screen (matchend.js) with the
// "Results" button that brings it back. The match page (spectate.js) feeds it frames and events and says
// when the match is at its end; it loads after the page is up, since none of it is needed to start watching.
import { api, html, setHtml, displayName, slotVar } from './util.js';
import { say } from './lore.js';
import { onScreen } from './matchpanels.js';
import { momentsOf, momentLog } from './matchmoments.js';
import { matchSeries, sampleReplay, replayStep, METRICS } from './matchseries.js';
import { matchGraph } from './matchgraph.js';

const LIVE_DRAW_MS = 1000;   // a live graph redraws no faster than this

/**
 * root: the page. scope: its mountScope. names: () => Map(slot -> name). matchId: () => the match's id.
 * hidden: () => whether the side column is behind the full-screen map. act(what, tick): see matchend.js.
 * onMoments(moments): a replay's moments are known (for the replay bar's marks).
 */
export function matchStory({ root, scope, names, matchId, hidden, act, onMoments }) {
  const $ = (id) => root.querySelector('#' + id);
  const section = $('graph-sec'), pill = $('result-pill');
  let series = matchSeries(), liveLog = momentLog(), moments = null;
  let graph = null, last = null, tick = null, isReplay = false, askedSoFar = false;
  let end = null, endLoading = null, endData = null, endKey = '';

  // ---------- the graph in the side column
  let metric = 'score';
  const seen = onScreen(section, scope, () => drawGraph());
  const canDraw = () => seen.shown && !hidden();
  function makeGraph() {
    graph = matchGraph($('graph'), {
      series, names, scope, metric, last, hideAhead: isReplay,
      onSeek: isReplay ? (t) => act('seek', t) : null,
    });
    graph.setFights(moments?.fights);
    if (tick != null && isReplay) graph.setTick(tick);
  }
  let drewAt = -LIVE_DRAW_MS, due = 0, drawnVersion = -1;
  function drawGraph() {
    if (!canDraw()) return;
    if (!graph) makeGraph();
    if (drawnVersion === series.version) return;
    const wait = drewAt + LIVE_DRAW_MS - performance.now();
    if (wait > 0) { due ||= scope.later(() => { due = 0; drawGraph(); }, wait); return; }
    drewAt = performance.now();
    drawnVersion = series.version;
    graph.draw();
  }
  section.addEventListener('click', (e) => {
    const key = e.target.closest('[data-metric]')?.dataset.metric;
    if (!key || key === metric) return;
    metric = key;
    for (const b of section.querySelectorAll('[data-metric]')) b.setAttribute('aria-pressed', String(b.dataset.metric === metric));
    if (!graph) makeGraph();
    graph.setMetric(metric);
  });
  setHtml($('graph-pick'), html`${Object.entries(METRICS).map(([key, m]) => html`
    <button type="button" data-metric="${key}" aria-pressed="${key === metric}">${key === 'army' ? say('Army', 'Fighting badgers') : m.name}</button>`)}`);

  // ---------- the end screen
  async function openEnd() {
    if (!endData) return;
    endLoading ??= import('./matchend.js');
    const { matchEnd } = await scope.wait(endLoading);
    end ??= matchEnd($('gameover'), { scope, names, act: (what, t) => { showPill(); act(what, t); } });
    if (!endData) return;
    if (end.show({ ...endData, series, moments: moments ?? momentsOf(liveLog.events, endData.last ?? 0), last: endData.last ?? last })) pill.hidden = true;
  }
  function showPill() {
    if (!endData) { pill.hidden = true; return; }
    const { outcome, state, result, summary } = endData;
    const winner = (result?.players || state?.players || summary?.players || []).find((p) => p.playerId === outcome.winnerId);
    setHtml(pill, html`${winner ? html`<span class="rp-crown" aria-hidden="true" style="color:${slotVar(winner.slot)}">♛</span> ${displayName(winner.name)} ${say('won', 'won the brawl')}` : say('A draw', 'A tie')} <b>Results</b>`);
    pill.hidden = false;
  }
  pill.addEventListener('click', openEnd);

  return {
    get moments() { return moments; },
    /** A frame on show (live, or a replay's): its sample for the graphs, and the playhead. */
    frame(s) {
      tick = s.tick;
      // Joining a match part-way: what the graphs missed, once. (A pick-up game keeps none: 404.)
      if (!isReplay && !askedSoFar && s.status !== 'Completed' && s.tick > series.step) {
        askedSoFar = true;
        scope.wait(api(`/api/v1/matches/${matchId()}/series`)).then((dto) => { if (!isReplay) { series.fill(dto); drawGraph(); } }).catch(() => {});
      }
      const fresh = series.add(s);
      if (!canDraw()) return;
      if (graph && isReplay) graph.setTick(tick);
      if (fresh || !graph) drawGraph();
    },
    /** A live frame's events, kept for the end screen. */
    events(list) { liveLog.add(list); },
    /** A replay has started: its moments and the whole match's graph, both from the manifest. */
    replay(manifest) {
      isReplay = true;
      last = manifest.lastTick;
      moments = momentsOf(manifest.events, last);
      onMoments(moments);
      series = matchSeries(replayStep(last));
      graph = null;
      drawnVersion = -1;
      drawGraph();
      if (manifest.series) { series.fill(manifest.series); drawGraph(); return; }
      // Recorded before the server kept the series: read it from the frames. Not for a viewer saving data:
      // their graph fills in from the frames they watch.
      if (!navigator.connection?.saveData) scope.later(() => sampleReplay(series, matchId(), manifest, { scope, onChunk: drawGraph }), 2500);
    },
    /** The side column has come back into view. */
    draw: drawGraph,
    /**
     * data: the match is at its end ({ summary, state, result, outcome, replay, canReplay, last }), or null:
     * it is not (a replay moved off its last tick). open: put the end screen up, unless this ending has
     * had it already; otherwise only the Results button shows.
     */
    end(data, { open = true } = {}) {
      if (!data) {
        if (endData) { endData = null; endKey = ''; end?.hide(); pill.hidden = true; }
        return;
      }
      const key = `${data.last}|${data.replay}|${Boolean(data.result)}`;
      const first = !endData;
      endData = data;
      if (end?.shown) { if (key !== endKey) { endKey = key; openEnd(); } return; }   // the result has arrived: the table fills in
      endKey = key;
      if (first && open) openEnd(); else showPill();
    },
    closeEnd() { if (end?.shown) { end.hide(); showPill(); } },
    get endShown() { return Boolean(end?.shown); },
  };
}
