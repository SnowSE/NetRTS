// One rule in a bottom sheet, on a phone (phone-editor.js opens it): what it's doing, its sentence in big
// words, and under the sentence the picker for the word you tapped (a number with − and +, a list of
// choices, or the cards for another check or action) or, with no word tapped, the rule's tools (how often,
// move, copy, delete). Changes wait for Save, which sends the rule in; Cancel puts it back. A new rule is
// three steps: when, do, then where it goes, and nothing is added until both halves are picked.
// The editing itself (sessions, saving, undo) is EditorCore's; this only draws and asks.
import { html, raw, setHtml, esc } from '../util.js';
import { at, setAt, R, C, LIMITS, canCombine, unitWord, bWord, OPS } from './program.js';
import { condParts, actionParts, choiceGroups, choiceNode, canWrap, fullRule, fullRules, fullSwitches, ruleOf, why } from './editor-parts.js';
import { ruleTitle, condText, stepArt, artFor, lineIcon, plain } from './rule-words.js';

// Numbers people pick; the number picker offers the six nearest the current one.
const NICE = [0, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 5000];
// Switches a new check can make (a phone has no room to type a name).
const SWITCH_NAMES = ['Attack!', 'Defend!', 'Expand!', 'Tech up!'];
// The picker's tabs: a group of choiceGroups, by name, as a short id (the coach rings them) and a label.
const TABS = { 'My stuff': ['mine', 'My stuff'], 'The enemy': ['enemy', 'Enemy'], Time: ['time', 'Time'], Switches: ['switches', 'Switches'],
  Combine: ['combine', 'Combine'], Train: ['train', 'Train'], Build: ['build', 'Build'], Army: ['army', 'Army'] };
const STATE_WORD = { firing: 'Firing', waiting: 'Waiting', idle: 'Not now', off: 'Off' };
const ICON_FOR = {
  count: 'count', grubsLeft: 'count', minute: 'clock', always: 'clock', switch: 'setSwitch', and: 'plus', or: 'plus', not: 'plus',
  enemyNearBase: 'defend', seeEnemy: 'scout', enemies: 'enemy', underAttack: 'attack', hqHealth: 'retreat',
};
/** A check's card picture: the art of what it counts (your workers, fighters, a building), else a line picture. */
function condPic(d) {
  const art = d.kind === 'count' ? artFor({ workers: 'Worker', fighters: 'Soldier' }[d.what] ?? d.what) : null;
  return art ? html`<img src="${art}" width="34" height="34" alt="" loading="lazy">` : lineIcon(ICON_FOR[d.kind] ?? 'enemy', 24);
}
const X = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const BACK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';

/** "How many workers?", from what a number is about. */
function numberQuestion(tap, node) {
  if (tap.field === 'everySeconds') return 'Every how many seconds?';
  if (tap.field === 'percent') return 'What percent of them?';
  if (node?.kind === 'minute') return 'Which minute?';
  if (node?.kind === 'hqHealth') return 'What health %?';
  if (node?.kind === 'count') return `How many ${String(node.what).match(/^[A-Z]/) ? `${bWord(node.what)}s` : node.what}?`;
  if (node?.kind === 'enemies') return 'How many enemies?';
  return 'How many?';
}

export class RuleSheet {
  /** ed: the PhoneEditor. */
  constructor(ed) {
    this.ed = ed;
    this.st = null;   // { mode: 'rule' | 'new', index, sel, pick, tab, step, draft, above, confirm }
    this.wrap = Object.assign(document.createElement('div'), { className: 'sheet-wrap bb-rs-wrap', hidden: true });
    document.body.append(this.wrap);
    this.taps = new Map();
    const on = (t, type, fn) => { t.addEventListener(type, fn); ed.listeners.push(() => t.removeEventListener(type, fn)); };
    on(this.wrap, 'click', (e) => {
      if (e.target === this.wrap) { this.tryClose(); return; }
      const b = e.target.closest('button[data-rs]');
      if (b && !b.disabled) this.act(b.dataset.rs, b);
    });
    on(document, 'keydown', (e) => { if (e.key === 'Escape' && this.st) { e.preventDefault(); this.tryClose(); } });
  }

