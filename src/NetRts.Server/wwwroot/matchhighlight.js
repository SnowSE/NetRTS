// The play of the game: when a replay in the 3D view plays through to its end, the match's biggest moment
// runs once more in slow motion, from a low camera circling the spot, before the end screen comes up. A
// click or a key skips it. The match page (spectate.js) owns the replay; this picks the moment
// (matchmoments.js), slows the playback, holds the camera and says when it is over.
import { fell } from './matchmoments.js';
import { say } from './lore.js';

const LEAD_IN = 8;        // ticks before the moment that the replay goes back to
const TICKS = 20;         // ticks shown
const TICK_MS = 300;      // their pace: six seconds in all
const MIN_MATCH = 60;     // ticks: a shorter match has nothing to look back on
const MODIFIERS = ['Shift', 'Control', 'Alt', 'Meta', 'Tab'];   // keys that don't skip it
const DIST = 6.5, PITCH = 0.3, TURN = 0.22;   // the camera: how far, how low, radians a second around the spot
const HQ_DIST = 9;        // further back for a Command Center: the whole building, and who is at its walls

/**
 * The moment worth showing again: { tick, label, text, building }, or null. The fiercest fight, else the last
 * Command Center to fall (building: its id, so the camera can stay on it).
 */
export function playOf(moments) {
  if (!moments || moments.last < MIN_MATCH) return null;
  const fight = moments.fights.reduce((a, b) => (a && a.heat >= b.heat ? a : b), null);
  if (fight) return { tick: fight.peak ?? fight.from, label: say('The biggest fight', 'The biggest brawl'), text: fell(fight) };
  const hq = moments.hqs[moments.hqs.length - 1];
  return hq ? { tick: hq.tick, label: say('A Command Center falls', 'An HQ falls'), text: '', building: hq.id } : null;
}

/**
 * Starts it, or returns null when there is nothing to show or the viewer asked for reduced motion.
 * frame: the map frame. scope: the page's mountScope. view3d: the 3D view. moments: momentsOf().
 * replay: the page's replay record (its paceMs is the override this sets). seek(tick): the page's seek.
 * done(): put the replay back on its last tick, stopped. Returns { on, arrived() }: arrived() is for a
 * highlight that runs into the match's last tick by itself.
 */
export function playOfTheGame({ frame, scope, view3d, moments, replay, seek, done }) {
  const rig = view3d?.rig;
  const play = playOf(moments);
  if (!rig || !play || document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const from = Math.max(0, play.tick - LEAD_IN);
  const mode = view3d.mode;
  const was = { target: rig.goal.target.clone(), yaw: rig.goal.yaw, pitch: rig.goal.pitch, dist: rig.goal.dist };

  const card = document.createElement('div');
  card.className = 'potg';
  card.setAttribute('aria-hidden', 'true');
  const title = document.createElement('b'), what = document.createElement('span'), hint = document.createElement('small');
  title.textContent = 'Play of the game';
  what.textContent = [play.label, play.text].filter(Boolean).join(' · ');
  hint.textContent = 'Click or press a key to skip';
  card.append(title, what, hint);
  frame.append(card);
  frame.classList.add('potg-on');

  let on = true, raf = 0, timer = 0, held = null, site = null, before = 0;
  function clear() {
    if (!on) return false;
    on = false;
    cancelAnimationFrame(raf);
    scope.clear(timer);
    document.removeEventListener('keydown', skip, true);
    frame.removeEventListener('pointerdown', skip, true);
    replay.paceMs = null;
    card.remove();
    frame.classList.remove('potg-on');
    if (mode === 'orbit') {
      rig.goal.target.copy(was.target);
      Object.assign(rig.goal, { yaw: was.yaw, pitch: was.pitch, dist: was.dist });
    }
    else view3d.setMode(mode === 'fly' || mode === 'follow' ? 'orbit' : mode);
    return true;
  }
  function finish() { if (clear()) done(); }
  /** A click or a key ends it, and does nothing else: Space mustn't also pause, nor a click start a drag. */
  function skip(e) {
    if (e.type === 'keydown' && (e.ctrlKey || e.metaKey || e.altKey || MODIFIERS.includes(e.key))) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.type === 'pointerdown') {   // on a button: the click that follows isn't for it
      const eat = (c) => { c.stopPropagation(); c.preventDefault(); };
      frame.addEventListener('click', eat, { capture: true, once: true });
      scope.later(() => frame.removeEventListener('click', eat, true), 500);
    }
    finish();
  }

  /** Every frame: the camera stays on the fight, or on the building that falls, and goes slowly round it. */
  function turn(now) {
    if (!on) return;
    raf = requestAnimationFrame(turn);
    const dt = Math.min(0.1, (now - (before || now)) / 1000);
    before = now;
    const b = play.building != null && view3d.state?.buildings?.find((x) => x.id === play.building);
    if (b) site = { x: b.x + 0.5, z: b.y + 0.5 };   // kept once it has fallen and left the state
    const spot = site ?? view3d.hotspot();
    if (spot) {
      const cut = !held;
      held ??= { x: spot.x, z: spot.z };
      held.x += (spot.x - held.x) * 0.04;
      held.z += (spot.z - held.z) * 0.04;
      const yaw = rig.goal.yaw;
      rig.lookAt(held.x, held.z, { dist: site ? HQ_DIST : DIST, pitch: PITCH });
      rig.goal.yaw = yaw + TURN * dt;
      if (cut) {   // a cut, not a flight across the map
        rig.cur.target.copy(rig.goal.target);
        Object.assign(rig.cur, { yaw: rig.goal.yaw, pitch: rig.goal.pitch, dist: rig.goal.dist });
      }
    }
  }

  replay.paceMs = TICK_MS;
  scope.cleanup(() => { on = false; cancelAnimationFrame(raf); });
  document.addEventListener('keydown', skip, true);
  frame.addEventListener('pointerdown', skip, true);
  Promise.resolve(seek(from)).then(() => {
    if (!on) return;
    raf = requestAnimationFrame(turn);
    timer = scope.later(finish, Math.min(TICKS, replay.last - from) * TICK_MS + 400);
  });
  return { get on() { return on; }, arrived: clear };
}
