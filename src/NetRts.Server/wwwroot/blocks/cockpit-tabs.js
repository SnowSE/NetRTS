// The cockpit on a phone: a game screen instead of a web page. The site's top bar and footer go; a Snow-blue
// match bar (back, who you're playing, your strategy's version, the clock, ⋯) sits on top, and Watch and
// Rules tabs at the bottom, with your switches docked just above them on both. Watch is the match with one
// line of stats over it and one line for the rule that matters most right now; Rules is the phone's rule
// list (phone-editor.js), and its tab has a dot per rule (green firing, yellow waiting) so you can see what's
// firing while you watch. Turned sideways, the tabs become a rail down the left.
// The old layout (the match on top, the rules under it) is in ⋯; the choice is remembered.
import { html, raw, setHtml, patchHtml, displayName, fmt, rankPlayers } from '../util.js';
import { prefs, setPref, player } from './store.js';
import { createSheets } from '../sheets.js';
import { matchClock, clockText } from '../matchui.js';
import { statsHtml } from './phone-editor.js';
import { ruleTitle, shortWhy } from './rule-words.js';

const PHONE = '(max-width: 900px)';
const DOTS = 16;   // rule dots on the tab, then "+n"
const svg = (d, w = 22) => raw(`<svg width="${w}" height="${w}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`);
const EYE = '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
const LIST = '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>';
const BACK = '<path d="M15 5l-7 7 7 7"/>';
const MORE = '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>';
const TROPHY = '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>';

/** "1st", "2nd", ... */
const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
const markup = (h) => h?.__html ?? h ?? '';

/**
 * root: the cockpit (.bb-cockpit). scope: its mountScope. Callbacks from the cockpit:
 * onMode() the phone layout came or went; onRule(i) open rule i's sheet; menu() the ⋯ sheet's choices;
 * stats() the Stats sheet's markup. Returns { update(status, summary, state), phone(), show(tab), sheets,
 * snack(msg, action), setTabs(on) }.
 */