  destroy() { this.wrap.remove(); }
  get open() { return !!this.st; }
  /** The new rule's picks so far (the coach reads them). */
  get draft() { return this.st?.mode === 'new' ? this.st.draft : null; }

  openRule(index) {
    const ed = this.ed;
    if (ed.saving || (ed.session && ed.session.index !== index)) return;
    this.st = { mode: 'rule', index, sel: null, pick: null, tab: null };
    this.render();
  }

  /** above: a rule's index when it was asked for from that rule (then "Above rule N" is a place too). */
  openNew(above = null) {
    const ed = this.ed;
    if (ed.saving || ed.session || fullRules(ed.program)) return;
    this.st = { mode: 'new', step: 1, draft: { when: null, do: null, newSwitch: null }, above, place: 'bottom', pick: { type: 'cond', mode: 'draft' }, tab: null, sel: null };
    this.render();
  }

  close() {
    this.st = null;
    this.render();
  }

  /** ✕, the scrim or Esc: with unsaved changes, ask first. */
  tryClose() {
    const ed = this.ed;
    if (!this.st || ed.saving) return;
    if (ed.session && !this.st.confirm) { this.st.confirm = true; this.render(); return; }
    if (ed.session) ed.cancel();
    this.close();
  }

  // ---------------------------------------------------------------- taps

  act(a, b) {
    const ed = this.ed, st = this.st, d = b.dataset;
    if (!st) return;
    const i = st.index;
    switch (a) {
      case 'close': return this.tryClose();
      case 'keep': st.confirm = false; return this.render();
      case 'throw': ed.cancel(); return this.close();
      case 'done': return this.close();
      case 'save': return this.save();
      case 'tap': st.sel = st.sel === d.tap ? null : d.tap; st.pick = null; return this.render();
      case 'kind': st.sel = null; st.pick = st.pick?.path === d.path ? null : { type: d.type, path: d.path, mode: d.mode || 'replace' }; st.tab = null; return this.render();
      case 'tab': st.tab = d.tab; return this.render();
      case 'card': return this.pickCard(Number(d.g), Number(d.k), d.add);
      case 'opt': return this.pickOption(Number(d.v));
      case 'num': return this.setNumber(Number(d.v));
      case 'step': return this.setNumber(Number(this.selTap()?.value ?? 0) + Number(d.v) * this.numStep());
      case 'join': return this.join(d.how);
      case 'remove-step': st.pick = null; return ed.removeAction(d.path);
      case 'repeat':
        if (d.v === 'every' && at(ed.program, `rules.${i}`)?.everySeconds) { st.sel = `rules.${i}|everySeconds|`; return this.render(); }
        ed.setField({ path: `rules.${i}`, field: 'repeat' }, d.v);
        if (d.v === 'every') { st.sel = `rules.${i}|everySeconds|`; this.render(); }
        return undefined;
      case 'toggle': return ed.instant((p) => { p.rules[i].enabled = p.rules[i].enabled === false; }, ed.program.rules[i].enabled === false ? `Rule ${i + 1} on` : `Rule ${i + 1} off`);
      case 'up': case 'down': {
        const to = i + (a === 'up' ? -1 : 1);
        return ed.instant((p) => { const [r] = p.rules.splice(i, 1); p.rules.splice(to, 0, r); }, `Rule ${i + 1} moved ${a}`, () => { if (this.st === st) st.index = to; });
      }
      case 'copy': {
        const r = structuredClone(ed.program.rules[i]);
        return ed.instant((p) => { p.rules.splice(i + 1, 0, r); }, `Rule ${i + 1} copied`, () => { if (this.st === st) st.index = i + 1; });
      }
      case 'delete': this.close(); return ed.instant((p) => { p.rules.splice(i, 1); }, `Rule ${i + 1} deleted`);
      case 'back': return this.back();
      case 'place': return this.place(d.place);
      case 'add': return this.save();
      default: return undefined;
    }
  }

  async save() {
    const ed = this.ed, st = this.st;
    if (!ed.session) { this.close(); return; }
    const index = ed.session.index;
    await ed.save();
    if (ed.session) { this.render(); return; }   // refused: the error is on the sheet
    if (this.st === st) this.close();
    ed.flashRow(index);
  }

