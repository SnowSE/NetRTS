// #/spring-rules: what changes when the spring rules replace classic, as a rulebook sheet: a blue masthead,
// then a card per change with a small before/after picture. Every number comes from the two rule sets
// (GET /api/v1/rulesets/{name}), so the page can't drift from the game.
import { api, html, setHtml, fmt, mountScope } from './util.js';
import { GAME, ORE, say, plainBuildingName, unitName, upgradeName } from './lore.js';
import { ruleSets, rolloutLine, springIsDefault, SPRING } from './rulesets.js';

const building = (rules, type) => rules.buildings.find((b) => b.type === type) ?? {};
const upgrade = (rules, type) => rules.upgrades.find((u) => u.type === type) ?? {};
const unit = (rules, type) => rules.units.find((u) => u.type === type) ?? {};
/** The first whole number in an upgrade's effect ("+2 armor for...", "...every 2 ticks..."). */
const effectNumber = (u, pattern = /(\d+)/) => Number(u.effect?.match(pattern)?.[1] ?? 0);

/** Most of a type that fits in one cell. */
const fits = (cap, occupancy) => Math.floor(cap / occupancy);

/** Damage of one hit after armor, with a percent bonus before armor (as the engine does it). */
const hit = (damage, armor, bonus = 0) => Math.max(1, Math.floor((damage * (100 + bonus)) / 100) - armor);

// ---- the small pictures

/** A row of ticks, a shot on every `every`th. */
const strip = (every, n = 12) => html`<span class="sp-strip">${Array.from({ length: n }, (_, i) => html`<i class="${i % every === 0 ? 'on' : ''}"></i>`)}</span>`;

/** A 3×3 of cells: the middle one and the ring around it. */
const blast = (middle, ring, label, dig = false) => html`<div class="sp-blast${dig ? ' dig' : ''}" role="img" aria-label="${label}">
  ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (i === 4 ? html`<span class="hit">${middle}</span>` : html`<span>${ring}</span>`))}</div>`;

/** A path of steps, the hot one highlighted. */
const path = (steps) => html`<div class="sp-path">${steps.map(([text, hot], i) => html`${i ? html`<em aria-hidden="true">→</em>` : ''}<span class="${hot ? 'hot' : ''}">${text}</span>`)}</div>`;

const table = (head, rows) => html`<div class="sp-scroll"><table class="sp-table">
  <thead><tr>${head.map((h) => html`<th>${h}</th>`)}</tr></thead>
  <tbody>${rows.map((r) => html`<tr>${r.map((c, i) => html`<td class="${i ? 'num' : ''}">${c}</td>`)}</tr>`)}</tbody></table></div>`;

/** "a Soldier", "an Archer". */
const a = (name) => `${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name}`;

const was = (before, after) => html`<span class="sp-was">${before}</span> <b class="num">${after}</b>`;

