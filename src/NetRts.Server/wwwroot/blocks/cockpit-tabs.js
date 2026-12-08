// The cockpit on a phone: Watch and Rules tabs instead of one long page. Watch fills the screen with the
// match, what your rules are doing right now and your switches; Rules is the editor, with the match still
// playing in a small window in the corner (tap it to go back). The tab bar says how many rules are firing.
// A link swaps to the old layout (the match on top, the rules under it) and back; the choice is remembered.
// Wider screens keep the side-by-side cockpit whichever layout is picked.
import { html, setHtml } from '../util.js';
import { prefs, setPref } from './store.js';

const PHONE = '(max-width: 900px)';
const SHOWN = 3;   // rules in the "right now" list

/**
 * root: the cockpit (.bb-cockpit). scope: its mountScope. Returns { update(status, summary) } for the
 * cockpit to call as its status and summary come in.
 */
export function phoneTabs(root, scope) {
  const phone = window.matchMedia(PHONE);
  const $ = (id) => root.querySelector(`#${id}`);
  let tabs = (prefs().cockpitLayout ?? 'tabs') === 'tabs';
  let tab = null;          // 'watch' or 'rules'; null until the match says which to start on
  let picked = false;      // the player chose a tab, so the cockpit stops choosing for them

  function apply() {
    root.classList.toggle('tabs', tabs);
    root.dataset.tab = tab ?? 'watch';
    for (const b of root.querySelectorAll('[data-tab-to]')) b.setAttribute('aria-selected', String(b.dataset.tabTo === root.dataset.tab));
    $('bb-layout').textContent = tabs ? 'Use the old layout' : 'Try the new layout: Watch and Rules tabs';
    placeCoach();
  }

  /** The first-match coach sits over the match, except on the Rules tab, where it heads the rules. */
  function placeCoach() {
    const card = root.querySelector('.bb-coach');
    if (!card) return;
    const inRules = tabs && phone.matches && root.dataset.tab === 'rules';
    const home = inRules ? $('bb-coach-slot') : root.querySelector('.bb-3d-wrap');
    if (card.parentElement !== home) home.append(card);
  }

  function show(to) {
    tab = to;
    picked = true;
    apply();
    if (to === 'rules') $('bb-left').scrollTop = 0;
  }

  /** What each rule is doing this tick, firing first, then the ones held up. */
  function renderNow(status) {
    const rules = (status?.rules ?? []).map((r, i) => ({ ...r, n: i + 1 })).filter((r) => r.state === 'firing' || r.state === 'waiting');
    rules.sort((a, b) => (a.state === b.state ? a.n - b.n : a.state === 'firing' ? -1 : 1));
    setHtml($('bb-now-rules'), rules.length
      ? html`${rules.slice(0, SHOWN).map((r) => html`<li data-state="${r.state}"><b>${r.n}</b><span>${r.why}</span></li>`)}${rules.length > SHOWN ? html`<li class="bb-now-more">and ${rules.length - SHOWN} more on the Rules tab</li>` : ''}`
      : html`<li class="bb-now-more">No rule is doing anything this tick.</li>`);
    const firing = rules.filter((r) => r.state === 'firing').length;
    const badge = $('bb-tab-firing');
    badge.hidden = !firing;
    badge.textContent = `${firing} firing`;
  }

  function update(status, summary) {
    // Waiting for players: start on Rules, where Start now is. Once it's playing, the match (unless they picked).
    if (!picked && summary) {
      const start = summary.status === 'Waiting' ? 'rules' : 'watch';
      if (start !== tab) { tab = start; apply(); }
    }
    root.classList.toggle('over', summary?.status === 'Completed');
    if (status) renderNow(status);
  }

  scope.on(root, 'click', (e) => {
    const b = e.target.closest('[data-tab-to], #bb-layout');
    if (!b) return;
    if (b.id === 'bb-layout') {
      tabs = !tabs;
      setPref('cockpitLayout', tabs ? 'tabs' : 'stack');
      apply();
      if (tabs) window.scrollTo(0, 0);
    } else show(b.dataset.tabTo);
  });
  scope.on(phone, 'change', placeCoach);
  apply();
  return { update, placeCoach };
}

/** The tab bar, the "right now" box over the match and the window back to it, for the cockpit's markup. */
export const tabBarHtml = () => html`
  <nav class="bb-tabbar" role="tablist" aria-label="The match or your rules">
    <button type="button" role="tab" data-tab-to="watch" aria-controls="bb-right">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>
      Watch
    </button>
    <button type="button" role="tab" data-tab-to="rules" aria-controls="bb-left">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>
      Rules <span class="bb-tab-badge" id="bb-tab-firing" hidden></span>
    </button>
  </nav>`;

export const nowHtml = () => html`
  <section class="bb-now" aria-labelledby="bb-now-h">
    <div class="bb-now-box hud-dark">
      <h2 id="bb-now-h">Your rules right now</h2>
      <ol class="bb-now-rules" id="bb-now-rules" aria-live="off"></ol>
    </div>
    <div class="bb-switches" id="bb-now-switches"></div>
  </section>
  <button type="button" class="bb-pip" data-tab-to="watch" aria-label="Back to the match"><span>LIVE</span></button>`;