  /** The tap the picker is for (taps are made as the sentence is drawn). */
  selTap() { return this.st?.sel ? this.taps.get(this.st.sel) ?? this.extraTap() : null; }
  extraTap() {
    const i = this.st.index;
    const r = this.ed.program.rules[i];
    return this.st.sel === `rules.${i}|everySeconds|` && r?.everySeconds
      ? { kind: 'number', path: `rules.${i}`, field: 'everySeconds', value: r.everySeconds, min: 1, max: LIMITS().maxEverySeconds, label: 'Seconds between runs' } : null;
  }
  numStep() { const v = Number(this.selTap()?.value) || 0; return v >= 100 ? 10 : v >= 30 ? 5 : 1; }

  setNumber(n) {
    const tap = this.selTap();
    if (!tap) return;
    this.ed.setField(tap, Math.max(tap.min ?? 0, Math.min(tap.max ?? LIMITS().maxNumber, n)));
  }

  pickOption(v) {
    const tap = this.selTap();
    if (!tap) return;
    this.st.sel = null;
    this.ed.setField(tap, tap.options[v][0]);
  }

  join(how) {
    const { path } = this.st.pick;
    this.st.pick = null;
    if (how === 'and' || how === 'or') this.ed.setField({ path, field: 'kind' }, how);
    else this.ed.edit(ruleOf(path), (p) => setAt(p, path, at(p, path).a));
  }

  /** A card from the picker: for the new rule's draft, or put in the rule. */
  pickCard(g, k, add) {
    const ed = this.ed, st = this.st, pk = st.pick;
    const groups = this.groups(pk);
    const it = add ? { add } : groups[g]?.items[k];
    if (!it) return;
    if (pk.mode === 'draft') {
      if (pk.type === 'cond') {
        st.draft.when = it.add ? C.switch(it.add) : choiceNode('cond', it.data);
        st.draft.newSwitch = it.add ?? null;
        st.step = 2;
        st.pick = { type: 'action', mode: 'draft' };
        st.tab = null;
        this.render();
        return;
      }
      st.draft.do = choiceNode('action', it.data);
      this.begin();
      return;
    }
    st.pick = null;
    if (pk.type === 'cond') {
      if (it.add) ed.addSwitch(it.add, pk.path);
      else if (canWrap(ed.program, pk.path, it.data.kind)) ed.placeCond(pk.path, choiceNode('cond', it.data, at(ed.program, pk.path)));
    } else if (pk.mode === 'add') ed.insertAction(pk.path, at(ed.program, pk.path).do.length, choiceNode('action', it.data));
    else ed.edit(ruleOf(pk.path), (p) => setAt(p, pk.path, choiceNode('action', it.data)));
  }

  /** Step 3 of a new rule: it goes in at the bottom, being edited, so its words can be changed before Add. */
  begin() {
    const ed = this.ed, st = this.st, { draft } = st;
    const to = ed.program.rules.length;
    if (!ed.insertRule(to, R(draft.when, draft.do))) return;
    if (draft.newSwitch && !ed.program.switches.includes(draft.newSwitch) && !fullSwitches(ed.program)) {
      ed.commit((p) => { p.switches.push(draft.newSwitch); });
    }
    st.step = 3;
    st.index = to;
    st.pick = null;
    st.place = 'bottom';
    this.render();
  }

  back() {
    const ed = this.ed, st = this.st;
    if (st.step === 3) {
      ed.cancel();
      st.step = 2;
      st.pick = { type: 'action', mode: 'draft' };
    } else if (st.step === 2) {
      st.step = 1;
      st.pick = { type: 'cond', mode: 'draft' };
    }
    st.tab = null;
    this.render();
  }

  /** Where the new rule goes: it moves there inside its own session (Cancel still takes it away). */
  place(where) {
    const ed = this.ed, st = this.st, s = ed.session;
    if (!s?.inserted) return;
    const last = ed.program.rules.length - 1;
    const to = where === 'top' ? 0 : where === 'above' ? Math.min(st.above, last) : last;
    st.place = where;
    if (to !== s.index) {
      ed.commit((p) => { const [r] = p.rules.splice(s.index, 1); p.rules.splice(to, 0, r); });
      s.index = to;
      st.index = to;
    }
    this.render();
  }

  // ---------------------------------------------------------------- drawing