/** The changes, by theme: [heading, subtitle, cards]. A card: { title, fresh, body: [html...] }. c = classic, s = spring. */
function changes(c, s) {
  const cap = s.cellCapacity;
  const occ = Object.fromEntries(s.units.filter((u) => u.occupancy).map((u) => [u.type, u.occupancy]));
  const fillWorkers = occ.Worker ? Math.min(2, fits(cap, occ.Worker)) : 0;
  const fillSoldiers = occ.Soldier ? fits(cap - (fillWorkers * occ.Worker), occ.Soldier) : 0;
  const tower = building(s, 'GuardTower'), oldTower = building(c, 'GuardTower');
  const rapid = upgrade(s, 'RapidFire');
  const rapidEvery = effectNumber(rapid, /every (\d+)/) || tower.attackCooldown;
  const siege = upgrade(s, 'SiegeEngineering'), oldSiege = upgrade(c, 'SiegeEngineering');
  const fort = effectNumber(upgrade(s, 'Fortify1')), oldFort = effectNumber(upgrade(c, 'Fortify1'));
  const farm = s.farm;
  const counters = s.counters ?? [];
  const sample = counters.find((k) => k.attacker === 'Archer') ?? counters[0];
  const barracks = building(s, 'Barracks');

  return [
    ['Space', 'how many units fit in one cell', [
      cap && {
        title: `Every cell holds ${cap} points`,
        body: [
          html`<p>Each unit takes room in the cell it ends a tick in, walking or standing. Types mix freely, and every player shares the same ${cap}.</p>`,
          table(['Unit', 'Takes', 'Most in a cell'], s.units.filter((u) => u.occupancy).map((u) => [unitName(u.type), u.occupancy, fits(cap, u.occupancy)])),
          fillSoldiers > 0 ? html`<div class="sp-cellfill" role="img" aria-label="One full cell">
            ${Array.from({ length: fillWorkers * occ.Worker }, () => html`<span class="w">W</span>`)}${Array.from({ length: fillSoldiers * occ.Soldier }, () => html`<span class="s">S</span>`)}</div>
            <p class="sp-legend">A full cell: ${fillWorkers} workers (${occ.Worker} points each) and ${fillSoldiers} soldiers.</p>` : '',
        ],
      },
      cap && {
        title: 'First in keeps the cell',
        body: [
          path([['Cell is full'], ['Newcomer is bumped', true], ['Nearest cell with room']]),
          html`<p>Units already in a cell are never pushed out, so armies spread out on the march. When two players’ units arrive together and don’t all fit, they take turns, one each, and who goes first moves round the table every time.</p>`,
        ],
      },
      s.minersPerEdge && {
        title: `${s.minersPerEdge} dig from each cell`,
        body: [
          html`<div class="sp-row">${blast(ORE, s.minersPerEdge, `A ${ORE} patch with ${s.minersPerEdge} digging spots on each cell around it`, true)}
            <p>${s.minersPerEdge} workers dig from each cell beside a patch, and others there wait their turn. A worker leaving to drop off gives up its spot.</p></div>`,
          html`<p>A worker bumped away looks within sight for a free spot, and stops if there isn’t one.</p>`,
        ],
      },
    ]],
    [say('Ore', 'Grubs'), 'where your income comes from', [
      farm && {
        title: `Farms: the ${plainBuildingName('Farm')}`,
        body: [
          html`<p>A building that grows ${ORE}. Workers dig it from the cells around it, like a patch. When it runs dry, send a worker back to replant it.</p>`,
          table([plainBuildingName('Farm'), ''], [
            ['Cost to build', fmt(building(s, 'Farm').cost)],
            [`${say('Ore', 'Grubs')} per crop`, fmt(farm.grubs)],
            ['Dug per worker per tick', html`${farm.gatherPerTick} <span class="muted">(a patch: ${s.economy.gatherPerTick})</span>`],
            ['Cost to replant', fmt(farm.replantCost)],
          ]),
          path([['Build it'], ['Dig it'], ['It runs dry', true], ['Replant (pay again)']]),
          html`<p>Less per worker than a fresh patch, but it keeps you going once home runs dry: dig in and hold out.</p>`,
        ],
      },
      s.spoilsPercent && {
        title: 'Spoils of war',
        body: [
          html`<p>Flatten an enemy building and bank ${s.spoilsPercent}% of what it cost, if you have the storage.</p>`,
          html`<div class="sp-split"><span class="keep" style="flex-basis:${s.spoilsPercent}%">You get ${s.spoilsPercent}%</span><span class="lost">gone</span></div>`,
          html`<p>Flatten ${a(plainBuildingName('Barracks'))} (${fmt(barracks.cost)}) and you get ${fmt(Math.floor((barracks.cost * s.spoilsPercent) / 100))} ${ORE}.</p>`,
        ],
      },
    ]],
    ['Fight', 'which unit beats which', [
      counters.length && {
        title: 'Units counter units',
        fresh: true,
        body: [
          html`<p>Some units hit others ${counters[0].bonusPercent}% harder, before armor. One way only: the other side hits back as usual.</p>`,
          html`<div class="sp-cycle">${counters.map((k) => html`<span>${unitName(k.attacker)}</span><em>beats</em><span>${unitName(k.target)}</span>`)}</div>`,
          sample ? table(['Example', 'Now', 'Spring'], [
            [`${unitName(sample.attacker)} hits ${a(unitName(sample.target))}`, hit(unit(c, sample.attacker).damage, unit(c, sample.target).armor), hit(unit(s, sample.attacker).damage, unit(s, sample.target).armor, sample.bonusPercent)],
            [`${unitName(sample.target)} hits ${a(unitName(sample.attacker))}`, hit(unit(c, sample.target).damage, unit(c, sample.attacker).armor), hit(unit(s, sample.target).damage, unit(s, sample.attacker).armor)],
          ]) : '',
          html`<p>Bring the right mix, or bring the units that beat theirs.</p>`,
        ],
      },
    ]],
    ['Defense', 'holding your ground', [
      {
        title: `The ${plainBuildingName('GuardTower')} fires every ${tower.attackCooldown} ticks`,
        body: [
          html`<p>It costs more too: ${was(fmt(oldTower.cost), fmt(tower.cost))}. A new class, ${upgradeName('RapidFire')} (${fmt(rapid.cost)} ${ORE}), gets it firing every ${rapidEvery}.</p>`,
          html`<div class="sp-ticks" role="img" aria-label="Shots over 12 ticks">
            <span>Now</span>${strip(oldTower.attackCooldown)}
            <span>Spring</span>${strip(tower.attackCooldown)}
            <span>+ ${upgradeName('RapidFire')}</span>${strip(rapidEvery)}</div>
            <p class="sp-legend">Each square is a tick; orange is a shot (${tower.damage} damage).</p>`,
        ],
      },
      s.towerSplashPercent && {
        title: `${plainBuildingName('GuardTower')} shots splash`,
        fresh: true,
        body: [
          html`<div class="sp-row">${blast('100%', `${s.towerSplashPercent}%`, 'Full damage to the target, part to every enemy unit around it')}
            <p>Each shot hits its target in full, and every other enemy unit in the cells around it for ${s.towerSplashPercent}% (before armor).</p></div>`,
          html`<p>A few raiders slip past; a packed army pays for every shot. Spread out, or bring ${unitName('Trebuchet')}s, which outrange it.</p>`,
        ],
      },
      fort !== oldFort && {
        title: 'Tougher buildings',
        body: [
          html`<p>The building armor classes now give ${fort === oldFort * 2 ? 'twice' : `${fort / (oldFort || 1)} times`} the armor.</p>`,
          table(['Building armor', 'Now', 'Spring'], [
            [upgradeName('Fortify1'), `+${oldFort}`, `+${fort}`],
            [`+ ${upgradeName('Fortify2')}`, `+${oldFort * 2}`, `+${fort * 2}`],
          ]),
          html`<p>Every hit on a building does damage minus armor, so +${fort * 2} takes ${fort * 2} off every soldier’s swing.</p>`,
        ],
      },
    ]],
    ['Siege', unitName('Trebuchet'), [
      siege.cost !== oldSiege.cost && {
        title: `${unitName('Trebuchet')}s sooner`,
        body: [
          path([[plainBuildingName('TechLab')], [html`${upgradeName('SiegeEngineering')} ${was(fmt(oldSiege.cost), fmt(siege.cost))}`, true], [plainBuildingName('SiegeWorkshop')], [unitName('Trebuchet')]]),
          html`<p>Research takes ${siege.researchTicks} ticks (was ${oldSiege.researchTicks}).</p>`,
        ],
      },
      s.shellSplashPercent && {
        title: 'Shells splash',
        body: [
          html`<div class="sp-row">${blast('100%', `${s.shellSplashPercent}%`, 'Shell damage: full on the target cell, part on the eight around it')}
            <p>A shell still hits everything on the cell it lands on, and now enemies on the 8 cells around it for ${s.shellSplashPercent}%.</p></div>`,
        ],
      },
    ]],
    ['At the clock', 'when nobody is out by the tick limit', [
      s.scoreNetWorth && {
        title: 'Score what you own',
        body: [
          table(['Score part', 'Now', 'Spring'], [
            ['Destruction: what you flattened', '✓', '✓'],
            ['Survival: your units and buildings', '✓', '✓'],
            [`Every ${say('bit of ore', 'grub')} you ever dug`, '✓', 'tiebreak'],
            [`${say('Ore', 'Grubs')} in your bank now`, '–', '✓'],
          ]),
          html`<p>What you dug used to count twice: once dug, again as what it bought. Now a ${say('miner', 'badger')} that digs and sits no longer wins on the clock.</p>`,
        ],
      },
    ]],
  ].map(([heading, sub, cards]) => [heading, sub, cards.filter(Boolean)]).filter(([, , cards]) => cards.length);
}

