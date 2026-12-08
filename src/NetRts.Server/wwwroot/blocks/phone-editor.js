// The rules on a phone, in the match (the cockpit's Rules tab). Reading and changing are apart: each rule
// is one line, like a pick-up game slot (its number colored by what it's doing, its picture, what it does,
// when, and for a rule that's held up what it's waiting for), so a whole strategy fits on the screen.
// Tapping a rule opens it in a bottom sheet (phone-sheet.js) to change it; + New walks through a new one.
// Turning a rule off, moving, copying and deleting are saved at once, with Undo on a snackbar.
// The editing itself (history, saving, limits) is EditorCore's; dragging a rule by its grip is the cards'.
import { html, raw, fmt } from '../util.js';
import { RuleEditor } from './rule-editor.js';
import { ICON } from './icons.js';
import { fullRules, why, undoRedoHtml } from './editor-parts.js';
import { RuleSheet } from './phone-sheet.js';
import { ruleTitle, condText, shortWhy, stepArt } from './rule-words.js';

const STAT_ICONS = {
  grubs: '<ellipse cx="12" cy="12" rx="8" ry="5"/>',
  workers: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>',
  fighters: '<path d="M14.5 17.5L3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4"/><path d="M9.5 17.5L21 6V3h-3L6.5 14.5M11 19l-6-6M8 16l-4 4"/>',
  buildings: '<path d="M3 11l9-7 9 7v10H3z"/>',
};
const PLUS = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';

/** Your grubs, workers, fighters and buildings as small icon-and-number pairs (the Rules header, the Watch stat line). */
export const statsHtml = (stats) => html`${['grubs', 'workers', 'fighters', 'buildings'].map((k) => html`<span class="bb-st ${k}" title="${k[0].toUpperCase() + k.slice(1)}"><svg width="15" height="15" viewBox="0 0 24 24" fill="${k === 'grubs' || k === 'buildings' ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${raw(STAT_ICONS[k])}</svg><b>${fmt(stats?.[k] ?? 0)}</b><span class="visually-hidden"> ${k}</span></span>`)}`;

export class PhoneEditor extends RuleEditor {
  constructor(root, opts) {
    super(root, opts);
    this.snack = opts.snack ?? (() => {});
    this.watching = opts.watching ?? (() => false);
    this.over = opts.over ?? (() => false);
    this.editHref = opts.editHref ?? (() => '#/blocks');
    this.live = null;      // the bot's status (its stats and version)
    this.flash = null;     // a rule just saved: its row lights up for a moment
    this.coachLine = null; // the coached first match: () => what to tap next in the new-rule sheet
    this.sheet = new RuleSheet(this);
    this.render();
  }

  destroy() {
    super.destroy();
    this.sheet?.destroy();
  }

  get draft() { return this.sheet?.draft ?? null; }
  openRule(i) { this.sheet.openRule(i); }
  closeSheet() { if (this.sheet.open) { if (this.session) this.cancel(); this.sheet.close(); } }

  /** The bot's status: its stats go in the header, and the version in the snackbars. */
  setLive(status) {
    this.live = status;
    const box = this.root.querySelector('.bb-lh-stats');
    if (box) box.innerHTML = statsHtml(status?.stats).__html;
  }

  /** A word's new value, as its dropdown or number box would have sent it. */
  setField(tap, value) {
    this.change({ target: { dataset: { path: tap.path, field: tap.field, i: tap.i }, value: String(value), min: tap.min, max: tap.max } });
  }

  /** A one-tap change (on/off, move, copy, delete), saved at once, then a snackbar with Undo. */
  async instant(mutate, msg, after = () => {}) {
    if (!(await this.structural(mutate)) || this.saveError) {
      if (this.saveError) this.snack(this.saveError);
      return;
    }
    after();
    this.sheet.render();
    this.snack(`${msg}${this.live?.version ? ` · v${this.live.version} playing` : ''}`, { label: 'Undo', fn: () => this.undo() });
  }

  flashRow(i) {
    this.flash = i;
    this.render();
    setTimeout(() => { if (this.flash === i) { this.flash = null; this.root.querySelector(`.bb-rr[data-rule="${i}"]`)?.classList.remove('hl'); } }, 900);
  }

  /** What the running bot says about rule i (around a rule being added, the statuses are one off). */
  statusOf(i) {
    const ins = this.session?.inserted ? this.session.index : null;
    return ins == null ? this.status?.[i] : i === ins ? null : this.status?.[i > ins ? i - 1 : i];
  }