  render() {
    const st = this.st;
    this.ed.sheetOpen = !!st;
    if (!st) { this.wrap.hidden = true; setHtml(this.wrap, ''); return; }
    if (st.mode === 'rule' && !this.ed.program.rules[st.index]) { this.close(); return; }
    const scroll = this.wrap.querySelector('.bb-rs-body')?.scrollTop ?? 0;
    const focused = document.activeElement?.closest?.('.bb-rs') ? document.activeElement.dataset.k : null;
    this.wrap.hidden = false;
    this.wrap.classList.toggle('light', st.mode === 'rule' && this.ed.watching?.());
    setHtml(this.wrap, html`<div class="sheet bb-rs" role="dialog" aria-modal="true" aria-labelledby="bb-rs-title">${this.sheetHtml()}</div>`);
    const body = this.wrap.querySelector('.bb-rs-body');
    if (body) body.scrollTop = scroll;
    const again = focused && this.wrap.querySelector(`[data-k="${CSS.escape(focused)}"]`);
    (again || this.wrap.querySelector('.bb-rs-x'))?.focus({ preventScroll: true });
    this.wrap.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }

  /** The bot's state for the open rule changed: only the kicker and the why box are redrawn. */
  renderStatus() {
    if (this.st?.mode !== 'rule') return;
    const box = this.wrap.querySelector('.bb-rs-why');
    if (box) box.outerHTML = this.whyHtml().__html;
    const kick = this.wrap.querySelector('.bb-rs-kick');
    if (kick) kick.textContent = this.kicker();
  }

  kicker() {
    const st = this.st, s = this.ed.statusOf(st.index);
    if (st.mode === 'new') return 'New rule';
    return `Rule ${st.index + 1}${s ? ` · ${STATE_WORD[s.state] ?? s.state}` : ''}`;
  }

  whyHtml() {
    const s = this.ed.statusOf(this.st.index);
    if (!s || this.ed.over?.()) return html`<p class="bb-rs-why" hidden></p>`;
    return html`<p class="bb-rs-why ${s.state}"><span class="d" aria-hidden="true"></span><span>${s.why}</span></p>`;
  }

  sheetHtml() {
    const ed = this.ed, st = this.st;
    if (st.mode === 'new' && st.step < 3) return this.newHtml();
    const r = ed.program.rules[st.index];
    const off = r.enabled === false;
    const busy = !!ed.session || ed.saving;
    const head = st.mode === 'new'
      ? html`<button type="button" class="bb-rs-x" data-rs="back" data-k="back" aria-label="Back">${raw(BACK)}</button>
        <div class="t"><small class="bb-rs-kick">New rule</small><b id="bb-rs-title">Check it, then place it</b>${this.stepsHtml()}</div>`
      : html`<div class="t"><small class="bb-rs-kick">${this.kicker()}</small><b id="bb-rs-title">${ruleTitle(r)}</b></div>
        <button type="button" class="bb-rs-tog" role="switch" data-rs="toggle" data-k="toggle" aria-checked="${String(!off)}" aria-label="Rule ${st.index + 1} on" ${busy ? 'disabled' : ''}><span class="k" aria-hidden="true"></span>${off ? 'Off' : 'On'}</button>
        <button type="button" class="bb-rs-x" data-rs="close" data-k="close" aria-label="Close">${raw(X)}</button>`;
    return html`
      <div class="grab" aria-hidden="true"></div>
      <div class="bb-rs-h">${head}</div>
      ${this.coachHtml()}
      <div class="bb-rs-body">
        ${st.mode === 'rule' ? this.whyHtml() : ''}
        ${this.sentenceHtml(r, st.index)}
        ${this.lowerHtml(r)}
      </div>
      ${this.footHtml()}`;
  }

  stepsHtml() {
    const n = this.st.step;
    const s = (k, label) => html`<span class="${k < n ? 'done' : k === n ? 'on' : ''}"><b>${k < n ? '✓' : k}</b>${label}</span>`;
    return html`<span class="bb-rs-steps" aria-label="Step ${n} of 3">${s(1, 'When')} › ${s(2, 'Do')} › ${s(3, 'Place')}</span>`;
  }