export function mountSpring(root) {
  document.title = `Spring rules · ${GAME}`;
  const scope = mountScope();
  setHtml(root, html`<p class="empty">Loading the rules…</p>`);

  scope.wait(Promise.all([ruleSets(), api('/api/v1/rulesets/classic'), api(`/api/v1/rulesets/${SPRING}`)]))
    .then(([sets, classic, spring]) => {
      const live = springIsDefault(sets);
      setHtml(root, html`
        <article class="spring-page">
          <header class="sp-band">
            <p class="sp-eyebrow">${GAME} · Spring 2027</p>
            <h1>${live ? 'The spring rules' : 'New rules for the spring'}</h1>
            <p class="sp-lede">${rolloutLine(sets)}</p>
            <p class="sp-draft">Draft · the numbers may still change before the season</p>
            ${live ? '' : html`<p>Try them now: choose <b>Spring 2027 (draft)</b> under Rules when you start an exhibition on the
              <a href="#/">home page</a> or host a match from your <a href="#/account">account</a>.</p>`}
          </header>
          ${changes(classic, spring).map(([heading, sub, cards]) => html`
            <section>
              <h2>${heading} <small>${sub}</small></h2>
              <div class="sp-grid">
                ${cards.map((card) => html`<div class="sp-card">
                  <span class="sp-chip${card.fresh ? ' new' : ''}">${card.fresh ? 'New in December' : 'Spring 2027'}</span>
                  <h3>${card.title}</h3>
                  ${card.body}
                </div>`)}
              </div>
            </section>`)}
          <aside class="sp-bot">
            <h2>For your ${say('bot', 'badger')}</h2>
            <ul>
              <li>The API stays at <code>/api/v1</code> and every command works the same.</li>
              <li>Read the numbers for the match you’re in from <code>GET /api/v1/matches/{id}/rules</code>, not <code>/api/v1/rules</code>: a match can be played under either rule set.</li>
              <li>To opt a match in, send <code>"settings": { "rules": "${SPRING}" }</code> when you create it. <code>GET /api/v1/rulesets</code> lists the choices.</li>
              <li>New in the rules: <code>counters</code> (who hits whom harder), <code>towerSplashPercent</code>, <code>shellSplashPercent</code>, <code>cellCapacity</code> and each unit’s <code>occupancy</code>.</li>
              <li>New in state: a worker waiting its turn to dig shows activity <code>Waiting</code>; a farm has <code>grubs</code> left; scores have a <code>bank</code>.</li>
            </ul>
            <p class="small muted">The <a href="#/api">API page</a> has every call.</p>
          </aside>
        </article>`);
    })
    .catch((e) => setHtml(root, html`<p class="error" role="alert">Couldn’t load the rules: ${e.message}</p>`));

  return () => scope.dispose();
}
