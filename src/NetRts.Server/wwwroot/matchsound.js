// The match page's Sound panel (3D view only): music, effects and voices, each with its own volume, whether
// the music follows the fight, and captions. The settings themselves are the 3D view's audio (3d/audio.js).
import { html } from './util.js';

const KEYS = ['music', 'sfx', 'voice'];

/** The panel's markup, hidden until its button opens it. */
export function soundPanelHtml() {
  return html`
    <div class="sound-panel" id="sound-panel" role="group" aria-label="Sound" hidden>
      <label class="sound-row sound-mute"><input type="checkbox" id="snd-on"> Sound on</label>
      <label class="sound-row" for="snd-music">Music <output id="snd-music-v"></output></label>
      <input type="range" id="snd-music" min="0" max="100" step="5">
      <label class="sound-row sound-mute" title="Calm while everyone builds, louder as the fighting grows. Off: the soundtrack plays through."><input type="checkbox" id="snd-score"> Music follows the fight</label>
      <label class="sound-row" for="snd-sfx">Sound effects <output id="snd-sfx-v"></output></label>
      <input type="range" id="snd-sfx" min="0" max="100" step="5">
      <label class="sound-row" for="snd-voice">Voices <output id="snd-voice-v"></output></label>
      <input type="range" id="snd-voice" min="0" max="100" step="5">
      <label class="sound-row sound-mute"><input type="checkbox" id="snd-captions"> Show what players say</label>
      <p class="small muted sound-note">Effects are only heard for what's on screen, quieter further away. Each player has their own voice.
        Voices: <a href="https://github.com/resemble-ai/chatterbox" target="_blank" rel="noopener">Chatterbox</a> (MIT, Resemble AI),
        from reference clips made with <a href="https://huggingface.co/hexgrad/Kokoro-82M" target="_blank" rel="noopener">Kokoro</a> through LocalAI
        and <a href="https://github.com/OHF-Voice/piper1-gpl" target="_blank" rel="noopener">Piper</a> with the
        <a href="https://datashare.ed.ac.uk/handle/10283/3443" target="_blank" rel="noopener">VCTK corpus</a> (CC BY 4.0).</p>
    </div>`;
}

/**
 * Wires the panel and its button. audio(): the view's audio once the 3D view has loaded, else null.
 * Returns { render, show }: render for when the settings or the view change, show(false) to close it.
 */
export function soundPanel({ scope, btn, panel, audio }) {
  const $ = (id) => panel.querySelector(`#${id}`);
  function render() {
    const st = audio()?.settings;
    if (!st) return;
    $('snd-on').checked = !st.muted;
    $('snd-captions').checked = st.captions;
    $('snd-score').checked = !!st.score;
    for (const k of KEYS) {
      $(`snd-${k}`).value = String(Math.round(st[k] * 100));
      $(`snd-${k}-v`).textContent = `${Math.round(st[k] * 100)}%`;
    }
    btn.textContent = st.muted ? 'Sound: off' : 'Sound';
    btn.setAttribute('aria-pressed', String(!st.muted));
  }
  function show(on) {
    panel.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) render();
  }
  btn.addEventListener('click', (e) => { e.stopPropagation(); audio()?.unlock(); show(panel.hidden); });
  panel.addEventListener('input', (e) => {
    const a = audio();
    if (!a) return;
    const k = KEYS.find((x) => e.target.id === `snd-${x}`);
    if (k) { a.set(k, Number(e.target.value) / 100); if (a.settings.muted && a.settings[k] > 0) a.set('muted', false); }
    if (e.target.id === 'snd-on') a.set('muted', !e.target.checked);
    if (e.target.id === 'snd-captions') a.set('captions', e.target.checked);
    if (e.target.id === 'snd-score') { a.set('score', e.target.checked); a.sync(); }
    a.unlock();
    render();
  });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); show(false); btn.focus(); } });
  const onDocDown = (e) => {
    audio()?.unlock();   // browsers only start sound once the viewer clicks or presses a key
    if (!panel.hidden && !panel.contains(e.target) && e.target !== btn) show(false);
  };
  scope.on(document, 'pointerdown', onDocDown);
  scope.on(document, 'keydown', onDocDown);
  return { render, show };
}