  // The sentence: WHEN and DO, each word a button.
  sentenceHtml(r, i) {
    this.taps = new Map();
    const t = this.tapInputs();
    const always = r.when?.kind === 'always';
    const steps = r.do || [];
    return html`
      <div class="bb-rs-sent">
        <div class="ln"><i>When</i><div>${always ? html`<button type="button" class="bb-tk kind${this.isPick(`rules.${i}.when`)}" data-rs="kind" data-type="cond" data-path="rules.${i}.when" data-k="kind|rules.${i}.when">every tick</button>` : this.condWords(r.when, `rules.${i}.when`, t)}</div></div>
        <div class="ln"><i>Do</i><div>
          ${steps.map((a, j) => html`${j ? html`<span class="then">then</span>` : ''}${this.actionWords(a, `rules.${i}.do.${j}`, t)}`)}
          ${fullRule(r) ? '' : html`<button type="button" class="bb-rs-plus${this.isPick(`rules.${i}`)}" data-rs="kind" data-type="action" data-mode="add" data-path="rules.${i}" data-k="add-step">+ step</button>`}
        </div></div>
      </div>`;
  }

  isPick(path) { return this.st.pick?.path === path ? ' sel' : ''; }

  tapInputs() {
    const add = (tap) => { const key = `${tap.path}|${tap.field}|${tap.i ?? ''}`; this.taps.set(key, tap); return key; };
    const was = (tap) => {
      const s = this.ed.session;
      if (!s || s.inserted) return '';
      const old = at(s.snapshot, tap.path)?.[tap.field === 'units' ? 'units' : tap.field];
      const before = tap.field === 'units' ? old?.[tap.i] : old;
      return before != null && String(before) !== String(tap.value) ? html` <small class="was">was ${tap.options ? (tap.options.find(([v]) => String(v) === String(before))?.[1] ?? before) : before}</small>` : '';
    };
    const btn = (key, cls, label, shown, w) => html`<button type="button" class="bb-tk ${cls}${this.st.sel === key ? ' sel' : ''}" data-rs="tap" data-tap="${key}" data-k="tap|${key}" aria-label="${label}: ${shown}">${shown}${w}</button>`;
    return {
      live: false,
      select: (path, field, value, options, label, extra = {}) => {
        const shown = String(options.find(([v]) => String(v) === String(value))?.[1] ?? value).split(': ')[0].split(' · ')[0];
        const tap = { kind: 'select', path, field, value, options, label, i: extra.i };
        return btn(add(tap), field === 'op' ? 'op' : '', label, shown, was(tap));
      },
      number: (path, value, max, label, field = 'value', min = 0) => {
        const tap = { kind: 'number', path, field, value, min, max, label };
        return btn(add(tap), 'num', label, value, was(tap));
      },
    };
  }

  condWords(c, path, t) {
    if (c?.kind === 'and' || c?.kind === 'or' || c?.kind === 'not') {
      const join = html`<button type="button" class="bb-tk join${this.isPick(path)}" data-rs="kind" data-type="join" data-path="${path}" data-k="join|${path}">${c.kind}</button>`;
      return c.kind === 'not' ? html`${join}${this.condWords(c.a, `${path}.a`, t)}` : html`${this.condWords(c.a, `${path}.a`, t)}${join}${this.condWords(c.b, `${path}.b`, t)}`;
    }
    const { label, fields } = condParts(this.ed.program, c, path, t);
    const sw = c?.kind === 'switch' ? ' swt' : '';
    return html`<span class="bb-tw cond${sw}"><button type="button" class="bb-tk kind${this.isPick(path)}" data-rs="kind" data-type="cond" data-path="${path}" data-k="kind|${path}" aria-label="Change this check${label ? `: ${label}` : ''}">${label || '⇄'}</button>${fields}</span>`;
  }

  actionWords(a, path, t) {
    const { label, fields, family } = actionParts(this.ed.program, a, path, t);
    return html`<span class="bb-tw ${family}"><button type="button" class="bb-tk kind${this.isPick(path)}" data-rs="kind" data-type="action" data-path="${path}" data-k="kind|${path}" aria-label="Change this action: ${label}">${label}</button>${fields}</span>`;
  }

