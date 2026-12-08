// Bottom sheets for a phone (a list of choices, a number with − / + and quick picks, or a panel of the
// page's own markup) and a toast, which can carry one action (Undo) as a snackbar:
// the Pick-up Game's (pickup/) and Block Bot's rules on a phone (blocks/phone-editor.js). One sheet at a
// time; the page's click handler runs the sheet's actions (sheets.actions) from each button's data-a.
// Styles: .sheet-wrap and .sheet-toast in styles.css, colored by --sh-* (each page can set its own).
import { esc } from './util.js';

/** Up to eight handy numbers between min and max for the number sheet. */
function quick(min, max) {
  let c = [...new Set([min, ...[2, 3, 5, 8, 10, 12, 15, 20, 25, 30].filter((x) => x > min && x < max), max])];
  if (c.length > 8) { const step = (c.length - 1) / 7; c = Array.from({ length: 8 }, (_, i) => c[Math.round(i * step)]); }
  return c;
}

/**
 * wrap: the sheet's backdrop element; toastEl: the toast; scope: the page's mountScope.
 * icon(id): the picture for a choice's icon, when the page's choices have them.
 */
export function createSheets(wrap, toastEl, scope, { icon = () => '' } = {}) {
  let SH = null;
  let toastT = 0;
  let snackFn = null;

  function render() {
    if (!SH) { wrap.hidden = true; wrap.innerHTML = ''; return; }
    wrap.hidden = false;
    const body = SH.kind === 'panel' ? `<div class="sh-body">${SH.html}</div>` : SH.kind === 'list'
      ? SH.opts.map((o, i) => o.heading ? `<p class="o-h">${esc(o.heading)}</p>` : `<button type="button" class="opt ${o.danger ? 'danger' : ''}" data-a="sheet-pick" data-v="${i}" ${o.disabled ? 'disabled' : ''}>${o.icon ? `<span class="o-ic">${icon(o.icon)}</span>` : ''}<span class="o-t"><b>${esc(o.label)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</span>${o.cost != null ? `<span class="o-c">${esc(o.cost)}</span>` : ''}${o.on ? '<span class="o-on">✓</span>' : ''}</button>`).join('')
      : `<div class="num-row"><button type="button" class="nb" data-a="num-step" data-v="-1" aria-label="Less">−</button><output class="nv">${SH.value}</output><button type="button" class="nb" data-a="num-step" data-v="1" aria-label="More">+</button></div>
         <div class="quick">${(SH.picks ?? quick(SH.min, SH.max)).map((q) => `<button type="button" data-a="num-set" data-v="${q}" class="${q === SH.value ? 'on' : ''}">${q}</button>`).join('')}</div>
         ${SH.check ? `<label class="chk" for="pk-keepchk"><input type="checkbox" id="pk-keepchk" ${SH.check.on ? 'checked' : ''}><span><b>${esc(SH.check.label)}</b><small>${esc(SH.check.sub)}</small></span></label>` : ''}
         <button type="button" class="num-done" data-a="num-done">Done</button>`;
    wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(SH.title)}"><div class="grab"></div><div class="sh-h"><b>${esc(SH.title)}</b><button type="button" class="x" data-a="sheet-close" aria-label="Close">✕</button></div>${body}</div>`;
    wrap.querySelector('.sheet button:not([disabled])')?.focus({ preventScroll: true });
  }

  const close = () => { SH = null; render(); };
  scope.on(wrap, 'click', (e) => { if (e.target === wrap) close(); });
  scope.on(toastEl, 'click', (e) => { if (e.target.closest('.snack-act')) { const f = snackFn; toastEl.hidden = true; snackFn = null; f?.(); } });
  scope.on(wrap, 'change', (e) => { if (e.target.id === 'pk-keepchk' && SH?.check) SH.check.on = e.target.checked; });
  scope.on(document, 'keydown', (e) => { if (e.key === 'Escape' && SH) close(); });

  return {
    get open() { return !!SH; },
    /** opts: [{ label, sub, cost, icon, disabled, danger, on, fn }], or { heading } over the ones after it. */
    list(title, opts) { SH = { kind: 'list', title, opts }; render(); },
    /**
     * check: { on, label, sub } for a checkbox under the number; onDone(value, checked). step: what − and +
     * change it by; picks: the quick picks (by default, up to eight handy numbers between min and max).
     */
    num(title, value, min, max, onDone, check, { step = 1, picks = null } = {}) {
      SH = { kind: 'num', title, value: Math.min(max, Math.max(min, value)), min, max, onDone, check, step, picks };
      render();
    },
    /** html: markup the page made (escaped already); id: for refresh while it's open. */
    panel(title, html, id = title) { SH = { kind: 'panel', title, html, id }; render(); },
    /** Redraws an open panel's markup in place (it keeps focus and scroll). */
    refresh(id, html) {
      const body = wrap.querySelector('.sh-body');
      if (SH?.kind === 'panel' && SH.id === id && body && SH.html !== html) { SH.html = html; body.innerHTML = html; }
    },
    get id() { return SH?.id ?? null; },
    close,
    /** A message for a moment; with action { label, fn }, a button on it (a snackbar), and it stays longer. */
    toast(msg, action = null, ms = action ? 6000 : 1800) {
      snackFn = action?.fn ?? null;
      toastEl.classList.toggle('snack', !!action);
      toastEl.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button" class="snack-act">${esc(action.label)}</button>` : ''}`;
      toastEl.hidden = false;
      scope.clear(toastT);
      toastT = scope.later(() => { toastEl.hidden = true; snackFn = null; }, ms);
    },
    actions: {
      'sheet-pick': (v) => { const o = SH.opts[+v]; close(); o.fn(); },
      'sheet-close': close,
      'num-step': (v) => { SH.value = Math.min(SH.max, Math.max(SH.min, SH.value + v * SH.step)); render(); },
      'num-set': (v) => { SH.value = +v; render(); },
      'num-done': () => { const f = SH.onDone, v = SH.value, keep = SH.check?.on; close(); f(v, keep); },
    },
  };
}
