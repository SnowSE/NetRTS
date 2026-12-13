// The title card over a match while its 3D view loads and for its first seconds: who is playing, on what
// map. A click or a key skips it. It is not made at all for a viewer who asked for reduced motion (the
// page's plain "building the view" message stays), and it says nothing to a screen reader: everything on
// it is in the page's heading.
import { html, setHtml, slotVar, displayName } from './util.js';
import { say } from './lore.js';

const MIN_SHOWN = 1800;   // ms: long enough to read, however fast the view came
const AFTER_READY = 1500; // ms the title stays over the view once it is drawn
const FADE = 520;         // ms (match.css .match-intro.out)
const GIVE_UP = 15000;    // ms: a view that never says it is ready doesn't keep the card up

/** frame: the map frame. scope: the page's mountScope. Returns null under reduced motion. */
export function matchIntro(frame, { scope }) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const box = document.createElement('div');
  box.className = 'match-intro';
  box.hidden = true;
  box.setAttribute('aria-hidden', 'true');
  frame.append(box);
  let stage = 'idle';   // idle -> shown -> leaving -> done
  let ready = false, shownAt = 0, timer = 0;
  const waiting = [];

  function finish() {
    if (stage === 'done') return;
    stage = 'done';
    box.remove();
    frame.classList.remove('intro-on');
    for (const fn of waiting.splice(0)) fn();
  }
  function leave() {
    if (stage !== 'shown') return;
    stage = 'leaving';
    scope.clear(timer);
    box.classList.add('out');
    frame.classList.remove('intro-on');   // the view's name tags and minimap come back as the card fades
    scope.later(finish, FADE);
  }
  const onKey = (e) => { if (stage === 'shown' && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== 'Tab' && e.key !== 'Shift') leave(); };
  box.addEventListener('pointerdown', leave);
  scope.on(document, 'keydown', onKey);
  scope.cleanup(() => { stage = 'done'; box.remove(); frame.classList.remove('intro-on'); });

  return {
    get active() { return stage === 'shown' || stage === 'leaving'; },
    /** Shows the card. kicker: "Live", "Replay"; title: the match's name, if it has one; players: [{ name, slot }]. */
    show({ kicker, title, players, map }) {
      if (stage !== 'idle') return;
      stage = 'shown';
      shownAt = performance.now();
      const few = players.length <= 4;
      setHtml(box, html`<div class="mi-card">
        <p class="mi-kicker">${kicker}</p>
        ${title ? html`<p class="mi-name">${title}</p>` : ''}
        ${few ? html`<h2 class="mi-versus">${players.map((p, i) => html`${i ? html`<span class="mi-vs">vs</span>` : ''}<span class="mi-side" style="--pc:${slotVar(p.slot)}">${displayName(p.name)}</span>`)}</h2>`
          : html`<h2 class="mi-versus"><span class="mi-side">${players.length} ${say('players', 'badgers')}</span></h2>
            <ul class="mi-field">${players.map((p) => html`<li style="--pc:${slotVar(p.slot)}">${displayName(p.name)}</li>`)}</ul>`}
        <p class="mi-map">${map}</p>
        <p class="mi-skip"><span class="mi-wait">${say('Building the 3D view…', 'Building the 3D valley…')}</span><span class="mi-go">Click or press a key to skip</span></p>
      </div>`);
      box.hidden = false;
      frame.classList.add('intro-on');
      timer = scope.later(leave, GIVE_UP);
      if (ready) this.ready();
    },
    /** The view is drawn (or will never be): the backdrop clears, and the title leaves a moment later. */
    ready() {
      ready = true;
      if (stage !== 'shown') return;
      box.classList.add('ready');
      scope.clear(timer);
      timer = scope.later(leave, Math.max(AFTER_READY, MIN_SHOWN - (performance.now() - shownAt)));
    },
    skip: leave,
    /** Runs fn once the card has gone (now, if it isn't up). */
    whenDone(fn) { if (stage === 'shown' || stage === 'leaving') waiting.push(fn); else fn(); },
  };
}
