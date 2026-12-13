// The end of a match, laid over the page: who won, the final table, score and army over time, the moments
// worth another look, and what to do next. It opens when a live match ends, when a replay reaches its end,
// and at once on a finished match that has no replay; nothing on the page moves to make room for it.
import { api, html, setHtml, slotVar, displayName, playerLabel, fmt, outcomeText, mountScope, totalOf, countedPart, matchup } from './util.js';
import { SNOW, say, ORE } from './lore.js';
import { clockText } from './matchui.js';
import { matchGraph } from './matchgraph.js';
import { METRICS } from './matchseries.js';
import { keyMoments } from './matchmoments.js';

export function reasonText(outcome) {
  return (SNOW
    ? { Elimination: 'Last badger standing. Go Badgers!', TimeLimit: 'The final buzzer sounded; the higher score wins.', Surrender: 'The other side forfeited.' }
    : { Elimination: 'Last army standing.', TimeLimit: 'Time ran out; the higher score wins.', Surrender: 'The other side surrendered.' })[outcome?.reason] || '';
}

/**
 * box: the dialog's element. scope: the page's mountScope. names: () => Map(slot -> name).
 * act(what, tick): what the page does for 'again' (the replay from the start), 'replay' (start one),
 * 'seek' (the replay at tick) and 'close'.
 * Returns { show(data), hide(), shown }. data: { summary, state, result, outcome, replay (one is
 * playing), canReplay (one could), last, series, moments }.
 */
