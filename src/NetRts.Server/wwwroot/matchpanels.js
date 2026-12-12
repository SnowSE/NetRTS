// The match page's panels of players: the cards beside the map and the full-screen scoreboard. Each tick
// brings new numbers for most players, so a panel is patched, not rewritten: one element per player, kept
// while its HTML is unchanged, replaced when it isn't, moved when the order changes.
import { html, slotVar, displayName, fmt, totalOf, countedPart, rankPlayers } from './util.js';
import { SNOW, say, ORE, upgradeName, hqName, housingName } from './lore.js';

/** Makes box's children match items ({ key, html }), in order, touching only what changed. */
export function patchChildren(box, items) {
  const old = new Map();
  for (const el of [...box.children]) {
    if (el.dataset.key == null) el.remove(); else old.set(el.dataset.key, el);
  }
  let at = box.firstElementChild;
  for (const { key, html: h } of items) {
    let el = old.get(String(key));
    old.delete(String(key));
    if (!el || el.shown !== h.__html) {
      const made = document.createElement('template');
      made.innerHTML = h.__html;
      const fresh = made.content.firstElementChild;
      fresh.dataset.key = key;
      fresh.shown = h.__html;
      if (el) { if (at === el) at = fresh; el.replaceWith(fresh); }
      el = fresh;
    }
    if (el === at) at = at.nextElementSibling; else box.insertBefore(el, at);
  }
  for (const el of old.values()) el.remove();
}

/**
 * Whether el is in the window, kept up to date; onShow runs when it comes into view. Until the browser
 * has looked, it counts as shown.
 */
export function onScreen(el, scope, onShow) {
  const seen = { shown: true };
  if (!('IntersectionObserver' in window)) return seen;
  const io = new IntersectionObserver(([entry]) => {
    const was = seen.shown;
    seen.shown = entry.isIntersecting;
    if (seen.shown && !was) onShow();
  }, { rootMargin: '200px' });
  io.observe(el);
  scope.cleanup(() => io.disconnect());
  return seen;
}

const badge = (cls, text) => html`<span class="badge ${cls}">${text}</span>`;
const winnerBadge = () => badge('won', say('Winner', 'Top Badger'));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The cards: list is the players in seat order (from the live state, the result or the summary; pending:
 * true before the match starts); result(p) their final numbers, if known; label(p) their name as the page
 * shows it; winnerId only once the match is decided.
 */
export function renderPlayerCards(box, list, { result, label, winnerId }) {
  // Five or more players: compact cards that wrap, so sixteen fit beside the map.
  const many = list.length > 4;
  box.classList.toggle('players-many', many);
  patchChildren(box, list.map((p) => {
    const r = result(p);
    const score = p.score || r?.score;
    const won = winnerId && p.playerId === winnerId;
    const head = (out) => html`<h3>${label(p)}${p.eliminated ? badge('dead', out) : ''}${won ? winnerBadge() : ''}</h3>`;
    if (many) {
      return { key: p.slot, html: html`
      <article class="player compact ${p.eliminated ? 'out' : ''}" style="--pc:${slotVar(p.slot)}" aria-label="${displayName(p.name)}">
        ${head(say('Out', 'Hibernating'))}
        <p class="counts">Score ${score ? fmt(totalOf(score)) : '–'}</p>
        <p class="counts">${typeof p.resources === 'number' ? `${fmt(p.resources)} ${ORE} · ${p.unitCount} units` : `– ${ORE}`}</p>
      </article>` };
    }
    const counted = score && countedPart(score);
    return { key: p.slot, html: html`
      <article class="player ${p.eliminated ? 'out' : ''}" style="--pc:${slotVar(p.slot)}" aria-label="${displayName(p.name)}">
        <div class="player-top">
          ${head(say('Eliminated', 'Hibernating'))}
          ${typeof p.resources === 'number' ? html`<span class="ore-count" title="${say('Ore in the bank', 'Grubs in the larder')}">${fmt(p.resources)} ${ORE}</span>` : ''}
        </div>
        ${SNOW ? html`<p class="counts">Home: ${hqName(p.slot)} · Lives in ${housingName(p.slot)}</p>` : ''}
        ${typeof p.unitCount === 'number' ? html`<p class="counts">${plural(p.unitCount, say('unit', 'badger'))}, ${plural(p.buildingCount, 'building')}${typeof p.incomePerMinute === 'number' ? html` · <span title="${say('Ore', 'Grubs')} banked in the last 60 ticks (one minute at normal speed)">${fmt(p.incomePerMinute)} ${ORE}/min</span>` : ''}</p>` : ''}
        ${r ? html`<p class="counts">${r.unitsProduced} ${say('units built', 'badgers trained')}, ${r.unitsLost} lost, ${r.unitsKilled} ${say('kills', 'bowled over')}, ${r.buildingsDestroyed} buildings ${say('razed', 'flattened')}, ${r.buildingsLost} lost</p>` : ''}
        ${p.pending ? html`<p class="counts">${say('Waiting for the match to start', 'Waiting for the opening whistle')}</p>` : ''}
        <dl class="stats">
          <div><dt>Destruction</dt><dd>${fmt(score?.destruction)}</dd></div>
          <div><dt>${counted?.label ?? 'Economy'}</dt><dd>${fmt(counted?.value)}</dd></div>
          <div><dt>Survival</dt><dd>${fmt(score?.survival)}</dd></div>
          <div class="total"><dt>Total</dt><dd>${score ? fmt(totalOf(score)) : '–'}</dd></div>
        </dl>
        ${p.upgrades?.length ? html`<ul class="upgrades" aria-label="Upgrades">${p.upgrades.map((u) => html`<li>${upgradeName(u)}</li>`)}</ul>` : ''}
      </article>` };
  }));
}

/** The director's score strip: one line in the film's top bar, the leaders still in the match, by score. */
export function renderScoreStrip(box, list, { result }) {
  const scoreOf = (p) => p.score || result(p)?.score;
  patchChildren(box, rankPlayers(list, scoreOf).filter(({ p }) => !p.eliminated).slice(0, 6).map(({ p, total }) => ({
    key: p.slot,
    html: html`<span class="strip-player" style="--pc:${slotVar(p.slot)}">${displayName(p.name)} <b>${fmt(total)}</b></span>`,
  })));
}

/** The full-screen scoreboard: everyone ranked by total score, eliminated players last. */
export function renderScoreboard(tbody, list, { result, winnerId }) {
  const scoreOf = (p) => p.score || result(p)?.score;
  const num = (v) => (typeof v === 'number' ? fmt(v) : '–');
  patchChildren(tbody, rankPlayers(list, scoreOf).map(({ p, total }, i) => {
    const score = scoreOf(p);
    return { key: p.slot, html: html`
      <tr class="${p.eliminated ? 'out' : ''}" style="--pc:${slotVar(p.slot)}">
        <td class="rank">${i + 1}</td>
        <th scope="row">
          <span class="pname">${displayName(p.name)}</span>
          ${winnerId && p.playerId === winnerId ? winnerBadge() : ''}
          ${score ? html`<span class="breakdown">D ${fmt(score.destruction)} · ${countedPart(score).short} ${fmt(countedPart(score).value)} · S ${fmt(score.survival)}</span>` : ''}
        </th>
        <td class="num board-score">${fmt(total)}</td>
        <td class="num x">${num(p.resources)}</td>
        <td class="num x">${num(p.unitCount)}</td>
        <td class="num x">${num(p.buildingCount)}</td>
        <td class="num xx">${num(p.incomePerMinute)}</td>
      </tr>` };
  }));
}
