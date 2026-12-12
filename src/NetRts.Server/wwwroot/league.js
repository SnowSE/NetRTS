// A league match (preseason, season, championship), played in rounds: who has joined the next round,
// each round's heats as the admin arranges them (in seat order around the map), then a live scoreboard
// per heat, and each bot's total for the match. Bots join for each round, at any time until it closes. Discord server admins
// and the league runners they pick also get the controls to split, reshuffle and start each round's
// heats at once, and to close the match, which puts its points on the ladder. Taking a bot out and
// calling the match off are for admins only.
import { api, html, setHtml, playerLabel, slotVar, fmt, mountScope } from './util.js';
import { GAME, say } from './lore.js';

/** Heat sizes for an even split of n players into k heats, e.g. 25 into 3 -> [8, 8, 9]. */
export function evenSplit(n, k) {
  const base = Math.floor(n / k);
  return Array.from({ length: k }, (_, i) => base + (i >= k - (n % k) ? 1 : 0));
}

const lastRound = (m) => Math.max(0, ...(m.heats ?? []).map((h) => h.round ?? 1));
const pendingHeats = (m) => {
  const last = (m.heats ?? []).filter((h) => (h.round ?? 1) === lastRound(m));
  return last.length && last.every((h) => h.status === 'Waiting') ? last : [];
};

/** Some heat has been started: the match has played a round. */
const played = (m) => (m.heats ?? []).some((h) => h.status !== 'Waiting');

/** queueing (before round 1), split (a round is arranged), running, between (rounds), or closed. */
const stageOf = (m) => m.closed ? 'closed'
  : pendingHeats(m).length ? 'split'
  : (m.heats ?? []).some((h) => h.status === 'Active') ? 'running'
  : played(m) ? 'between' : 'queueing';

/** Slots in the order they sit around the map: corners go top-left, top-right, bottom-right, bottom-left. */
const aroundTheMap = (n) => (n <= 4 ? [0, 2, 1, 3].filter((i) => i < n) : Array.from({ length: n }, (_, i) => i));