  // Under the sentence: the tapped word's picker, the cards for a check or action, or the rule's tools.
  lowerHtml(r) {
    const st = this.st, tap = this.selTap();
    if (tap?.kind === 'number') return this.numberHtml(tap);
    if (tap?.kind === 'select') return this.optionsHtml(tap);
    if (st.pick?.type === 'join') return this.joinHtml();
    if (st.pick) return html`<div class="bb-rs-pick">${this.cardsHtml(st.pick)}${this.removeStepHtml(r)}</div>`;
    if (st.mode === 'new') return this.placeHtml();
    return this.toolsHtml(r);
  }

  numberHtml(tap) {
    const v = Number(tap.value) || 0;
    const near = (n) => Math.abs(Math.log((n + 1) / (v + 1)));
    const picks = NICE.filter((n) => n >= (tap.min ?? 0) && n <= tap.max).sort((a, b) => near(a) - near(b)).slice(0, 6).sort((a, b) => a - b);
    return html`<div class="bb-rs-pick">
      <h3>${numberQuestion(tap, at(this.ed.program, tap.path))}</h3>
      <div class="bb-rs-num"><button type="button" data-rs="step" data-v="-1" data-k="num-less" aria-label="Less">−</button><output aria-live="polite">${v}</output><button type="button" data-rs="step" data-v="1" data-k="num-more" aria-label="More">+</button></div>
      <div class="bb-rs-quick">${picks.map((n) => html`<button type="button" data-rs="num" data-v="${n}" data-k="q|${n}" class="${n === v ? 'on' : ''}">${n}</button>`)}</div>
    </div>`;
  }

  optionsHtml(tap) {
    const ops = tap.field === 'op';
    return html`<div class="bb-rs-pick">
      <h3>${ops ? 'Compared how?' : `${tap.label}?`}</h3>
      <div class="bb-rs-opts${ops ? ' ops' : ''}">${tap.options.map(([v, label], k) => {
        const art = tap.field === 'unit' || tap.field === 'units' || tap.field === 'building' ? artFor(v) : null;
        return html`<button type="button" data-rs="opt" data-v="${k}" data-k="opt|${k}" class="${String(v) === String(tap.value) ? 'on' : ''}" ${ops ? html`aria-label="${OPS().find(([o]) => o === v)?.[1] ?? label}"` : ''}>${art ? html`<img src="${art}" width="30" height="30" alt="">` : ''}<span>${label}</span></button>`;
      })}</div>
    </div>`;
  }

  joinHtml() {
    const node = at(this.ed.program, this.st.pick.path);
    const other = node?.kind === 'and' ? 'or' : 'and';
    return html`<div class="bb-rs-pick"><h3>Both, either, or not?</h3><div class="bb-rs-opts one">
      ${node?.kind !== 'not' ? html`<button type="button" data-rs="join" data-how="${other}" data-k="join-other"><span>Make it “${other}”<small>${other === 'and' ? 'Both checks must be true' : 'Either check will do'}</small></span></button>` : ''}
      <button type="button" data-rs="join" data-how="unwrap" data-k="join-unwrap"><span>${node?.kind === 'not' ? 'Take away the “not”' : 'Remove the second check'}</span></button>
    </div></div>`;
  }

  /** The groups a picker shows, with the switches a new check can make. */
  groups(pk) {
    const p = this.ed.program;
    return choiceGroups(pk.type, p).filter((g) => {
      if (!g.combine) return true;
      return pk.mode !== 'draft' && at(p, pk.path)?.kind !== 'always' && canCombine(p, pk.path);
    }).map((g) => (g.tab ? { ...g, name: 'Switches' } : g));
  }

