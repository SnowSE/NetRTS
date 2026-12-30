// Music that follows the fight: a small score in D dorian at 90 beats a minute, synthesized with Web
// Audio on the sound's own AudioContext (audio.js) and played into its music bus, so the Music slider
// and "Sound on" govern it. Three layers crossfade by an intensity from 0 to 1: calm (slow pad chords,
// a few plucked notes) while everyone builds, tension (a low pulse and a soft drum) as fighting starts,
// battle (drums, an arpeggio, brass-like stabs) in a big fight. A Command Center falling gets a sting
// and the end of the match a held chord. The setting is `score` in the audio settings; while it is on,
// audio.js keeps its looped soundtrack quiet.
//
// The intensity is worked out once a tick (tick) from who is attacking and what was just hurt, and
// eased over a few seconds in the scheduler, which queues notes a little ahead on the context's clock.

const BPM = 90;
const STEP = 60 / BPM / 4;          // a sixteenth note, in seconds
const AHEAD = 0.3;                  // how far ahead notes are queued
const EVERY_MS = 80;                // how often the scheduler looks
const QUIET_AFTER_MS = 3000;        // no new tick for this long (paused, a replay stopped): the music rests
const LEVEL = 0.5;                  // under the effects: the music bus is already well below them
const RISE = 2.0, FALL = 7.0;       // seconds for the intensity to swell and to relax

// One chord a bar, D dorian: Dm, F, C, G. MIDI notes, low to high.
const CHORDS = [
  [50, 53, 57, 62],
  [53, 57, 60, 65],
  [48, 52, 55, 60],
  [55, 59, 62, 67],
];
const PLUCKS = [[0, 3], [6, 2], [10, 1]];              // calm: [step, chord note], an octave up
const ARP = [0, 1, 2, 3, 2, 1, 2, 3, 0, 2, 1, 3, 2, 1, 2, 3];
const STABS = [0, 10];                                  // battle: steps the brass hits on

const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (a, b, v) => { const t = clamp01((v - a) / (b - a)); return t * t * (3 - 2 * t); };

export class Music {
  /** audio: the view's GameAudio (its context, music bus and settings). */
  constructor(audio) {
    this.audio = audio;
    this.ctx = null;
    this.timer = setInterval(() => this.schedule(), EVERY_MS);
    this.intensity = 0;
    this.target = 0;
    this.step = 0;
    this.nextTime = 0;
    this.playing = false;
    this.lastTick = 0;          // performance.now() of the last state
    this.tickNo = -1;
    this.paused = false;
    this.ended = false;
    this.hp = new Map();        // unit or building id -> hp at the last tick
    this.seen = new Map();      // the same, being filled for this tick (the two swap)
    this.centers = -1;          // Command Centers standing at the last tick
  }

  get wanted() {
    const a = this.audio;
    return !!(a?.live && a.settings.score && a.settings.music > 0 && !this.paused && !this.ended
      && performance.now() - this.lastTick < QUIET_AFTER_MS);
  }

  /** The layers' gains and filters, built once the sound has a context. */
  build() {
    const ctx = this.audio.ctx;
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(this.audio.bus.music);
    this.layers = {};
    for (const [name, cutoff] of [['calm', 1100], ['tense', 700], ['battle', 2200]]) {
      const gain = ctx.createGain(), filter = ctx.createBiquadFilter();
      gain.gain.value = 0;
      filter.type = 'lowpass';
      filter.frequency.value = cutoff;
      filter.Q.value = 0.5;
      filter.connect(gain).connect(this.out);
      this.layers[name] = { gain, in: filter };
    }
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, len);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  /**
   * Once a tick, with the spectator state: how hard the fighting is, 0 to 1. Counts units attacking,
   * units and buildings that lost health since the last tick; a building under attack weighs more.
   */
  tick(s) {
    if (!s || !this.audio) return;
    const jumped = s.tick < this.tickNo || s.tick - this.tickNo > 20;   // a seek in a replay, or the first state
    this.tickNo = s.tick;
    this.lastTick = performance.now();
    this.paused = !!s.paused;
    const prev = this.hp, seen = this.seen;
    seen.clear();
    let fight = 0, centers = 0;
    for (const u of s.units || []) {
      if (u.activity === 'Attacking') fight += 1;
      const was = prev.get(u.id);
      if (!jumped && was != null && u.hp < was) fight += 0.5;
      seen.set(u.id, u.hp);
    }
    for (const b of s.buildings || []) {
      if (b.type === 'CommandCenter') centers++;
      const was = prev.get(b.id);
      if (!jumped && was != null && b.hp < was) fight += 3;
      seen.set(b.id, b.hp);
    }
    this.hp = seen;
    this.seen = prev;
    this.target = 1 - Math.exp(-fight / 14);
    const over = !!s.outcome;
    if (!jumped && this.playing) {
      if (over && !this.ended) this.finale();
      else if (!over && centers < this.centers) this.sting();
    }
    this.centers = centers;
    this.ended = over;
  }