export function matchEnd(box, { scope, names, act }) {
  let inner = null;       // the timers and graphs of the screen on show
  let anim = 0, back = null;

  function hide() {
    if (box.hidden) return;
    cancelAnimationFrame(anim);
    inner?.dispose();
    inner = null;
    box.hidden = true;
    setHtml(box, html``);
    if (back?.isConnected) back.focus({ preventScroll: true });
    back = null;
  }
  scope.cleanup(() => { cancelAnimationFrame(anim); inner?.dispose(); });

  /** Numbers tick up from zero as the rows arrive (not with reduced motion). */
  function countUp() {
    cancelAnimationFrame(anim);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const els = [...box.querySelectorAll('[data-count]')].map((el) => {
      const row = el.closest('.go-row');
      const delay = 250 + (row ? Number(row.style.getPropertyValue('--i')) * 90 : 500);
      return { el, to: Number(el.dataset.count), delay };
    });
    const t0 = performance.now();
    const step = (now) => {
      let busy = false;
      for (const c of els) {
        const t = Math.min(1, Math.max(0, (now - t0 - c.delay) / 900));
        c.el.textContent = fmt(Math.round(c.to * (1 - Math.pow(1 - t, 3))));
        if (t < 1) busy = true;
      }
      if (busy && scope.alive && !box.hidden) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }

  /** Somewhere to go from here: the league's other heats, or a match being played right now. */
  async function offerNext(slot, summary) {
    if (summary?.parentMatchId) {
      setHtml(slot, html`<a class="btn ghost" href="#/match/${summary.parentMatchId}">All heats</a>`);
      return;
    }
    let live;
    try { live = await inner.wait(api('/api/v1/matches?status=Active')); } catch { return; }
    const next = (live || []).filter((m) => m.matchId !== summary?.matchId && !m.pickup)
      .sort((a, b) => b.players.length - a.players.length || b.tick - a.tick)[0];
    if (!next || !slot.isConnected) return;
    const what = next.name || (next.players.length > 4 ? `${next.players.length} ${say('players', 'badgers')}` : matchup(next.players, next.maxPlayers));
    setHtml(slot, html`<a class="btn ghost" href="#/match/${next.name || next.matchId}">${say('Watch live', 'Watch a live brawl')}: ${what}</a>`);
  }

  function show({ summary, state, result, outcome, replay, canReplay, last, series, moments }) {
    const live = new Map((state?.players || []).map((p) => [p.playerId, p]));
    const seat = new Map((summary?.players || []).map((p) => [p.playerId, p]));
    const players = result?.players?.length ? result.players : state?.players || summary?.players || [];
    if (!scope.alive || !outcome || !players.length) return false;
    const rows = players.map((p) => {
      const score = p.score || live.get(p.playerId)?.score;
      const won = p.playerId === outcome.winnerId;
      return { p: { ...seat.get(p.playerId), ...p, eliminated: live.get(p.playerId)?.eliminated }, score, total: totalOf(score), won };
    }).sort((a, b) => (b.won - a.won) || (b.total - a.total) || (a.p.slot - b.p.slot));
    const top = Math.max(1, ...rows.map((r) => r.total));
    const winner = rows.find((r) => r.won)?.p;
    const ticks = outcome.ticks ?? last ?? state?.tick ?? 0;
    const pace = summary?.tickIntervalMs || state?.tickIntervalMs || 1000;
    const hasStats = rows.some((r) => typeof r.p.unitsKilled === 'number');
    const sum = (k) => rows.reduce((n, r) => n + (r.p[k] ?? 0), 0);
    const pct = (v) => `${((v / top) * 100).toFixed(2)}%`;
    // Who stood out: the best at each thing, if anyone did it at all.
    const best = (label, get, unit) => {
      const r = rows.reduce((a, b) => (get(b) > get(a) ? b : a), rows[0]);
      if (!(get(r) > 0)) return '';
      return html`<li style="--pc:${slotVar(r.p.slot)}"><span class="go-k">${label}</span>
        <b class="go-who">${displayName(r.p.name)}</b><span class="go-v"><span data-count="${get(r)}">${fmt(get(r))}</span> ${unit}</span></li>`;
    };
    const chip = (v, label) => html`<span class="go-chip"><b data-count="${v}">${fmt(v)}</b> ${label}</span>`;
    const graphs = (series?.list().length ?? 0) >= 2;
    const lead = graphs && winner ? series.leadFor(winner.slot) : null;
    const story = keyMoments(moments, { lead, winner: winner ? displayName(winner.name) : '' });
    const watchable = replay || canReplay;
    const moment = (m) => html`<span class="go-mt">${fmt(m.tick)}</span><span class="go-ml"><b>${m.label}</b><span>${m.text}</span></span>`;
    inner?.dispose();
    inner = mountScope();
    back = box.hidden ? document.activeElement : back;
    setHtml(box, html`
      <div class="go-card" style="${winner ? `--pc:${slotVar(winner.slot)}` : ''}" tabindex="-1">
        <button type="button" class="go-x" data-go="close" aria-label="Close and look at the map" title="Close (Esc)">×</button>
        <header class="go-head">
          <p class="go-kicker">${say('Game over', 'Final whistle')}</p>
          <h2 id="go-title">${winner ? html`<span class="go-crown" aria-hidden="true">♛</span> ${displayName(winner.name)} ${say('wins', 'wins the brawl')}` : say('Draw', 'A tie in Ephraim')}</h2>
          <p class="go-sub">${outcomeText(outcome, players)}. ${reasonText(outcome)}</p>
        </header>
        <div class="go-cols ${graphs || story.length ? 'two' : ''}">
          <div class="go-col">
            <ol class="go-board" aria-label="Final standings">
              ${rows.map((r, i) => html`
              <li class="go-row ${r.won ? 'won' : ''} ${r.p.eliminated ? 'out' : ''}" style="--pc:${slotVar(r.p.slot)};--i:${i}">
                <span class="go-rank">${i + 1}</span>
                <div class="go-main">
                  <div class="go-line">
                    <span class="go-name">${playerLabel(r.p)}</span>
                    <span class="go-total"><span class="visually-hidden">Score </span><span data-count="${r.total}">${fmt(r.total)}</span></span>
                  </div>
                  ${r.score ? html`<div class="go-bar" title="Destruction ${fmt(r.score.destruction)} · ${countedPart(r.score).label} ${fmt(countedPart(r.score).value)} · Survival ${fmt(r.score.survival)}">
                    <span class="seg d" style="width:${pct(r.score.destruction)}"></span><span class="seg e" style="width:${pct(countedPart(r.score).value)}"></span><span class="seg s" style="width:${pct(r.score.survival)}"></span>
                  </div>` : ''}
                  ${typeof r.p.unitsKilled === 'number' ? html`<div class="go-chips">
                    ${chip(r.p.unitsKilled, say('kills', 'bowled over'))}${chip(r.p.unitsProduced, say('built', 'trained'))}${chip(r.p.unitsLost, 'lost')}${chip(r.p.buildingsDestroyed, say('razed', 'flattened'))}
                  </div>` : ''}
                </div>
              </li>`)}
            </ol>
            <p class="go-legend" aria-hidden="true"><span class="seg d"></span>Destruction <span class="seg e"></span>Economy <span class="seg s"></span>Survival</p>
          </div>
          <div class="go-col">
            ${graphs ? ['score', 'army'].map((key) => html`<section class="go-graph">
              <h3>${key === 'army' ? say('Army over time', 'Fighting badgers over time') : `${METRICS[key].name} over time`}</h3>
              <div class="graph-box" data-graph="${key}"></div>
            </section>`) : ''}
            ${story.length ? html`<section class="go-story">
              <h3>Key moments</h3>
              <ol>${story.map((m) => html`<li>${watchable
                ? html`<button type="button" data-go="seek" data-tick="${m.at}" title="Watch from tick ${fmt(m.at)}">${moment(m)}</button>`
                : html`<div>${moment(m)}</div>`}</li>`)}</ol>
            </section>` : ''}
            <div class="go-facts">
              <ul class="go-best">
                ${best(say('Most kills', 'Most bowled over'), (r) => r.p.unitsKilled ?? 0, 'kills')}
                ${best('Biggest economy', (r) => r.score?.economy ?? 0, ORE)}
                ${best('Most destruction', (r) => r.score?.destruction ?? 0, 'pts')}
              </ul>
              <dl class="go-totals">
                <div><dt>Ticks</dt><dd data-count="${ticks}">${fmt(ticks)}</dd></div>
                <div><dt>At match pace</dt><dd>${clockText(ticks * pace)}</dd></div>
                ${hasStats ? html`<div><dt>${say('Units', 'Badgers')} fallen</dt><dd data-count="${sum('unitsLost')}">${fmt(sum('unitsLost'))}</dd></div>
                <div><dt>Buildings razed</dt><dd data-count="${sum('buildingsDestroyed')}">${fmt(sum('buildingsDestroyed'))}</dd></div>` : ''}
              </dl>
            </div>
          </div>
        </div>
        <div class="go-actions">
          ${replay ? html`<button type="button" class="btn" data-go="again">Watch it again</button>`
            : canReplay ? html`<button type="button" class="btn" data-go="replay">Watch the replay</button>` : ''}
          <button type="button" class="btn ghost" data-go="close">Look at the map</button>
          <span class="go-next"></span>
          <a class="btn ghost" href="#/">${say('Back to matches', 'Back to the brawls')}</a>
        </div>
      </div>`);
    const opening = box.hidden;
    box.hidden = false;
    if (graphs) {
      const drawn = [...box.querySelectorAll('[data-graph]')].map((el) => {
        const g = matchGraph(el, { series, names, scope: inner, metric: el.dataset.graph, last, onSeek: watchable ? (tick) => act('seek', tick) : null });
        g.setFights(moments?.fights);
        g.draw();
        return g;
      });
      // A replay is still reading ahead through its frames: the graphs fill in as it does.
      let version = series.version;
      inner.every(() => { if (series.version !== version) { version = series.version; drawn.forEach((g) => g.draw()); } }, 900);
    }
    offerNext(box.querySelector('.go-next'), summary);
    if (opening) {
      box.classList.remove('go-in');
      void box.offsetWidth;   // restart the entrance animation
      box.classList.add('go-in');
      box.querySelector('.go-card').focus({ preventScroll: true });
      countUp();
    }
    return true;
  }

  box.addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (e.target === box) { hide(); act('close'); return; }   // the dimmed page around the card
    if (!go) return;
    const what = go.dataset.go, tick = Number(go.dataset.tick);
    hide();
    act(what, what === 'seek' ? tick : undefined);
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); hide(); act('close'); return; }
    if (e.key !== 'Tab') return;
    // The keyboard stays in the dialog while it is up.
    const stops = [...box.querySelectorAll('button, a[href], svg[tabindex="0"]')].filter((el) => !el.disabled && el.offsetParent !== null);
    if (!stops.length) return;
    const first = stops[0], end = stops[stops.length - 1];
    if (e.shiftKey && (document.activeElement === first || !box.contains(document.activeElement) || document.activeElement.matches('.go-card'))) { e.preventDefault(); end.focus(); }
    else if (!e.shiftKey && document.activeElement === end) { e.preventDefault(); first.focus(); }
  });

  return { show, hide, get shown() { return !box.hidden; } };
}