  cardsHtml(pk) {
    const groups = this.groups(pk);
    const tabs = groups.map((g, gi) => ({ g, gi, id: TABS[g.name]?.[0] ?? g.name, label: TABS[g.name]?.[1] ?? g.name }));
    const current = pk.path ? at(this.ed.program, pk.path)?.kind : null;
    const tab = tabs.find((x) => x.id === this.st.tab) ?? tabs.find((x) => x.g.items.some((it) => it.data.kind === current)) ?? tabs[0];
    const { g, gi } = tab;
    const items = g.items.map((it, k) => ({ it, k })).filter(({ it }) => pk.type !== 'cond' || pk.mode === 'draft' || canWrap(this.ed.program, pk.path, it.data.kind));
    const art = pk.type === 'action' && (g.name === 'Train' || g.name === 'Build');
    const adds = pk.type === 'cond' && g.switches && !fullSwitches(this.ed.program)
      ? SWITCH_NAMES.filter((n) => !this.ed.program.switches.includes(n)) : [];
    const card = ({ it, k }) => {
      const d = it.data;
      const src = d.kind === 'train' ? artFor(d.unit) : d.kind === 'build' ? artFor(d.building) : null;
      const name = d.kind === 'train' ? unitWord(d.unit) : d.kind === 'build' ? bWord(d.building)
        : { trainMix: 'a mix of fighters, in turn', trainCounter: 'what beats their army' }[d.kind] ?? plain(it.label).replace(/[{}]/g, '');
      const pic = src ? html`<img src="${src}" width="56" height="56" alt="" loading="lazy">`
        : pk.type === 'action' ? stepArt(d, 30) : condPic(d);
      return html`<button type="button" class="bb-cd${art ? ' art' : ''}${d.kind === 'trainCounter' || d.kind === 'trainMix' ? ' wide' : ''}" data-rs="card" data-g="${gi}" data-k="${k}" data-pick="${d.kind}" ${raw(d.kind === 'count' || d.kind === 'underAttack' ? `data-what="${esc(d.what)}"` : '')}>${pic}<span>${name}</span></button>`;
    };
    const heading = pk.mode === 'draft' ? '' : html`<h3>${pk.type === 'cond' ? 'Check something else' : pk.mode === 'add' ? 'Add something to do' : 'Do something else'}</h3>`;
    return html`${heading}
      <div class="bb-ptabs" role="tablist">${tabs.map((x) => html`<button type="button" role="tab" class="bb-ptab${x === tab ? ' on' : ''}" aria-selected="${String(x === tab)}" data-rs="tab" data-tab="${x.id}" data-k="tab|${x.id}">${x.label}</button>`)}</div>
      <div class="bb-cards${art ? ' three' : ''}">
        ${items.map(card)}
        ${adds.map((n) => html`<button type="button" class="bb-cd new" data-rs="card" data-add="${n}" data-pick="newSwitch">${lineIcon('setSwitch', 24)}<span>New switch: ${n}</span></button>`)}
        ${!items.length && !adds.length ? html`<p class="bb-rs-note">${g.switches ? (fullSwitches(this.ed.program) ? why.switches() : 'No switches yet. Make one from a check’s Switches tab.') : 'Nothing here fits.'}</p>` : ''}
      </div>`;
  }

  removeStepHtml(r) {
    const pk = this.st.pick;
    if (pk.type !== 'action' || pk.mode !== 'replace' || (r.do?.length ?? 0) < 2) return '';
    return html`<button type="button" class="bb-rs-wide danger" data-rs="remove-step" data-path="${pk.path}" data-k="remove-step">Remove this step</button>`;
  }