  schedule() {
    const want = this.wanted;
    if (!this.ctx) {
      if (!want) return;
      this.build();
    }
    const ctx = this.ctx, now = ctx.currentTime;
    if (want !== this.playing) {
      this.playing = want;
      this.out.gain.cancelScheduledValues(now);
      this.out.gain.setTargetAtTime(want ? LEVEL : 0, now, want ? 0.6 : 0.25);
      if (want) { this.nextTime = now + 0.1; this.step = 0; }
    }
    if (!want) return;
    // The fight a few seconds ago still counts: quick to swell, slow to relax.
    const gap = EVERY_MS / 1000, to = this.target;
    this.intensity += (to - this.intensity) * (1 - Math.exp(-gap / (to > this.intensity ? RISE : FALL)));
    const i = this.intensity, L = this.layers;
    L.calm.gain.gain.setTargetAtTime(1 - 0.55 * smooth(0.3, 0.9, i), now, 0.4);
    L.tense.gain.gain.setTargetAtTime(smooth(0.12, 0.4, i), now, 0.4);
    L.battle.gain.gain.setTargetAtTime(smooth(0.45, 0.8, i), now, 0.4);
    if (this.nextTime < now) this.nextTime = now + 0.05;    // the tab was away: don't play catch-up
    while (this.nextTime < now + AHEAD) {
      this.playStep(this.step, this.nextTime, i);
      this.step = (this.step + 1) % (16 * CHORDS.length);
      this.nextTime += STEP;
    }
  }

  playStep(n, t, i) {
    const bar = Math.floor(n / 16), s = n % 16, chord = CHORDS[bar], L = this.layers;
    // Calm: a pad chord a bar, each swelling into the next, and three plucked notes.
    if (s === 0) for (const m of chord) this.note(L.calm.in, 'triangle', m, t, 16 * STEP, 0.07, 1.1, 1.6);
    for (const [at, k] of PLUCKS) if (s === at) this.note(L.calm.in, 'triangle', chord[k] + 12, t, 0.5, 0.11, 0.01, 0.5);
    // Tension: the chord's root pulsing low on every beat, a soft drum on one and three.
    if (i > 0.08) {
      if (s % 4 === 0) this.note(L.tense.in, 'sine', chord[0] - 12, t, 0.3, 0.3, 0.02, 0.2);
      if (s % 8 === 0) this.drum(L.tense.in, t, 0.35);
    }
    // Battle: a drum on every beat, a snare on two and four, hats between, an arpeggio and brass.
    if (i > 0.4) {
      if (s % 4 === 0) this.drum(L.battle.in, t, 0.5);
      if (s % 8 === 4) this.hit(L.battle.in, t, 0.16, 0.14, 1400);
      if (s % 2 === 0) this.hit(L.battle.in, t, 0.035, 0.04, 6000);
      this.note(L.battle.in, 'sawtooth', chord[ARP[s]] + 12, t, STEP * 0.9, 0.05, 0.005, 0.08);
      if (STABS.includes(s)) for (const m of chord) this.note(L.battle.in, 'sawtooth', m, t, 0.4, 0.06, 0.03, 0.25);
    }
  }

  /** One note: an oscillator through its own envelope (attack, hold to dur, release). */
  note(out, type, midi, t, dur, level, attack, release) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.value = hz(midi);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + attack);
    g.gain.setValueAtTime(level, t + Math.max(attack, dur));
    g.gain.linearRampToValueAtTime(0, t + Math.max(attack, dur) + release);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + Math.max(attack, dur) + release + 0.02);
    o.onended = () => g.disconnect();
  }

  /** A low drum: a sine falling from 110 Hz. */
  drum(out, t, level) {
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + 0.3);
    o.onended = () => g.disconnect();
  }

  /** A burst of noise around a pitch: the snare (low, longer) and the hats (high, short). */
  hit(out, t, dur, level, pitch) {
    const ctx = this.ctx, src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = this.noise;
    f.type = 'bandpass';
    f.frequency.value = pitch;
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, (t * 7) % 0.5, dur + 0.02);
    src.onended = () => g.disconnect();
  }

  /** A Command Center fell: a low drum and a falling fifth. */
  sting() {
    const t = this.ctx.currentTime + 0.05, out = this.layers.tense.in;
    this.drum(this.out, t, 0.6);
    this.note(out, 'sawtooth', 57, t, 0.35, 0.16, 0.02, 0.3);
    this.note(out, 'sawtooth', 50, t + 0.4, 1.2, 0.18, 0.02, 1.2);
    this.note(out, 'sine', 38, t + 0.4, 1.4, 0.3, 0.02, 1.2);
    this.layers.tense.gain.gain.setTargetAtTime(1, t, 0.05);
  }

  /** The match is over: one held D minor chord, then quiet. It rings on after the layers stop. */
  finale() {
    const ctx = this.ctx, t = ctx.currentTime + 0.1, g = ctx.createGain(), f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1400;
    g.gain.value = LEVEL;
    f.connect(g).connect(this.audio.bus.music);
    for (const m of [38, 50, 57, 62, 65, 69]) this.note(f, 'triangle', m, t, 2.5, 0.09, 0.4, 3.5);
    setTimeout(() => g.disconnect(), 8000);
  }

  dispose() {
    clearInterval(this.timer);
    this.timer = 0;
    try { this.out?.disconnect(); } catch { /* the context is already closed */ }
    this.audio = null;
  }
}
