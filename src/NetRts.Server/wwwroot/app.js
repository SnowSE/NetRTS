// Spectator UI: hash router + home view.
import { api, html, raw, setHtml, botAndOwner, verifiedBadge, fmt, esc, matchRow, botLabel, SKILL_TITLE } from './util.js';
import { GAME, SNOW, say, nickname, CATEGORIES, ORE, plainBuildingName } from './lore.js';
import { mountSpectate } from './spectate.js';
import { mountAccount } from './account.js';
import { mountLeague } from './league.js';
import { mountRecaps, showLatestRecap } from './recaps.js';
import { mountAchievements, mountBot } from './achievements.js';
import { mountTrophyRoom, mountPerson } from './people.js';
import { mountHistory } from './history.js';
import { mountColab } from './colab.js';
import { mountApiDocs } from './apidocs.js';
import { rulesField, fillRules, chosenRules, ruleSets, rolloutLine, springIsDefault } from './rulesets.js';

const main = document.getElementById('main');
const SKILL_TH = html`<th scope="col"><abbr title="${SKILL_TITLE}">Skill</abbr></th>`;
let teardown = null;

function route() {
  if (teardown) { try { teardown(); } catch (e) { console.error(e); } }
  teardown = null;
  const hash = location.hash || '#/';
  // A match id, or the name a bot gave its match.
  const m = hash.match(/^#\/match\/([0-9a-fA-F-]{36}|[A-Za-z0-9_-]{3,32})\/?$/);
  const account = /^#\/account(\/|\?|$)/.test(hash);
  const recaps = hash.match(/^#\/recaps(?:\/([0-9a-fA-F-]{36}))?\/?$/);
  const achievements = /^#\/achievements\/?$/.test(hash);
  const bot = hash.match(/^#\/bot\/([0-9a-fA-F-]{36})\/?$/);
  const trophyRoom = /^#\/trophy-room\/?$/.test(hash);
  const person = hash.match(/^#\/player\/([A-Za-z0-9-]{1,48})\/?$/);
  const history = hash.match(/^#\/history\/?(?:\?(.*))?$/);
  const colab = /^#\/colab\/?$/.test(hash);
  const apiDocs = /^#\/api\/?$/.test(hash);
  const blocks = hash.match(/^#\/blocks(?:\/(edit|match)\/([A-Za-z0-9-]{1,64})|\/(import)\?program=([A-Za-z0-9_-]*))?\/?$/);
  const pickup = hash.match(/^#\/pickup(\/screen)?\/?$/);
  const stats = /^#\/stats\/?$/.test(hash);
  const spring = /^#\/spring-rules\/?$/.test(hash);
  const section = m ? 'match' : account ? 'account' : recaps ? 'recaps' : achievements || bot || trophyRoom || person ? 'achievements' : colab ? 'colab' : apiDocs ? 'api' : blocks ? 'blocks' : pickup ? 'pickup' : stats ? 'stats' : 'home';
  document.querySelectorAll('.topbar nav a[data-section]').forEach((a) => {
    if (a.dataset.section === section) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // The battle view uses the whole screen; the home page keeps a readable width.
  main.classList.toggle('wide', Boolean(m));
  if (m) {
    teardown = mountMatch(main, m[1]);
  } else if (account) {
    teardown = mountAccount(main, showAccountLink);
  } else if (recaps) {
    teardown = mountRecaps(main, recaps[1]);
  } else if (achievements) {
    teardown = mountAchievements(main);
  } else if (bot) {
    teardown = mountBot(main, bot[1]);
  } else if (trophyRoom) {
    teardown = mountTrophyRoom(main);
  } else if (person) {
    teardown = mountPerson(main, person[1]);
  } else if (history) {
    teardown = mountHistory(main, new URLSearchParams(history[1] ?? ''));
  } else if (colab) {
    teardown = mountColab(main);
  } else if (apiDocs) {
    teardown = mountApiDocs(main);
  } else if (blocks) {
    // Block Bot's code (and the rules it fetches) loads only when one of its pages opens.
    const page = blocks[1] ? { page: blocks[1], id: blocks[2] } : blocks[3] ? { page: 'import', program: blocks[4] } : null;
    teardown = mountLazy(() => import('./blocks/index.js'), (m) => m.mountBlocks(main, page));
  } else if (pickup) {
    // The Pick-up Game: the phone page, or the booth's big screen.
    teardown = pickup[1]
      ? mountLazy(() => import('./pickup/screen.js'), (m) => m.mountScreen(main))
      : mountLazy(() => import('./pickup/index.js'), (m) => m.mountPickup(main));
  } else if (spring) {
    // What changes with the spring rules, from the two rule sets.
    teardown = mountLazy(() => import('./spring.js'), (m) => m.mountSpring(main));
  } else if (stats) {
    // Stats: every match to explore, the records and how the server held up.
    teardown = mountLazy(() => import('./stats/index.js'), (m) => m.mountStats(main));
  } else {
    teardown = mountHome(main);
  }
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => { closeMenu(); route(); main.focus({ preventScroll: true }); });

// The ☰ menu on narrow screens: opens the links under the bar; picking one, tapping elsewhere or Escape closes it.
const topbar = document.querySelector('.topbar');
const navToggle = document.getElementById('nav-toggle');
function closeMenu() {
  topbar.classList.remove('nav-open');
  navToggle.setAttribute('aria-expanded', 'false');
}
navToggle.addEventListener('click', () => {
  const open = topbar.classList.toggle('nav-open');
  navToggle.setAttribute('aria-expanded', String(open));
});
document.addEventListener('click', (e) => { if (!topbar.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && topbar.classList.contains('nav-open')) { closeMenu(); navToggle.focus(); } });
topbar.querySelector('nav').addEventListener('click', (e) => { if (e.target.closest('a')) closeMenu(); });

/**
 * A match page: league matches (played in heats) get the queue / heats / scoreboard page, every other
 * match the battle view.
 */
function mountMatch(root, key) {
  let inner = null;
  let alive = true;
  const byId = /^[0-9a-fA-F-]{36}$/.test(key);
  api(byId ? `/api/v1/matches/${key}` : `/api/v1/matches/named/${encodeURIComponent(key)}`)
    .then((summary) => summary?.heats ? mountLeague(root, summary) : mountSpectate(root, key))
    .catch(() => mountSpectate(root, key))   // the battle view explains a missing match
    .then((teardown) => { if (alive) inner = teardown; else teardown?.(); });
  return () => { alive = false; inner?.(); };
}

/**
 * A page whose code is fetched the first time it opens (like the 3D view on the match page): it mounts
 * once the module is in, unless the reader has moved on by then.
 */
function mountLazy(load, mount) {
  let alive = true;
  let inner = null;
  load()
    .then((m) => { if (alive) inner = mount(m); })
    .catch((e) => { if (alive) setHtml(main, html`<p class="error" role="alert">This page couldn’t load: ${e.message}</p>`); });
  return () => { alive = false; inner?.(); };
}

/**
 * How far a bot moved on a league ladder since its last match went on, like a poll's ranking: ▲ 3 in
 * green, ▼ 1 in red, a dash for no change, and NEW for a bot that wasn't ranked before it.
 */
function rankMove(p, moved) {
  if (!moved) return '';
  if (p.previousRank == null) return html`<span class="rank-move new" title="New on the ladder since the last match">NEW</span>`;
  const by = p.previousRank - p.rank;
  if (by === 0) return html`<span class="rank-move same" title="No change since the last match"><span aria-hidden="true">–</span><span class="visually-hidden">no change</span></span>`;
  const up = by > 0;
  return html`<span class="rank-move ${up ? 'up' : 'down'}" title="${up ? 'Up' : 'Down'} ${Math.abs(by)} since the last match (was ${p.previousRank})"><span aria-hidden="true">${up ? '▲' : '▼'}</span>${Math.abs(by)}<span class="visually-hidden"> ${up ? 'up' : 'down'} since the last match</span></span>`;
}

/** The top bar's account link: who is signed in (with their blue check), or an invitation to sign in. */
function showAccountLink(info) {
  const link = document.getElementById('account-link');
  if (!info?.discordEnabled) { link.hidden = true; return; }
  link.hidden = false;
  const a = info.account;
  setHtml(link, info.signedIn && a
    ? html`${a.avatarUrl ? html`<img class="avatar" src="${a.avatarUrl}" alt="" width="22" height="22">` : ''}${a.displayName}${verifiedBadge({ verified: a.verified })}`
    : html`Sign in with Discord`);
}
api('/api/v1/account').then(showAccountLink).catch(() => {});

/* ------------------------------------------------------------------ home */

/** Each category is its own leaderboard, in the order a year plays out. */

/**
 * The tab to open on: the latest phase of this season that has had a match (a league ladder only
 * has rows once one of its matches is recorded), else Practice. Labelling the season in the
 * database for next year empties them all again.
 */
async function currentPhase() {
  const later = CATEGORIES.slice(1).reverse();
  const counts = await Promise.all(later.map((c) =>
    api(`/api/v1/leaderboard?category=${c.key}&limit=1`).then((l) => l.length, () => 0)));
  return later.find((_, i) => counts[i] > 0)?.key ?? 'Practice';
}

const SPEEDS = [
  { ms: 250, label: say('Fast', 'Honey badger') },
  { ms: 500, label: say('Normal', 'Brisk') },
  { ms: 1000, label: say('Slow', 'Hibernating') },
];

/** Scrimmage map sizes (square); Auto lets the server fit the map to the number of bots. */
const MAP_SIZES = [
  { size: '', label: 'Auto (fits the bots)' },
  { size: 32, label: 'Tiny · 32×32' },
  { size: 48, label: 'Small · 48×48' },
  { size: 64, label: 'Standard · 64×64' },
  { size: 96, label: 'Large · 96×96' },
  { size: 128, label: 'Huge · 128×128' },
];

/** How many grubs the map holds, as a share of the usual deposits (the match setting grubPercent). */
const GRUBS = [
  { percent: 50, label: 'Scarce · half' },
  { percent: 100, label: 'Usual' },
  { percent: 200, label: 'Plenty · double' },
  { percent: 400, label: 'Gold rush · 4×' },
];

/** The spring rules in a sentence, for the home page notice. */
const rulesPitch = () => `Less room in each cell, units that counter each other, farms, a ${plainBuildingName('GuardTower')} that punishes crowds and a score that counts what you own.`;

function mountHome(root) {
  document.title = GAME;
  setHtml(root, html`
    <div class="hero">
      <div>
        ${SNOW ? html`<span class="go-badgers">Snow College · Est. 1888 · Go Badgers</span>` : ''}
        <h1 class="headline">${raw(say('Bots command the armies. You watch the war.', 'Bots command the badgers. You watch the <em>brawl</em>.'))}</h1>
        <p class="lede">${say(`NetRTS ("Net R-T-S", a Network Real-Time Strategy game) is a tick-based strategy game played entirely over a REST API.
          Programs gather ore, raise barracks and send soldiers across the map; this page lets you
          follow every match live, tile by tile.`, `Badger Brawl is Snow College's tick-based strategy game, played entirely over a REST API.
          Programs send badger workers after grubs, move into the Suites at Academy Square, study Organic
          Chemistry and Code Review in the GRSC Makerspace, and march soldiers and archers across the Sanpete
          Valley at a rival's Noyes Building; this page lets you follow every brawl live, tile by tile.
          It runs on NetRTS ("Net R-T-S"), a Network Real-Time Strategy engine.`)}</p>
        <div class="hero-links">
          <a class="btn ghost" href="#/api">Read the API docs</a>
          <a class="btn ghost" href="#write-a-bot">${say('Write a bot', 'Train your badger (Get Started)')}</a>
        </div>
      </div>
      <div>
        <div class="promo">
          <button type="button" class="promo-play" id="promo-play">
            <img src="/images/trailer-poster.jpg" alt="" width="1280" height="720">
            <span class="promo-icon" aria-hidden="true"></span>
            <span class="promo-label">${say('Watch the trailer', 'Watch the trailer')} <span class="muted">· 0:30</span></span>
          </button>
        </div>
        <p class="promo-more small"><a href="https://youtu.be/sVGlA3aRt90" target="_blank" rel="noopener">Watch the longer introduction</a> <span class="muted">· 2:00, on YouTube</span></p>
      </div>
    </div>

    <section class="rules-notice" aria-labelledby="rules-h">
      <div>
        <p class="kicker" id="rules-kicker">Coming in spring 2027</p>
        <h2 id="rules-h">New rules</h2>
        <p id="rules-when">${rulesPitch()}</p>
      </div>
      <a class="btn" href="#/spring-rules">See what changes</a>
    </section>

    <div class="board">
      <div>
        <section aria-labelledby="recap-h" id="recap-card" hidden></section>
        <section aria-labelledby="live-h">
          <div class="section-head">
            <h2 id="live-h">${say('Live matches', 'Live brawls')}</h2>
            <span class="muted small" id="live-updated" aria-hidden="true"></span>
          </div>
          <div id="live" aria-live="polite" aria-busy="true"><p class="empty">${say('Loading matches…', 'Waking the badgers…')}</p></div>
        </section>
        <section aria-labelledby="hist-h">
          <h2 id="hist-h">${say('Recent results', 'Recent brawls')}</h2>
          <div id="history"><p class="empty">Loading results…</p></div>
          <p class="small more-link"><a href="#/history">${say('All past matches', 'All past brawls')}</a> <span class="muted">· search by ${say('bot', 'badger')} or player, and watch any replay</span></p>
        </section>
      </div>
      <div>
        <section>
          <form class="launch" id="launch" novalidate>
            <h2>${say('Start an exhibition', 'Start a scrimmage')}</h2>
            <p class="muted small" style="margin:0">${say('Pick 2 to 16 house bots (as many copies of each as you like) and watch them play each other.', 'Pick 2 to 16 house badgers (as many copies of each as you like) and watch them have it out.')}</p>
            <fieldset class="field">
              <legend>${say('House bots', 'House badgers')}</legend>
              <div class="bot-counts" id="bot-counts"><p class="muted small" style="margin:0">Loading…</p></div>
              <p class="muted small" id="bot-total" aria-live="polite" style="margin:0"></p>
            </fieldset>
            <p class="bot-desc muted small" id="bot-desc" aria-live="polite"></p>
            <fieldset class="field">
              <legend>${say('Tick speed', 'Pace')}</legend>
              <div class="segmented">
                ${SPEEDS.map((s, i) => html`
                  <input type="radio" name="speed" id="speed-${s.ms}" value="${s.ms}" ${i === 1 ? html`checked` : ''}>
                  <label for="speed-${s.ms}">${s.label} <span class="muted small ms">${s.ms} ms</span></label>`)}
              </div>
            </fieldset>
            <div class="launch-row">
              <div class="field">
                <label for="launch-size">Map size</label>
                <select id="launch-size" name="size">
                  ${MAP_SIZES.map((m) => html`<option value="${m.size}">${m.label}</option>`)}
                </select>
              </div>
              <div class="field">
                <label for="launch-grubs">${say('Ore', 'Grubs')}</label>
                <select id="launch-grubs" name="grubs">
                  ${GRUBS.map((g) => html`<option value="${g.percent}" ${g.percent === 100 ? html`selected` : ''}>${g.label}</option>`)}
                </select>
              </div>
              ${rulesField('launch-rules')}
            </div>
            <div><button class="btn" type="submit" id="launch-btn">${say('Start match', 'Let them brawl')}</button></div>
            <p class="error" id="launch-error" role="alert" hidden></p>
          </form>
        </section>
        <section aria-labelledby="ladder-h">
          <h2 id="ladder-h">${say('Leaderboard', 'Top Badgers')}</h2>
          <fieldset class="ladder-tabs">
            <legend class="visually-hidden">Leaderboard</legend>
            <div class="segmented">
              ${CATEGORIES.map((c) => html`
                <input type="radio" name="ladder-cat" id="cat-${c.key}" value="${c.key}" ${c.key === 'Practice' ? html`checked` : ''}>
                <label for="cat-${c.key}">${c.label}</label>`)}
            </div>
          </fieldset>
          <p class="muted small" id="ladder-note" style="margin:8px 0 0"></p>
          <div id="ladder"><p class="empty">Loading leaderboard…</p></div>
        </section>
        <section aria-labelledby="bot-h" id="write-a-bot">
          <h2 id="bot-h">${say('Write a bot', 'Train your badger (Getting Started)')}</h2>
          <ol class="steps">
            <li><p>Register a player and keep the <code>apiKey</code> it returns.</p>
              <pre class="snippet">POST /api/v1/players
{"name": "${say('mybot', 'buster-the-badger')}"}</pre></li>
            <li><p>${say('Create a match against a house bot, sending your key.', 'Challenge a house badger, sending your key.')}</p>
              <pre class="snippet">POST /api/v1/matches
Authorization: Bearer &lt;apiKey&gt;
{"houseBots": ["sitter"]}</pre></li>
            <li><p>Long-poll your fog-of-war view, one tick at a time.</p>
              <pre class="snippet">GET /api/v1/matches/{id}/state?waitForTick=N</pre></li>
            <li><p>${say('Send orders: move, gather, build, produce, attack.', 'Send orders: move, dig for grubs, build, train, attack.')}</p>
              <pre class="snippet">POST /api/v1/matches/{id}/commands</pre></li>
          </ol>
          <p class="small muted">Every call, with code to copy and a button to try it, is on the <a href="#/api">API page</a>.</p>
        </section>
      </div>
    </div>`);

  let alive = true;
  let timer = null;
  let cycle = 0;
  let liveIds = null;   // the matches in the live list last time, to spot ones that just finished
  const $ = (id) => root.querySelector('#' + id);

  // ---- exhibition form
  let bots = [];
  fillRules($('launch-rules'), () => alive);
  ruleSets().then((sets) => {
    if (!alive) return;
    $('rules-when').textContent = `${rolloutLine(sets)} ${rulesPitch()}`;
    if (springIsDefault(sets)) $('rules-kicker').textContent = 'New this spring';
  }).catch(() => {});
  const desc = $('bot-desc'), errEl = $('launch-error'), btn = $('launch-btn'), countsEl = $('bot-counts'), totalEl = $('bot-total');
  const MAX_SEATS = 16;
  const counts = new Map();   // bot name -> how many copies take a seat
  const picked = () => bots.flatMap((b) => Array(counts.get(b.name) || 0).fill(b.name));
  const showCounts = () => {
    const total = picked().length;
    totalEl.textContent = `${total} ${say('bot', 'badger')}${total === 1 ? '' : 's'} · ${total > 4 ? 'ring map' : 'corner map'}`;
    desc.innerHTML = bots.filter((b) => counts.get(b.name))
      .map((x) => (nickname(x.name) ? esc(x.description) : `<b>${esc(x.name)}</b>: ${esc(x.description)}`)).join('<br>');
  };
  countsEl.addEventListener('input', (e) => {
    const n = Math.max(0, Math.min(MAX_SEATS, Math.floor(Number(e.target.value) || 0)));
    counts.set(e.target.dataset.bot, n);
    showCounts();
  });

  api('/api/v1/bots').then((list) => {
    if (!alive) return;
    bots = list || [];
    for (const b of bots) counts.set(b.name, 0);
    if (counts.has('rusher')) counts.set('rusher', 1); else if (bots[0]) counts.set(bots[0].name, 1);
    if (counts.has('economist')) counts.set('economist', 1); else if (bots[1]) counts.set(bots[1].name, 1);
    countsEl.innerHTML = bots.map((b, i) => `
      <label class="bot-count"><input type="number" min="0" max="${MAX_SEATS}" step="1" inputmode="numeric"
        id="count-${i}" data-bot="${esc(b.name)}" value="${counts.get(b.name)}"> ${esc(botLabel(b.name, { withName: true }))}</label>`).join('');
    showCounts();
  }).catch((e) => {
    if (!alive) return;
    countsEl.innerHTML = '<p class="muted small" style="margin:0">Unavailable</p>';
    showError(`${say('Could not load house bots.', 'Could not wake the house badgers.')} ${e.message}`);
  });

  function showError(msg) { errEl.textContent = msg; errEl.hidden = !msg; }

  $('launch').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    showError('');
    const seats = picked();
    if (seats.length < 2 || seats.length > MAX_SEATS) {
      showError(say(`Pick 2 to ${MAX_SEATS} house bots in all.`, `Pick 2 to ${MAX_SEATS} house badgers in all.`));
      return;
    }
    const form = new FormData(ev.target);
    const speed = Number(form.get('speed')) || 500;
    const size = Number(form.get('size')) || null;   // Auto: the server sizes the map for the bots
    const grubs = Number(form.get('grubs')) || 100;
    btn.disabled = true;
    btn.textContent = say('Starting…', 'Digging in…');
    try {
      const summary = await api('/api/v1/exhibitions', {
        method: 'POST',
        body: { bots: seats, settings: { tickIntervalMs: speed, grubPercent: grubs, rules: chosenRules(form), ...(size ? { mapWidth: size, mapHeight: size } : {}) } },
      });
      location.hash = `#/match/${summary.matchId}`;
    } catch (e) {
      showError(e.code === 'TOO_MANY_EXHIBITIONS'
        ? `Too many ${say('exhibitions', 'scrimmages')} are running right now. Watch one below, or try again when one finishes.`
        : e.status === 429
          ? `Too many requests from this address. Wait a minute, then start the match again.`
          : `Could not start the ${say('match', 'brawl')}: ${e.message}`);
      btn.disabled = false;
      btn.textContent = say('Start match', 'Let them brawl');
    }
  });

  // ---- lists
  async function refresh() {
    const jobs = [loadLive()];
    if (cycle % 5 === 0) jobs.push(loadHistory(), loadLadder());
    cycle++;
    await Promise.allSettled(jobs);
    if (alive) timer = setTimeout(refresh, 3000);
  }

  async function loadLive() {
    const el = $('live');
    try {
      const all = await api('/api/v1/matches');
      if (!alive) return;
      // Finished matches move to "Recent results"; keep this list to what you can watch live.
      const list = all.filter((m) => m.status !== 'Completed' && !m.parentMatchId);
      // A brawl that just finished belongs in the results and may have moved the ladder: refresh them now.
      const ids = new Set(list.map((m) => m.matchId));
      if (liveIds && [...liveIds].some((id) => !ids.has(id))) {
        loadHistory();
        loadLadder();
      }
      liveIds = ids;
      const order = { Active: 0, Waiting: 1, Completed: 2 };
      list.sort((a, b) => (order[a.status] - order[b.status]) || (Date.parse(b.createdAt) - Date.parse(a.createdAt)));
      setHtml(el, list.length
        ? html`<ul class="match-list">${list.map((m) => matchRow(m))}</ul>`
        : html`<p class="empty">${say('No matches running. Start an exhibition, or point a bot at the API.', 'The field is empty. Start a scrimmage, or point a bot at the API.')}</p>`);
      $('live-updated').textContent = `updated ${new Date().toLocaleTimeString()}`;
    } catch (e) {
      if (alive) setHtml(el, html`<p class="error">Could not load live ${say('matches', 'brawls')}: ${e.message}</p>`);
    } finally {
      el.setAttribute('aria-busy', 'false');
    }
  }

  async function loadHistory() {
    const el = $('history');
    try {
      const list = await api(`/api/v1/matches/history?limit=${HISTORY_FETCH}`);
      if (!alive) return;
      setHtml(el, list.length
        ? html`<ul class="match-list">${list.map((m) => matchRow(m, { status: false }))}</ul>`
        : html`<p class="empty">${say('No finished matches yet.', "No finished brawls yet. The season hasn't started.")}</p>`);
      fitHistory();
    } catch (e) {
      if (alive) setHtml(el, html`<p class="error">Could not load results: ${e.message}</p>`);
    }
  }

  // Recent results run down the left column as far as the right column goes, and no further: the list
  // never makes the page longer on its own. Stacked on a narrow screen, it shows the first ten.
  const HISTORY_FETCH = 40, HISTORY_STACKED = 10, HISTORY_MIN = 3;
  function fitHistory() {
    const items = [...root.querySelectorAll('#history .match-list > li')];
    if (!items.length) return;
    const [left, right] = root.querySelector('.board').children;
    items.forEach((li) => { li.hidden = false; });
    if (right.getBoundingClientRect().top > left.getBoundingClientRect().top + 10) {
      items.forEach((li, i) => { li.hidden = i >= HISTORY_STACKED; });
      return;
    }
    const end = (col) => col.lastElementChild.getBoundingClientRect().bottom;
    for (let n = items.length - 1; n >= HISTORY_MIN && end(left) > end(right); n--) items[n].hidden = true;
  }
  // Refit when the right column (the leaderboard, a tab change) or the top of the left (live matches,
  // the recap card) changes height. The list itself isn't watched: hiding rows mustn't refit.
  const fitWatch = new ResizeObserver(() => fitHistory());
  fitWatch.observe(root.querySelector('.board').children[1]);
  for (const id of ['live', 'recap-card']) fitWatch.observe($(id));

  // The trailer is a still until it's played: YouTube (and its channel banner) only loads on click.
  $('promo-play').addEventListener('click', (e) => {
    const frame = document.createElement('iframe');
    frame.src = 'https://www.youtube-nocookie.com/embed/1rjdamOnF88?autoplay=1&rel=0';
    frame.title = say('NetRTS in action', 'Badger Brawl: the trailer');
    frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    frame.allowFullscreen = true;
    e.currentTarget.replaceWith(frame);
    frame.focus();
  });

  // Open on the current phase unless they've already picked a tab.
  let tabChosen = false;
  root.querySelector('.ladder-tabs').addEventListener('change', () => {
    tabChosen = true;
    loadLadder();
  });
  const phase = currentPhase().then((key) => {
    if (alive && !tabChosen) root.querySelector(`#cat-${key}`).checked = true;
  });

  let shownCategory = null;
  async function loadLadder() {
    await phase;
    const el = $('ladder');
    const category = root.querySelector('input[name="ladder-cat"]:checked')?.value || 'Practice';
    const info = CATEGORIES.find((c) => c.key === category);
    $('ladder-note').textContent = info?.note ?? '';
    // A different tab: never leave the previous tab's table showing while this one loads.
    if (category !== shownCategory) {
      shownCategory = category;
      setHtml(el, html`<p class="empty">Loading ${info?.label ?? ''}…</p>`);
    }
    try {
      const list = await api(`/api/v1/leaderboard?category=${category}`);
      if (!alive || category !== root.querySelector('input[name="ladder-cat"]:checked')?.value) return;
      // Rank changes show once a league match has gone on this ladder since they started being kept.
      const moved = list.some((p) => p.previousRank != null);
      setHtml(el, list.length ? html`
        <div class="table-scroll"><table class="ladder">
          <caption class="visually-hidden">${category === 'Practice' ? say('Players ranked by rating', 'Badgers ranked by rating') : say('Players ranked by points', 'Badgers ranked by points')}</caption>
          <thead><tr><th scope="col">#</th><th scope="col">Player</th>${category !== 'Practice'
            ? html`<th scope="col"><abbr title="League points: each bot's whole score in each heat (a bot's lowest heat of a night with two or more is dropped)">Pts</abbr></th>${SKILL_TH}<th scope="col">Rating</th>`
            : html`<th scope="col">Rating</th>${SKILL_TH}`}
            <th scope="col"><abbr title="Wins">W</abbr></th><th scope="col"><abbr title="Losses">L</abbr></th><th scope="col"><abbr title="Draws">D</abbr></th></tr></thead>
          <tbody>${list.map((p) => html`
            <tr><td class="rank-cell">${p.rank}${category !== 'Practice' ? rankMove(p, moved) : ''}</td>
              <td>${botAndOwner(p)}${p.isHouseBot ? html`<span class="tag">house</span>` : ''}</td>
              ${category !== 'Practice'
                ? html`<td class="rating">${fmt(p.points)}</td><td>${fmt(p.skill)}</td><td>${Math.round(p.rating)}</td>`
                : html`<td class="rating">${Math.round(p.rating)}</td><td>${fmt(p.skill)}</td>`}<td>${p.wins}</td><td>${p.losses}</td><td>${p.draws}</td></tr>`)}
          </tbody>
        </table></div>` : category === 'Practice'
        ? html`<p class="empty">${say('No ranked players yet.', 'No ranked badgers yet.')}</p>`
        : html`<div class="coming-soon">
            <p class="coming-soon-title">Coming soon</p>
            <p class="muted small">The ${info.label.toLowerCase()} leaderboard opens after the first ${info.label.toLowerCase()} match is played.</p>
          </div>`);
    } catch (e) {
      if (alive) setHtml(el, html`<p class="error">Could not load the leaderboard: ${e.message}</p>`);
    }
  }

  const stopRecap = showLatestRecap($('recap-card'));
  refresh();

  return () => { alive = false; clearTimeout(timer); stopRecap(); fitWatch.disconnect(); };
}

route();