  toolsHtml(r) {
    const ed = this.ed, i = this.st.index;
    const busy = !!ed.session || ed.saving;
    const how = r.once ? 'once' : r.everySeconds ? 'every' : 'tick';
    const last = ed.program.rules.length - 1;
    const tool = (rs, icon, label, dis, cls = '') => html`<button type="button" class="${cls}" data-rs="${rs}" data-k="tool|${rs}" ${dis ? 'disabled' : ''}>${raw(icon)}<span>${label}</span></button>`;
    const svg = (d) => `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    return html`<div class="bb-rs-pick">
      <h3>How often</h3>
      <div class="bb-rs-seg" role="group" aria-label="How often rule ${i + 1} may run">
        ${[['tick', 'Every tick'], ['once', 'Only once'], ['every', `Every ${r.everySeconds ?? 30} s`]].map(([v, t]) => html`<button type="button" data-rs="repeat" data-v="${v}" data-k="rep|${v}" aria-pressed="${String(how === v)}" class="${how === v ? 'on' : ''}">${t}</button>`)}
      </div>
      <div class="bb-rs-tools">
        ${tool('up', svg('<path d="M12 19V5M5 12l7-7 7 7"/>'), 'Up', busy || i === 0)}
        ${tool('down', svg('<path d="M12 5v14M5 12l7 7 7-7"/>'), 'Down', busy || i === last)}
        ${tool('copy', svg('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>'), 'Copy', busy || fullRules(ed.program))}
        ${tool('delete', svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'), 'Delete', busy, 'danger')}
      </div>
      ${busy && !ed.saving ? html`<p class="bb-rs-note">Save or cancel your change to move, copy or delete this rule.</p>` : ''}
    </div>`;
  }

  placeHtml() {
    const st = this.st, ed = this.ed;
    const n = ed.program.rules.length;
    const opt = (where, label, sub) => html`<button type="button" data-rs="place" data-place="${where}" data-k="place|${where}" class="${st.place === where ? 'on' : ''}" aria-pressed="${String(st.place === where)}">${label}<small>${sub}</small></button>`;
    return html`<div class="bb-rs-pick">
      <h3>Where does it go?</h3>
      <div class="bb-rs-place">
        ${opt('top', 'At the top', 'Goes first: gets the first grubs and fighters')}
        ${opt('bottom', 'At the bottom', n > 1 ? `Goes last, after rule ${n - 1}` : 'Goes last')}
        ${st.above != null && st.above > 0 && st.above < n - 1 ? opt('above', `Above rule ${st.above + 1}`, 'Just before it') : ''}
      </div>
      <p class="bb-rs-note">Tap a word above to change it first.</p>
    </div>`;
  }

  /** The coached first match (coach.js): what to tap next, under the title of a new rule. */
  coachHtml() {
    const t = this.st.mode === 'new' && this.ed.coachLine?.();
    return t ? html`<p class="bb-rs-coach"><b>Coach</b><span>${t}</span></p>` : '';
  }

  newHtml() {
    const st = this.st, ed = this.ed;
    const cond = st.step === 1;
    const when = st.draft.when ? condText(ed.program, st.draft.when) : '';
    return html`
      <div class="grab" aria-hidden="true"></div>
      <div class="bb-rs-h">
        ${cond ? '' : html`<button type="button" class="bb-rs-x" data-rs="back" data-k="back" aria-label="Back">${raw(BACK)}</button>`}
        <div class="t"><small class="bb-rs-kick">New rule</small><b id="bb-rs-title">${cond ? 'When should it happen?' : 'What should it do?'}</b>${this.stepsHtml()}</div>
        <button type="button" class="bb-rs-x" data-rs="close" data-k="close" aria-label="Close">${raw(X)}</button>
      </div>
      ${this.coachHtml()}
      <div class="bb-rs-body">
        ${cond ? '' : html`<p class="bb-rs-picked">${when ? html`When <em>${when}</em> do …` : 'Every tick, do …'}</p>`}
        <div class="bb-rs-pick">${this.cardsHtml(st.pick)}</div>
      </div>`;
  }

  footHtml() {
    const ed = this.ed, st = this.st;
    const err = ed.saveError ? html`<p class="bb-rs-err" role="alert">${ed.saveError}</p>` : '';
    if (st.confirm) {
      return html`<div class="bb-rs-foot">${err}<span class="bb-rs-ask">Throw away your changes?</span>
        <button type="button" class="bb-rs-btn" data-rs="keep" data-k="keep">Keep editing</button>
        <button type="button" class="bb-rs-btn danger" data-rs="throw" data-k="throw">Throw away</button></div>`;
    }
    if (st.mode === 'new') {
      return html`<div class="bb-rs-foot">${err}<button type="button" class="bb-rs-btn" data-rs="back" data-k="f-back" ${ed.saving ? 'disabled' : ''}>Back</button>
        <button type="button" class="bb-rs-btn cta" data-rs="add" data-k="add" ${ed.saving ? 'disabled' : ''}>${ed.saving ? 'Sending…' : html`Add rule <small>· plays now</small>`}</button></div>`;
    }
    if (!ed.session) return html`<div class="bb-rs-foot">${err}<button type="button" class="bb-rs-btn full" data-rs="done" data-k="done">Done</button></div>`;
    return html`<div class="bb-rs-foot">${err}<button type="button" class="bb-rs-btn" data-rs="throw" data-k="cancel" ${ed.saving ? 'disabled' : ''}>Cancel</button>
      <button type="button" class="bb-rs-btn cta" data-rs="save" data-k="save" ${ed.saving ? 'disabled' : ''}>${ed.saving ? 'Sending…' : html`Save <small>· plays now</small>`}</button></div>`;
  }
}