export function mountLeague(root, initial) {
  const matchId = initial.matchId;
  document.title = `${initial.name} · ${GAME}`;
  const scope = mountScope();
  let match = initial;
  let standings = null;
  let isAdmin = false;
  let canRun = false;   // admins and league runners
  let message = null;   // { error, text }
  let busy = false;
  let sizesText = null; // what the admin typed, kept across refreshes
  let evenCount = null;

  api('/api/v1/account').then((a) => {
    isAdmin = Boolean(a?.account?.isAdmin);
    canRun = Boolean(a?.account?.canRunLeague);
    if (scope.alive) render();
  }).catch(() => {});

  /**
   * The match and its standings, every couple of seconds while the page is showing and there is something
   * to wait for: once the match is final (closed, its points on the ladder) or gone, nothing more changes.
   */
  async function load() {
    try {
      match = await scope.wait(api(`/api/v1/matches/${matchId}`));
      standings = played(match) ? await scope.wait(api(`/api/v1/matches/${matchId}/standings`)) : null;
      if (!busy && !editing()) render();
      if (match.closed && match.finalized) return false;
    } catch (e) {
      if (e.status === 404) {
        setHtml(root, html`<div class="league"><p class="small"><a href="#/">← ${say('All matches', 'All brawls')}</a></p>
          <p class="empty">This match has finished and been tidied away, or was called off. Its heats are in the recent results and on the ${initial.category.toLowerCase()} leaderboard.</p></div>`);
        return false;
      }
    }
    return true;
  }

  /** Redrawing would take the cursor out of a box the admin is typing in (and lose the arrows' steps), so wait. */
  const editing = () => document.activeElement?.matches?.('.league-admin input') && root.contains(document.activeElement);

  function render() {
    const m = match;
    const stage = stageOf(m);
    const byId = new Map(m.players.map((p) => [p.playerId, p]));
    const pending = pendingHeats(m);
    const round = lastRound(m);
    // Everyone listed has joined a round that hasn't started; those not in a split heat play the one after.
    const inSplit = new Set(pending.flatMap((h) => h.playerIds));
    const queued = m.players.filter((p) => !inSplit.has(p.playerId));
    const nextRound = round + 1;
    const playing = (m.heats ?? []).filter((h) => (h.round ?? 1) === round).reduce((sum, h) => sum + h.playerIds.length, 0);
    const shown = stage === 'running' ? playing : stage === 'split' ? inSplit.size : m.players.length;
    const connected = (stage === 'split' ? m.players.filter((p) => inSplit.has(p.playerId)) : m.players).filter((p) => p.connected).length;
    if (sizesText === null && pending.length) sizesText = pending.map((h) => h.playerIds.length).join(', ');
    const canEdit = canRun && stage !== 'running' && stage !== 'closed';
    const canRemove = canEdit && isAdmin;
    const stageText = {
      queueing: 'Taking players',
      split: `Round ${round} split into heats, waiting for the start`,
      running: `Round ${round} under way`,
      between: `Round ${round} finished · join for round ${round + 1}`,
      closed: m.finalized ? `Final after ${round} round${round === 1 ? '' : 's'} · points are on the ${m.category.toLowerCase()} ladder` : 'Closed · adding up the points…',
    }[stage];

    setHtml(root, html`<div class="league">
      <p class="small"><a href="#/">← ${say('All matches', 'All brawls')}</a></p>
      <div class="league-head">
        <div>
          <span class="tag cat ${m.category}">${m.category}</span>
          <h1 class="headline">${m.name}</h1>
          <p class="muted" style="margin:6px 0 0">${stageText} · ${fmt(m.tickIntervalMs)} ms per tick · ${fmt(m.maxTicks)} tick limit</p>
        </div>
        <div class="league-count"><b>${shown}</b> ${stage === 'running' ? 'playing' : stage === 'split' ? 'in the heats' : 'joined'}
          ${stage !== 'running' ? html`<br><span class="muted small">${connected} connected</span>` : ''}</div>
      </div>
      ${message ? html`<p class="${message.error ? 'error' : 'ok'}" role="status">${message.text}</p>` : ''}

      ${stage !== 'closed' ? html`<p class="muted">Verified bots join <b>${m.name}</b> for each round they want to play
        (<code>GET /api/v1/matches/named/${m.name}</code>, then <code>POST /api/v1/matches/{id}/join</code>, or <code>--join ${m.name}</code>) and long-poll its state.
        When the admin starts a round, each bot is playing in its own heat; when its heat is over, it joins again for the next.
        Joining now puts a bot in round ${nextRound}.</p>` : ''}

      ${canRun ? adminHtml(m, stage, canEdit) : ''}

      ${stage === 'split' ? html`<section aria-labelledby="heats-h">
        <h2 id="heats-h">Round ${round} heats</h2>
        <p class="muted small">In seat order around the map: each bot starts next to the ones beside it, and the last next to the first.</p>
        <div class="league-matches">${pending.map((h) => html`
          <article class="league-match">
            <h3>${h.name}<span class="muted small">${h.playerIds.length} players</span></h3>
            <ol class="league-players">${aroundTheMap(h.playerIds.length).map((slot) =>
              seatHtml(byId.get(h.playerIds[slot]) ?? { playerId: h.playerIds[slot], name: '?' }, slot, canRemove))}</ol>
          </article>`)}
        </div></section>` : ''}

      ${standings ? totalsHtml(standings, stage === 'closed' && m.finalized) : ''}

      ${standings ? dashboardHtml(standings, m) : ''}

      ${stage !== 'closed' ? html`<section aria-labelledby="queue-h">
        <h2 id="queue-h">Joined for round ${nextRound}</h2>
        ${queued.length
          ? html`<ol class="league-players queue">${queued.map((p, i) => seatHtml(p, i, canRemove))}</ol>`
          : html`<p class="empty">Nobody yet.</p>`}
      </section>` : ''}
    </div>`);
    wire(m, stage, canEdit);
  }

  function seatHtml(p, i, canRemove) {
    return html`<li style="--pc:${slotVar(i)}">
      <span class="dot ${p.connected ? 'on' : 'off'}" title="${p.connected ? 'Connected: made an API call in the last 40 s' : 'Not connected'}"></span>
      <span class="league-name">${playerLabel(p)}</span>
      ${canRemove ? html`<button type="button" class="link-btn" data-remove="${p.playerId}" aria-label="Remove ${p.name}">Remove</button>` : ''}
    </li>`;
  }

  /**
   * Each bot's total for the match: its finished heats' points, less the lowest once it has played
   * two or more (the server does the same when the match is closed).
   */
  function totalsHtml(heats, final) {
    const done = heats.filter((h) => h.status === 'Completed');
    if (!done.length || (!final && !done.some((h) => (h.round ?? 1) > 1))) return '';
    const bots = new Map();
    for (const h of [...done].sort((a, b) => (a.round ?? 1) - (b.round ?? 1))) {
      for (const p of h.players) {
        const bot = bots.get(p.playerId) ?? { player: p, heats: [] };
        bot.heats.push(p.points);
        bots.set(p.playerId, bot);
      }
    }
    const rows = [...bots.values()].map((b) => {
      const dropAt = b.heats.length < 2 ? -1 : b.heats.indexOf(Math.min(...b.heats));
      const total = b.heats.reduce((sum, x, i) => sum + (i === dropAt ? 0 : x), 0);
      return { ...b, dropAt, total };
    }).sort((a, b) => b.total - a.total || a.player.name.localeCompare(b.player.name));
    return html`<section aria-labelledby="totals-h">
      <h2 id="totals-h">${final ? 'Match totals' : 'Match totals so far'}</h2>
      <p class="muted small">Each bot's heats, lowest dropped once it has played two or more.${final ? '' : ' They go on the ladder when the admin closes the match.'}</p>
      <table class="ladder heat-table">
        <thead><tr><th scope="col">#</th><th scope="col">Player</th><th scope="col">Heats</th><th scope="col">Pts</th></tr></thead>
        <tbody>${rows.map((r, i) => html`
          <tr><td>${i + 1}</td><td>${playerLabel(r.player, { owner: false })}</td>
            <td class="muted">${r.heats.map((x, j) => html`${j ? ' + ' : ''}${j === r.dropAt ? html`<s title="Lowest heat, dropped">${fmt(x)}</s>` : fmt(x)}`)}</td>
            <td class="rating">${r.total ? fmt(r.total) : '–'}</td></tr>`)}
        </tbody>
      </table>
    </section>`;
  }

  /** One live scoreboard per heat, latest round first, with each heat's seating around the map. */
  function dashboardHtml(heats, m) {
    const seating = new Map((m.heats ?? []).map((h) => [h.matchId, h.playerIds]));
    const rounds = [...new Set(heats.map((h) => h.round ?? 1))].sort((a, b) => b - a);
    return rounds.map((r) => roundHtml(r, heats.filter((h) => (h.round ?? 1) === r && h.status !== 'Waiting'), seating, rounds.length > 1));
  }

  function roundHtml(round, heats, seating, numbered) {
    if (!heats.length) return '';
    return html`<section aria-labelledby="board-h${round}">
      <h2 id="board-h${round}">${numbered || round > 1 ? `Round ${round}` : 'Heats'}</h2>
      <div class="heat-boards">${heats.map((h) => {
        const names = new Map(h.players.map((p) => [p.playerId, p]));
        const seats = seating.get(h.matchId) ?? [];
        const done = h.status === 'Completed';
        const pct = h.maxTicks ? Math.min(100, (h.tick / h.maxTicks) * 100) : 0;
        return html`<article class="heat-board ${done ? 'done' : ''}">
          <div class="heat-top">
            <h3><a href="#/match/${h.matchId}">${h.name}</a></h3>
            <span class="muted small">${done ? 'Final' : html`<span class="status Active">Live</span> tick ${fmt(h.tick)} / ${fmt(h.maxTicks)}`}</span>
          </div>
          ${done ? '' : html`<div class="minibar" aria-hidden="true"><span style="width:${pct.toFixed(1)}%"></span></div>`}
          <table class="ladder heat-table">
            <thead><tr><th scope="col">#</th><th scope="col">Player</th><th scope="col">Score</th>
              <th scope="col"><abbr title="${done ? 'League points earned' : 'League points if it ended now'}">Pts</abbr></th></tr></thead>
            <tbody>${h.players.map((p) => html`
              <tr class="${p.eliminated ? 'out' : ''}"><td>${p.place}</td>
                <td><span class="pname" style="--pc:${slotVar(p.slot)}">${playerLabel(p, { owner: false })}</span>${p.winner ? html`<span class="badge won">Winner</span>` : ''}</td>
                <td>${fmt(p.score)}</td><td class="rating">${p.points ? fmt(p.points) : '–'}</td></tr>`)}
            </tbody>
          </table>
          ${seats.length > 2 ? html`<p class="muted small" style="margin:8px 0 0" title="Seat order around the map; the last sits next to the first">Seating: ${aroundTheMap(seats.length).map((slot, i) =>
            html`${i ? ' → ' : ''}<span class="pname" style="--pc:${slotVar(slot)}">${names.get(seats[slot])?.name ?? '?'}</span>`)}</p>` : ''}
          <p class="small" style="margin:8px 0 0"><a href="#/match/${h.matchId}">${done ? 'Replay and details' : 'Watch this heat'} →</a></p>
        </article>`;
      })}</div>
    </section>`;
  }

  function adminHtml(m, stage, canEdit) {
    if (stage === 'running' && canRun) {
      const playing = (m.heats ?? []).filter((h) => (h.round ?? 1) === lastRound(m) && h.status === 'Active').length;
      return html`<section class="admin league-admin" aria-labelledby="league-admin-h">
        <h2 id="league-admin-h">Run this match</h2>
        <div class="start-box">
          <p>Round ${lastRound(m)} is being played${playing ? html` (<b>${playing}</b> heat${playing === 1 ? '' : 's'} still going)` : ''}.
            Ending it now scores every heat still going as if it had hit its tick limit: highest score wins.</p>
          <button type="button" class="btn start" id="end-round">End round ${lastRound(m)} now</button>
        </div>
      </section>`;
    }
    if (!canEdit) return '';
    const n = m.players.length;
    const inHeats = new Set(pendingHeats(m).flatMap((h) => h.playerIds));
    const seated = m.players.filter((p) => inHeats.has(p.playerId));
    const idle = seated.filter((p) => !p.connected).length;
    const newcomers = n - seated.length;
    const suggested = Math.max(1, Math.round(n / 8));
    const next = stage === 'split' ? lastRound(m) : lastRound(m) + 1;
    return html`<section class="admin league-admin" aria-labelledby="league-admin-h">
      <h2 id="league-admin-h">Run this match</h2>
      <form id="split" class="panel-form" novalidate>
        <div class="form-row">
          <div class="field"><label for="sizes">Heat sizes (must add up to ${n})</label>
            <input id="sizes" name="sizes" value="${sizesText ?? ''}" placeholder="${n >= 2 ? evenSplit(n, suggested).join(', ') : ''}" autocomplete="off" inputmode="numeric"></div>
          <div class="field"><label for="even">Or split evenly into</label>
            <div class="inline"><input id="even" type="number" min="1" max="${Math.max(1, Math.floor(n / 2))}" value="${evenCount ?? suggested}" inputmode="numeric">
              <button type="button" class="btn ghost" id="even-btn">heats</button></div>
            ${n < 4 ? html`<p class="muted small">Two or more heats need at least 4 players.</p>` : ''}</div>
        </div>
        <div class="league-actions">
          <button class="btn" type="submit">${stage !== 'split' ? `Split round ${next} into heats` : newcomers ? `Reshuffle with the ${newcomers} who joined since` : 'Reshuffle'}</button>
          ${stage === 'split' ? html`<button type="button" class="btn ghost" id="unsplit">Undo split</button>` : ''}
        </div>
      </form>
      ${stage === 'between' || (stage === 'split' && played(m)) ? html`<div class="start-box">
        <p>Done with rounds? Closing the match${stage === 'split' ? ` drops the split round ${next} and` : ''} puts its points on the ladder (each bot's heats, less its lowest) and posts the results.</p>
        <button type="button" class="btn start" id="close">Close match and finalize</button>
      </div>` : ''}
      ${stage === 'split' ? html`<div class="start-box">
        <p>${idle ? html`<b>${idle}</b> of ${seated.length} bots in the heats aren't connected. ${isAdmin ? 'Remove them, or start' : 'Start'} anyway and they'll sit idle.` : html`All ${seated.length} bots in the heats are connected.`}</p>
        <button type="button" class="btn start" id="start">Start round ${next}: all ${pendingHeats(m).length} heats</button>
      </div>` : ''}
      ${!played(m) && isAdmin ? html`<p><button type="button" class="link-btn danger" id="cancel">Call off this match</button></p>` : ''}
    </section>`;
  }

  function wire(m, stage, canEdit) {
    const $ = (id) => root.querySelector('#' + id);
    const base = `/api/v1/admin/matches/${m.matchId}`;
    $('end-round')?.addEventListener('click', (e) => confirmThen(e.currentTarget, 'End every heat now?',
      () => act(() => api(`${base}/end-round`, { method: 'POST' }), 'Ending the round: each heat finishes on its next tick.')));
    if (!canEdit) return;
    $('sizes')?.addEventListener('input', (e) => { sizesText = e.target.value; });
    $('even')?.addEventListener('input', (e) => { evenCount = Number(e.target.value) || null; });
    $('even-btn')?.addEventListener('click', () => {
      evenCount = Math.max(1, Number($('even').value) || 1);
      sizesText = evenSplit(m.players.length, evenCount).join(', ');
      $('sizes').value = sizesText;
    });
    $('split')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const sizes = (sizesText || $('sizes').placeholder || '').split(/[\s,]+/).filter(Boolean).map(Number);
      act(() => api(`${base}/heats`, { method: 'POST', body: { sizes } }), stage === 'split' ? 'Reshuffled.' : `Split into ${sizes.length} heats.`);
    });
    $('unsplit')?.addEventListener('click', () => act(() => api(`${base}/heats`, { method: 'DELETE' }), 'Reopened to players.'));
    $('start')?.addEventListener('click', (e) => confirmThen(e.currentTarget, 'Start every heat now?',
      () => act(() => api(`${base}/start`, { method: 'POST' }), 'Started. Good luck, everyone.')));
    $('close')?.addEventListener('click', (e) => confirmThen(e.currentTarget, 'Close it for good?',
      () => act(() => api(`${base}/close`, { method: 'POST' }), 'Closed. Points are on the ladder.')));
    $('cancel')?.addEventListener('click', (e) => confirmThen(e.currentTarget, 'Really call it off?',
      () => act(() => api(base, { method: 'DELETE' }), null, () => { location.hash = '#/'; })));
    root.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => confirmThen(b, 'Remove?',
      () => act(() => api(`${base}/players/${b.dataset.remove}`, { method: 'DELETE' }), 'Removed.'))));
  }

  /** Destructive buttons take a second click (no browser dialogs). */
  function confirmThen(button, prompt, fn) {
    if (button.dataset.armed === 'true') { fn(); return; }
    button.dataset.armed = 'true';
    button.textContent = prompt;
    busy = true;   // don't re-render the confirmation away
    scope.later(() => { busy = false; }, 4000);
  }

  async function act(fn, ok, then) {
    busy = true;
    try {
      const result = await fn();
      if (result?.matchId) match = result;
      message = ok ? { error: false, text: ok } : null;
      busy = false;
      if (then) { then(); return; }
      if (played(match)) standings = await api(`/api/v1/matches/${matchId}/standings`).catch(() => null);
    } catch (e) {
      message = { error: true, text: e.message };
    }
    busy = false;
    if (scope.alive) render();
  }

  render();
  scope.every(load, 2000);
  return () => scope.dispose();
}