export function phoneTabs(root, scope, { onMode = () => {}, onRule = () => {}, menu = () => [], stats = () => '' } = {}) {
  const phone = window.matchMedia(PHONE);
  const $ = (id) => root.querySelector(`#${id}`);
  let tabs = (prefs().cockpitLayout ?? 'tabs') === 'tabs';
  let tab = null;          // 'watch' or 'rules'; null until the match says which to start on
  let picked = false;      // the player chose a tab, so the cockpit stops choosing for them
  let shownRule = null;    // the rule on the Watch tab's rule line

  // The ⋯ menu, the Stats sheet, the building you tapped, and the snackbar: one sheet at a time.
  const wrap = Object.assign(document.createElement('div'), { className: 'sheet-wrap bb-sheets', hidden: true });
  const toastEl = Object.assign(document.createElement('div'), { className: 'sheet-toast bb-snack', hidden: true });
  toastEl.setAttribute('role', 'status');
  document.body.append(wrap, toastEl);
  const sheets = createSheets(wrap, toastEl, scope);
  scope.on(wrap, 'click', (e) => {
    const b = e.target.closest('button[data-a]');
    sheets.actions[b?.dataset.a]?.(b.dataset.v);
  });
  scope.cleanup(() => { wrap.remove(); toastEl.remove(); });

  const isPhone = () => tabs && phone.matches;
  let was = isPhone();

  function apply() {
    root.classList.toggle('bb-tabbed', tabs);
    document.documentElement.classList.toggle('bb-phone-tabs', isPhone());
    if (isPhone() !== was) { was = isPhone(); onMode(); }
    root.dataset.tab = tab ?? 'watch';
    for (const b of root.querySelectorAll('[data-tab-to][role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.tabTo === root.dataset.tab));
    $('bb-layout').hidden = tabs;
  }

  function show(to) {
    tab = to;
    picked = true;
    apply();
  }

  function setTabs(on) {
    tabs = on;
    setPref('cockpitLayout', on ? 'tabs' : 'stack');
    apply();
    window.scrollTo(0, 0);
  }

  // ---- the match bar

  function renderBar(status, summary, state) {
    const me = player()?.playerId;
    const others = (summary?.players ?? []).filter((p) => p.playerId !== me);
    $('bb-mb-who').textContent = !summary ? 'Loading…' : !others.length ? 'Waiting for players'
      : others.length > 3 ? `vs ${others.length} others` : `vs ${others.map((p) => displayName(p.name)).join(', ')}`;
    const versions = status?.versions?.length ?? 0;
    $('bb-mb-sub').textContent = status
      ? `${status.programName || 'Strategy'} · ${summary?.status === 'Completed' ? `${versions} version${versions === 1 ? '' : 's'}` : `v${status.version} playing`}`
      : '';
    const { tick, pct, msLeft } = matchClock({ state, summary, atLeast: status?.tick ?? 0 });
    const over = summary?.status === 'Completed';
    const waiting = summary?.status === 'Waiting';
    const clock = over ? fmt(tick) : waiting ? `${summary.players.length}/${summary.maxPlayers}` : clockText(msLeft);
    const note = over ? 'Final tick' : waiting ? 'Waiting' : 'Live · left';
    for (const el of root.querySelectorAll('.bb-clock-now')) el.textContent = clock;
    for (const el of root.querySelectorAll('.bb-clock-note')) { el.textContent = note; el.dataset.state = summary?.status ?? ''; }
    $('bb-mb-prog').style.width = `${over ? 100 : pct}%`;
  }

  // ---- Watch: the stat line and the rule line

  function renderStatLine(status, state) {
    setHtml($('bb-sl-stats'), statsHtml(status?.stats));
    const mine = rankPlayers(state?.players).find((r) => r.p.slot === status?.slot);
    setHtml($('bb-sl-rank'), mine ? html`${svg(TROPHY, 16)}<span>${ordinal(mine.rank)} · ${fmt(mine.total)}</span>` : '');
    sheets.refresh('stats', markup(stats()));
  }

  /** The rule that matters most this second: the first firing, else the first held up. */
  function renderRuleLine(status, summary) {
    const box = $('bb-rl');
    const rules = (status?.rules ?? []).map((s, i) => ({ ...s, i }));
    const firing = rules.filter((r) => r.state === 'firing');
    const waiting = rules.filter((r) => r.state === 'waiting');
    const top = firing[0] ?? waiting[0];
    shownRule = top?.i ?? null;
    box.hidden = !status || summary?.status === 'Completed';
    const prog = status?.program?.rules ?? [];
    const f = firing.length - (top?.state === 'firing' ? 1 : 0);
    const w = waiting.length - (top?.state === 'waiting' ? 1 : 0);
    // Patched, not redrawn: a status comes in every second or so, and a tap shouldn't land on a button
    // that's just been swapped out.
    patchHtml(box, html`
      <button type="button" class="bb-rl-main" data-rl="rule" ${top ? '' : 'disabled'}>
        ${top ? html`<span class="bb-nb" data-state="${top.state}" aria-hidden="true">${top.i + 1}</span>` : ''}
        <span class="bb-rl-t"><b>${top ? shortWhy(top.why) : 'No rule is doing anything this second'}</b><small>${top ? html`Rule ${top.i + 1}: ${ruleTitle(prog[top.i])}` : 'Each one is waiting for its “when”.'}</small></span>
      </button>
      <button type="button" class="bb-rl-more" data-tab-to="rules" aria-label="All your rules: ${firing.length} firing, ${waiting.length} waiting">
        ${f ? html`<i class="firing" aria-hidden="true"></i>${f}` : ''}${w ? html`<i class="waiting" aria-hidden="true"></i>${w}` : ''}<span aria-hidden="true">›</span>
      </button>`);
  }

  // ---- the dock and the tabs

  function renderDock(status, summary) {
    const sw = Object.entries(status?.switches ?? {});
    const dock = $('bb-dock');
    dock.hidden = !sw.length || summary?.status === 'Completed';
    root.classList.toggle('docked', !dock.hidden);
    patchHtml(dock, html`${sw.map(([name, on]) => html`<button type="button" class="bb-sw${on ? ' on' : ''}" data-switch="${name}" aria-pressed="${String(on)}"><span class="k" aria-hidden="true"></span>${name}</button>`)}`);
  }

  function renderDots(status, summary) {
    const over = summary?.status === 'Completed';
    const rules = status?.rules ?? [];
    const dots = $('bb-tab-dots');
    const btn = $('bb-tab-rules');
    if (over || !rules.length) {
      dots.textContent = over ? `${rules.length} rule${rules.length === 1 ? '' : 's'}` : '';
      btn.setAttribute('aria-label', 'Rules');
      return;
    }
    setHtml(dots, html`${rules.slice(0, DOTS).map((r) => html`<i class="${r.state}"></i>`)}${rules.length > DOTS ? html`<small>+${rules.length - DOTS}</small>` : ''}`);
    const n = (s) => rules.filter((r) => r.state === s).length;
    btn.setAttribute('aria-label', `Rules: ${n('firing')} firing, ${n('waiting')} waiting`);
  }

  function update(status, summary, state) {
    // Waiting for players: start on Rules, where Start now is; the coached first match too, where the coach
    // is. Once it's playing, the match (unless they picked).
    if (!picked && summary) {
      const coached = root.querySelector('.bb-coach:not([hidden])');
      const start = summary.status === 'Waiting' || coached ? 'rules' : 'watch';
      if (start !== tab) { tab = start; apply(); }
      if (coached) picked = true;   // and it stays there when the coach is done
    }
    const over = summary?.status === 'Completed';
    root.classList.toggle('over', over);
    $('bb-tab-watch-note').textContent = over ? 'Final' : summary?.status === 'Waiting' ? 'Waiting' : 'Live';
    renderBar(status, summary, state);
    renderStatLine(status, state);
    renderRuleLine(status, summary);
    renderDock(status, summary);
    renderDots(status, summary);
  }

  scope.on(root, 'click', (e) => {
    const b = e.target.closest('[data-tab-to], #bb-layout, [data-rl], #bb-sl, [data-menu]');
    if (!b) return;
    if (b.id === 'bb-layout') setTabs(true);
    else if (b.dataset.tabTo) show(b.dataset.tabTo);
    else if (b.dataset.rl === 'rule' && shownRule != null) onRule(shownRule);
    else if (b.id === 'bb-sl') sheets.panel('Your stats', markup(stats()), 'stats');
    else if ('menu' in b.dataset) sheets.list('This match', menu());
  });
  scope.on(phone, 'change', apply);
  scope.cleanup(() => document.documentElement.classList.remove('bb-phone-tabs'));
  apply();
  return {
    update, show, sheets, setTabs,
    phone: isPhone,
    snack: (msg, action) => sheets.toast(msg, action),
  };
}

/** The match bar over both tabs (a phone only). */
export const matchBarHtml = () => html`
  <header class="bb-mbar">
    <a class="bb-mb-ib" href="#/blocks" aria-label="Back to my strategies">${svg(BACK, 24)}</a>
    <div class="bb-mb-who"><b id="bb-mb-who">Loading…</b><small id="bb-mb-sub"></small></div>
    <div class="bb-mb-clock"><b class="bb-clock-now"></b><small class="bb-clock-note"></small></div>
    <button type="button" class="bb-mb-ib" data-menu aria-label="More: sound, picture, versions, give up">${svg(MORE, 24)}</button>
    <span class="bb-mb-prog" id="bb-mb-prog" aria-hidden="true"></span>
  </header>`;

/** Over the match on Watch (a phone only): the stat line at the top, the rule line at the bottom. */
export const watchLinesHtml = () => html`
  <button type="button" class="bb-sl hud-dark" id="bb-sl" aria-label="Your stats and the scoreboard">
    <span class="bb-sl-clock"><b class="bb-clock-now"></b><small class="bb-clock-note"></small></span>
    <span class="bb-sl-stats" id="bb-sl-stats"></span>
    <span class="bb-sl-rank" id="bb-sl-rank"></span>
  </button>
  <div class="bb-rl hud-dark" id="bb-rl" hidden></div>`;

/** The switch dock, then the tab bar (sideways: a rail with back and ⋯ too). */
export const tabBarHtml = () => html`
  <div class="bb-dock" id="bb-dock" role="group" aria-label="Your switches" hidden></div>
  <nav class="bb-tabbar" aria-label="The match or your rules">
    <a class="bb-rail-only" href="#/blocks" aria-label="Back to my strategies">${svg(BACK, 24)}</a>
    <button type="button" role="tab" data-tab-to="watch" aria-controls="bb-right">
      <span class="l">${svg(EYE)}Watch</span><small id="bb-tab-watch-note">Live</small>
    </button>
    <button type="button" role="tab" data-tab-to="rules" aria-controls="bb-left" id="bb-tab-rules">
      <span class="l">${svg(LIST)}Rules</span><span class="bb-dots" id="bb-tab-dots" aria-hidden="true"></span>
    </button>
    <span class="bb-rail-only bb-rail-sp" aria-hidden="true"></span>
    <button type="button" class="bb-rail-only" data-menu aria-label="More: sound, picture, versions, give up">${svg(MORE, 24)}</button>
  </nav>`;