  act(act, b) {
    // Once the match is over there's nothing to send a change to: the rules are for reading (Edit strategy changes them).
    if (this.over?.() && ['open-rule', 'add-rule', 'new-rule'].includes(act)) return undefined;
    switch (act) {
      case 'open-rule': return this.sheet.openRule(Number(b.dataset.i));
      case 'add-rule':
      case 'new-rule': return this.sheet.openNew();
      default: return super.act(act, b);
    }
  }

  render() {
    super.render();
    this.sheet?.render();
  }

  // ---------------------------------------------------------------- drawing

  html() {
    const p = this.program;
    const full = fullRules(p);
    const over = this.over?.();
    return html`
      <div class="bb-editor bb-phone${this.session ? ' locked' : ''}${over ? ' over' : ''}">
        <div class="bb-lh">
          <span class="bb-lh-stats">${statsHtml(this.live?.stats)}</span>
          ${over ? html`<a class="bb-lh-new" href="${this.editHref?.() ?? '#/blocks'}">Edit strategy</a>` : html`
            ${undoRedoHtml(this)}
            <button type="button" class="bb-lh-new" data-act="new-rule" data-k="new" ${full || this.saving ? 'disabled' : ''}>${raw(PLUS)}New</button>`}
        </div>
        <div class="bb-plist">
          ${this.saveError && !this.session && !this.sheet?.open ? html`<p class="bb-error" role="alert">${this.saveError}</p>` : ''}
          <ol class="bb-rules">${p.rules.map((r, i) => this.rowHtml(r, i))}</ol>
          ${p.rules.length ? '' : html`<p class="bb-empty">No rules yet: your bot does nothing. Add one.</p>`}
          ${over ? '' : html`<button type="button" class="bb-add-rule" data-act="add-rule" data-k="add-rule" ${full || this.saving ? 'disabled' : ''}>${raw(PLUS)}${full ? why.rules() : 'New rule'}</button>`}
        </div>
      </div>`;
  }

  rowHtml(r, i) {
    const off = r.enabled === false;
    const when = condText(this.program, r.when);
    return html`
      <li class="bb-row bb-rule bb-rr${off ? ' off' : ''}${this.flash === i ? ' hl' : ''}${this.session?.index === i ? ' editing-rule' : ''}" data-rule="${i}">
        <button type="button" class="bb-rr-main" data-act="open-rule" data-i="${i}" data-k="row|${i}">
          <span class="bb-nb" aria-hidden="true">${i + 1}</span>
          <span class="bb-rr-ic" aria-hidden="true">${stepArt(r.do?.[0])}</span>
          <span class="bb-rr-tx">
            <b><span class="visually-hidden">Rule ${i + 1}: </span>${ruleTitle(r)}</b>
            <span class="w">${when ? html`when <em>${when}</em>` : 'every tick'}${r.once ? html`<span class="how"> · once</span>` : r.everySeconds ? html`<span class="how"> · every ${r.everySeconds} s</span>` : ''}</span>
            <span class="y" hidden></span>
          </span>
          <span class="bb-rr-pill">${off ? 'Off' : ''}</span>
        </button>
        <button type="button" class="bb-rr-grip" data-drag="rule" data-i="${i}" data-k="rulegrip|${i}" aria-label="Move rule ${i + 1}: drag it, or press the up or down arrow" ${this.session || this.saving || this.over?.() ? 'disabled' : ''}>${raw(ICON.grip)}</button>
      </li>`;
  }

  /** Each row's state from the bot: the number's color, FIRING, and for a held-up rule what it's waiting for. */
  renderStatus() {
    const over = this.over?.() ?? false;
    this.root.querySelectorAll('.bb-rr').forEach((row) => {
      const i = Number(row.dataset.rule);
      const off = this.program.rules[i]?.enabled === false;
      const s = over ? null : this.statusOf(i);
      const state = off ? 'off' : s?.state ?? '';
      row.dataset.state = state;
      row.querySelector('.bb-rr-pill').textContent = off ? 'Off' : state === 'firing' ? 'Firing' : '';
      const y = row.querySelector('.y');
      y.hidden = state !== 'waiting';
      if (state === 'waiting') y.textContent = `▲ ${shortWhy(s.why)}`;
    });
    this.sheet?.renderStatus();
  }
}
