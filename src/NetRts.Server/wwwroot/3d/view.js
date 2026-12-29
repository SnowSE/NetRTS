// 3D match view: a WebGL renderer for the same spectator frames the 2D map draws. Fed with setMap()
// and setState() exactly like MapView, so it works for live matches and replays alike.
import * as THREE from 'three';
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { Terrain } from './terrain.js';
import { buildModels } from './models.js';
import { entityMaterial, entityDepthMaterial, NO_CUT } from './material.js';
import { formicSlots, formicUnits } from './formics.js';
import { Effects } from './effects.js';
import { CameraRig, ZOOM_KEYS, ZOOM_STEP } from './camera.js';
import { clamp } from './noise.js';
import { loadText, saveText } from '../storage.js';
import { Commentary } from './commentary.js';
import { drawTowerShot } from './towers.js';
import { TOWER_RANGE, towerShotsOf } from '../towershots.js';
import { applyMood, moodFor, setupSky, updateLight } from './atmosphere.js';
import { buildComposer, warmUp } from './post.js';
import { FramePace, LEVELS, weakDevice } from './pace.js';
import { UnitIcons } from './icons.js';
import { teamOf, teamRGB } from './team.js';
import { updateNameTags, updateWorkTags, declutter, landmarkTag } from './labels.js';
import { TeamRings, HealthBars } from './unitmarks.js';
import { directorSpot } from './director.js';
import { Instances } from './instances.js';
import { updateShells, updateBuildings, updateRuins } from './buildingframe.js';
import { enemyFinder, unitRecord, updateUnits } from './unitframe.js';
import { Formation } from './formation.js';
import { Crowd } from './crowd.js';

const QUALITY_KEY = 'netrts.3d.quality';
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// The room a unit takes on the ground, in tiles (formation.js keeps units this far apart).
const ROOM = { Worker: 0.15, Soldier: 0.17, Archer: 0.16, Scout: 0.22, Trebuchet: 0.36 };

export class View3D {
  /**
   * container: the element to fill. Options: badger (Snow College theme), names (slot -> name).
   * Manual mode, for frame-exact rendering (the promo video): pass manual: true and the canvas to draw
   * on; nothing animates by itself, the caller sets the clock (setClock), the camera, and calls
   * renderFrame(dt) for each frame.
   */
  constructor(container, { badger = false, names = () => new Map(), manual = false, canvas = null, labels = true, quality: fixedQuality = null, audio = null } = {}) {
    this.container = container;
    this.badger = badger;
    this.names = names;
    this.manual = manual;
    this.clockMs = 0;
    this.gameMs = performance.now(); // the picture's clock: follows the wall clock, but stops while paused
    this.holdAt = null;          // paused: the clock runs on to here (the newest frame on screen), then stops
    this.range = null;           // the hovered guard tower's range outline: { id, group }
    this.unitScale = 1;          // promo close-ups draw units larger...
    // Buildings stand about twice a worker's height. Wider than this would spill into the next tile, where
    // units stand.
    this.buildingScale = 1.35;
    this.relief = 1;             // plateau height (set before setMap)
    this.timeScale = 1;          // match seconds per real second (the promo plays matches slowed down)
    this.arrowScale = 1;         // flying arrows, drawn bigger in the promo so they read on video
    this.highlight = null;       // Set of unit ids whose rings pulse
    this.map = null;
    this.state = null;
    this.vision = null;
    this.units = new Map();      // id -> animated unit
    this.positions = new Map();
    this.formation = new Formation();  // id -> where each living unit is in the frame being drawn (unitframe.js)
    this.buildings = new Map();  // id -> building record
    this.corpses = [];
    this.ruins = [];             // buildings coming down (updateRuins)
    this.shells = new Map();     // "attackerId:firedTick" -> a siege shot the view is flying (updateShells)
    this.oreMax = new Map();
    this.lastSet = 0;
    this.interval = 300;
    this.lagS = 300;             // how far behind the newest frame the picture runs, eased
    this.queue = [];             // effects waiting for the picture to catch up
    this.hotspots = [];          // recent explosions, for the director
    this.grid = false;
    this.alive = true;
    this.onHoverTile = null;     // (tile | null, {x, y}) => void
    this.onPickBuilding = null;  // (building | null) => void: set, a click on a building reports it rather than flying there
    this.onModeChange = null;
    this.onFollowChange = null;  // (unit | null) => void

    const renderer = new THREE.WebGLRenderer({ canvas: canvas ?? undefined, antialias: false, powerPreference: 'high-performance', alpha: false, preserveDrawingBuffer: manual });
    // The level of detail (pace.js): Auto, unless the viewer picked a level. Auto starts a weak computer
    // near the bottom of the ladder and anything else in the middle, and climbs from there if it copes.
    const level = [fixedQuality, this.storedQuality()].find((l) => LEVELS[l]) ?? 'auto';
    this.pace = new FramePace(this, level, weakDevice(renderer.getContext()) ? 1 : 3);
    // Khronos neutral: it keeps team colors, brick and roofs the colors they were painted, where ACES
    // pulled everything toward gray-green.
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Shadows are drawn when renderFrame asks (once a frame, or every few on the lowest rungs): left to
    // itself, three.js redraws them for every pass that renders the scene, two or three times a frame.
    renderer.shadowMap.autoUpdate = false;
    renderer.domElement.className = 'map3d-canvas';
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute('role', 'img');
    renderer.domElement.setAttribute('aria-label', '3D battlefield. Drag to pan, right-drag to turn, scroll to zoom, click a unit to follow it.');
    if (!canvas) container.appendChild(renderer.domElement);
    this.renderer = renderer;

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'map3d-labels';
    this.labels.domElement.hidden = !labels;

    // Sound (the spectate page's GameAudio): effects placed in the scene, and the players' voices,
    // with captions of what they say.
    this.audio = audio;
    this.captions = document.createElement('div');
    this.captions.className = 'map3d-captions';
    this.captions.setAttribute('aria-live', 'polite');
    container.appendChild(this.captions);
    this.commentary = audio ? new Commentary(audio, { badger, names, hive: (slot) => this.formics.has(slot), onCaption: (...said) => this.caption(...said) }) : null;
    container.appendChild(this.labels.domElement);

    this.scene = new THREE.Scene();
    this.scene.add(this.tags = new THREE.Group());   // every label, so drawing them looks through these and not the whole scene
    this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.08, 900);
    this.clock = new THREE.Clock();
    this.models = buildModels(badger);
    this.formics = new Set();    // the seats the Formics play: their units are insects (formics.js)
    this.mat = entityMaterial();
    this.unitMat = entityMaterial({ rim: true });   // units: edges lit in the team color, more so from afar
    this.crowd = new Crowd(this);                   // units far from the camera, drawn by the graphics card (crowd.js)
    this.farScale = 1;           // units drawn larger as the camera pulls back (readability)
    this.depthMat = entityDepthMaterial();
    setupSky(this);

    const loop = () => {
      if (!this.alive) return;
      this.raf = requestAnimationFrame(loop);
      this.frame();
    };
    if (!manual) this.raf = requestAnimationFrame(loop);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas ?? container);
  }

  storedQuality() { return loadText('localStorage', QUALITY_KEY); }

  // ---------------------------------------------------------------- scene

  setMap(map) {
    if (this.map && this.map.width === map.width && this.map.height === map.height
      && this.map.terrain.join('') === map.terrain.join('')) return;
    this.showRange(null);
    this.map = map;
    this.terrain?.dispose();
    if (this.terrain) this.scene.remove(this.terrain.group);
    this.terrain = new Terrain(map, { relief: this.relief, landmarks: this.badger });
    this.landmarkLabels?.forEach((o) => o.removeFromParent());
    this.landmarkLabels = (this.terrain.landmarkTags || []).map(landmarkTag);
    this.landmarkLabels.forEach((o) => this.tags.add(o));
    this.terrain.uniforms.uGrid.value = this.grid ? 1 : 0;
    this.scene.add(this.terrain.group);
    const span = Math.max(map.width, map.height);
    this.scene.fog.near = span * 1.3;
    applyMood(this, this.fixedMood ?? moodFor(this.terrain.seed));
    this.scene.fog.far = span * this.mood.fogFar;
    this.effects?.dispose();
    this.effects = new Effects(this.scene, this.terrain);
    this.effects.setLight(this.mood);
    this.effects.onSound = (kind, p) => this.sound(kind, p);
    this.effects.lights = this.lights;
    this.rig?.dispose();
    this.rig = new CameraRig(this.camera, this.renderer.domElement, this.terrain);
    this.rig.onModeChange = (m) => { if (m !== 'follow') this.setFollowed(null); this.onModeChange?.(m); };
    this.rig.onPick = (x, y) => this.pick(x, y);
    this.rig.onHover = (x, y) => this.hover(x, y);
    this.buildLayers();
    this.units.clear();
    this.positions.clear();
    this.crowd.reset();
    this.buildings.clear();
    this.corpses.length = 0;
    this.buildPost();
    this.resize();
    // Compile the scene's shaders in the background (where the browser can), so the page stays
    // responsive; nothing is drawn until they're ready, which would otherwise compile them on the spot.
    this.ready = false;
    const done = () => { if (this.terrain && this.alive) { warmUp(this.post); this.ready = true; this.onReady?.(); } };
    if (this.manual) done();
    else {
      const compiling = this.renderer.compileAsync(this.scene, this.camera).then(done, done);
      this.compiling = compiling.finally(() => { if (this.compiling === compiling) this.compiling = null; });
    }
  }

  buildLayers() {
    for (const l of Object.values(this.layers || {})) l.dispose?.();
    for (const l of [...this.bLayers?.values() || [], ...this.uLayers?.values() || []]) l.dispose();
    this.bLayers = new Map();    // building model key -> Instances, made when a model first appears
    this.uLayers = new Map();    // unit model -> Instances, likewise (unitLayer)
    this.rings?.dispose();
    this.bars?.dispose();
    for (const l of this.labelObjs?.values() || []) { l.removeFromParent(); }
    for (const l of this.workObjs?.values() || []) { l.removeFromParent(); }
    const L = {};
    L.deposit = new Instances(this.scene, this.models.deposit, this.mat, this.depthMat, 32);
    L.nugget = new Instances(this.scene, this.models.nugget, this.mat, this.depthMat, 32);
    L.shield = new Instances(this.scene, this.models.shield, this.mat, this.depthMat, 16);
    L.scaffold = new Instances(this.scene, this.models.scaffold, this.mat, this.depthMat, 8);
    L.beam = new Instances(this.scene, this.models.beam, this.mat, this.depthMat, 32);
    L.fortStone = new Instances(this.scene, this.models.fortify.stone, this.mat, this.depthMat, 16);
    L.fortButtress = new Instances(this.scene, this.models.fortify.buttresses, this.mat, this.depthMat, 16);
    L.shell = new Instances(this.scene, this.models.shell, this.mat, this.depthMat, 16);
    for (const k of ['nugget', 'deposit']) L[k].mesh.castShadow = k === 'deposit';
    this.layers = L;

    this.rings = new TeamRings(this.scene);   // under every unit

    // The followed unit's marker.
    if (!this.marker) {
      this.marker = new THREE.Mesh(new THREE.RingGeometry(0.26, 0.32, 40).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, depthWrite: false, toneMapped: false }));
      this.marker.renderOrder = 2;
      this.marker.visible = false;
      this.scene.add(this.marker);
    }

    this.icons?.dispose();
    this.icons = new UnitIcons(this.scene);
    this.bars = new HealthBars(this.scene);
    this.labelObjs = new Map();
    this.workObjs = new Map();   // building id -> its "working on" tag
  }

  // ---------------------------------------------------------------- quality

  /** Pick a level of detail (pace.js LEVELS: auto, low, medium, high, ultra), remembered for next time. */
  setQuality(q) {
    if (!LEVELS[q]) return;
    this.pace.setLevel(q);
    saveText('localStorage', QUALITY_KEY, q);
    this.applyDetail();
  }

  /** The next level along (Auto → Low → Medium → High → Ultra → Auto), remembered like setQuality. */
  cycleQuality() {
    const order = Object.keys(LEVELS);
    this.setQuality(order[(order.indexOf(this.pace.level) + 1) % order.length]);
  }

  get quality() { return this.pace.level; }
  /** The level for a button: a picked one by name, Auto with the detail it has reached. */
  get qualityName() { return this.pace.level === 'auto' ? `Auto (${this.pace.settings.name})` : LEVELS[this.pace.level].name; }
  /** 1 to 3 by the detail shown now, for a signal-bars icon. */
  get qualityLevel() { return [1, 1, 2, 2, 3, 3, 3][this.pace.rung]; }

  /** Render resolution for the rung the view stands on: the screen's, scaled, within the rung's cap. */
  pixelRatio() { const r = this.pace.settings; return Math.min((window.devicePixelRatio || 1) * r.scale, r.cap); }

  /** Stand on the pacer's rung: switch passes, size buffers and thin the grass. Nothing here compiles. */
  applyDetail() {
    const r = this.pace.settings, post = this.post;
    this.terrain?.grass.setShare(r.grass);
    this.lights.setSize(r.lights);
    if (this.sun.shadow.mapSize.x !== r.shadow) { this.sun.shadow.mapSize.set(r.shadow, r.shadow); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; }
    this.renderer.shadowMap.needsUpdate = true;
    let resize = this.renderer.getPixelRatio() !== this.pixelRatio();
    if (post) {
      post.ao.enabled = r.ao > 0;
      if (r.ao && post.ao.share !== r.ao) { post.ao.share = r.ao; resize = true; }
      post.bloom.enabled = r.bloom;
      post.smaa.enabled = r.smaa;
      post.fxaa.enabled = !!r.fxaa;
    }
    if (resize) { this.renderer.setPixelRatio(this.pixelRatio()); this.resize(true); }
  }

  /** The post-processing chain (post.js), built once per map with every pass, for the rungs to switch. */
  buildPost() {
    this.composer?.dispose();
    this.renderer.setPixelRatio(this.pixelRatio());
    this.post = buildComposer(this);
    ({ composer: this.composer, bokeh: this.bokeh, gradePass: this.gradePass } = this.post);
    this.applyDetail();
    this.resize(true);
  }

  resize(force = false) {
    // Manual mode draws at the canvas's own size and leaves its styling to the page.
    const fixed = this.manual && this.renderer.domElement.width > 1;
    const w = fixed ? this.renderer.domElement.width : Math.max(1, this.container.clientWidth);
    const h = fixed ? this.renderer.domElement.height : Math.max(1, this.container.clientHeight);
    if (!force && w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.renderer.setSize(w, h, false);
    if (!fixed) {
      this.renderer.domElement.style.width = `${w}px`;
      this.renderer.domElement.style.height = `${h}px`;
    }
    this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.composer?.setSize(w, h);
    this.composer?.setPixelRatio?.(this.renderer.getPixelRatio());
    this.effects?.resize(size.y, this.camera.fov);
  }

  // ---------------------------------------------------------------- state

  setVision(slot) {
    this.vision = slot;
    this.applyVision();
    this.updateWork();
  }

  applyVision() {
    if (!this.terrain) return;
    const p = this.vision == null ? null : this.state?.players.find((pl) => pl.slot === this.vision);
    this.terrain.setVisibility(p?.visibility);
    this.visRows = p?.visibility?.length ? p.visibility : null;
  }

  /**
   * The view draws a little behind the newest frame (about two ticks), so every unit always has its next
   * position in hand and can glide there on a smooth curve instead of lurching when a tick lands early
   * or stopping when one is late. Effects are delayed by the same amount so they line up.
   */
  get lag() { return reducedMotion() ? 0 : this.lagS; }

  /** Run fn when the picture catches up with the frame arriving now (plus extra ms). */
  later(fn, extra = 0) { this.queue.push({ t: this.now() + this.lag + extra, fn }); }

  setState(s) {
    if (!this.terrain) return;
    const prev = this.state;
    const now = this.now();
    const step = prev && s.tick === prev.tick + 1;
    const same = prev && s.tick === prev.tick;
    const jump = !step && !same;
    if (step && this.holdAt == null) {
      // Pace the animation to however long ticks are really taking (live pace or replay speed).
      const gap = now - this.lastSet;
      this.interval = clamp(this.interval * 0.7 + gap * 0.3, 30, 1500);
      // The slowest recent gap, fading: the picture must stay behind even the late ticks.
      this.gapMax = Math.max(Math.min(gap, 1600), (this.gapMax ?? gap) * 0.96);
    } else if (jump) {
      // A few ticks missed (a late frame on a live match) is not a seek: smoke, rubble, the fallen and scorched ground stay.
      if (!prev || s.tick < prev.tick || s.tick > prev.tick + 8) {
        this.effects.clear();
        this.ruins.length = 0;
        this.corpses.length = 0;
        this.queue.length = 0;
      }
      this.shells.clear();
    }
    if (this.range && !s.buildings.some((b) => b.id === this.range.id)) this.showRange(null);
    this.lastSet = now;
    if (this.holdAt != null) this.holdAt = now + this.lag;   // paused: play this frame out, then stop
    this.state = s;
    this.formics = formicSlots(s.players);
    const fx = step && !reducedMotion();
    const q = (fn, extra = 0) => { if (fx) this.later(fn, extra); };
    const lag = this.lag;

    for (const r of s.resources) this.oreMax.set(r.id, Math.max(this.oreMax.get(r.id) || 0, r.remaining, 500));

    // Where everything stands at the end of this tick.
    const where = new Map();
    for (const b of s.buildings) where.set(b.id, { x: b.x + 0.5, z: b.y + 0.5, building: b });
    for (const r of s.resources) where.set(r.id, { x: r.x + 0.5, z: r.y + 0.5, resource: r });
    // Each unit gets a place of its own near its tile, clear of cliffs, buildings and grub patches (formation.js).
    const taken = new Set();
    for (const b of s.buildings) taken.add(b.y * 4096 + b.x);
    for (const r of s.resources) taken.add(r.y * 4096 + r.x);
    const places = this.formation.place(s.units, {
      radiusOf: (u) => ROOM[u.type] || 0.16,
      blocked: (x, z) => this.terrain.isRock(x, z) || taken.has(z * 4096 + x),
      fresh: jump
    });
    s.units.forEach((u, i) => where.set(u.id, { x: places.x[i], z: places.z[i], unit: u, scale: 1 }));

    // Units: record where each one will be, appear, take hits, fall.
    const seen = new Set();
    const hurt = [];
    for (const u of s.units) {
      seen.add(u.id);
      const w = where.get(u.id);
      let a = this.units.get(u.id);
      if (!a) {
        a = unitRecord(u, step ? now : -Infinity);
        this.units.set(u.id, a);
        q(() => this.effects.spawn(this.ground(w.x, w.z), teamRGB(u.owner)));
      } else if (fx && u.hp < a.u.hp) {
        hurt.push(u);
      }
      if (jump || !a.path.length) a.path = [{ t: now, x: w.x, z: w.z }];
      else if (same) Object.assign(a.path[a.path.length - 1], { x: w.x, z: w.z });
      else {
        // Keep plenty: the stretch being drawn is a few ticks back and needs the points either side.
        a.path.push({ t: now, x: w.x, z: w.z });
        if (a.path.length > 16) a.path.shift();
      }
      a.u = u;
      a.scale = w.scale;
      a.tx = w.x; a.tz = w.z;
    }
    for (const [id, a] of this.units) {
      if (seen.has(id) || a.deathT != null) continue;
      if (jump) { this.units.delete(id); this.positions.delete(id); continue; }
      // It falls when the picture reaches this tick (see updateUnits).
      a.deathT = now;
      a.deathFx = fx;
    }

    // Siege shots: the view flies each one itself (updateShells), from when the picture reaches the tick
    // it was fired until the frame it has come down in. A shot is known by who fired it and when, so it's
    // only launched once however many frames it shows up in.
    const shelled = new Set();   // tiles a shot came down on in this frame
    for (const sh of s.shells || []) {
      const key = `${sh.attackerId}:${sh.firedTick}`;
      const due = now + lag + Math.max(0, sh.landsTick - s.tick) * this.interval;
      let r = this.shells.get(key);
      if (!r) {
        r = { sh, t0: now + lag - Math.max(0, s.tick - sh.firedTick) * this.interval, t1: due };
        this.shells.set(key, r);
        const a = this.units.get(sh.attackerId);
        if (a && (!a.fireT || r.t0 > a.fireT)) { a.fireT = r.t0; a.aim = { x: sh.x + 0.5, z: sh.y + 0.5, until: due }; }
      }
      if (!r.pinned) r.t1 = Math.max(r.t0 + 120, due);
    }
    for (const [key, r] of this.shells) {
      if (r.landed && r.sh.landsTick < s.tick - 1) { this.shells.delete(key); continue; }
      if (r.pinned || r.sh.landsTick > s.tick) continue;
      // It comes down in this frame: land it as the picture gets here, with the hits it does.
      r.pinned = true;
      r.t1 = Math.max(r.t0 + 120, now + lag);
      shelled.add(r.sh.y * 4096 + r.sh.x);
    }

    // Who hit whom: archers loose arrows, melee units strike; towers fire too (towerShotsOf, below).
    const attackers = new Map();
    for (const u of s.units) {
      if (u.activity !== 'Attacking' || u.targetId == null) continue;
      if (!attackers.has(u.targetId)) attackers.set(u.targetId, []);
      attackers.get(u.targetId).push(u);
    }
    const flight = Math.min(0.6, this.interval * 0.0009 + 0.12);
    // Fighters swing on their own rhythm (see updateUnits); here we only need to know whether units
    // were behind a hit, or whether it came from a tower.
    const strike = (targetId) => (attackers.get(targetId) || []).length;

    // What each fighter is hitting: its target, or, attack-moving, the nearest enemy within reach.
    const nearestEnemy = enemyFinder(s.units);
    for (const u of s.units) {
      const a = this.units.get(u.id);
      if (u.activity !== 'Attacking') { a.tgt = null; continue; }
      const t = u.targetId != null ? where.get(u.targetId) : null;
      if (t && !t.resource) {
        a.tgt = t.unit ? { id: u.targetId, unit: true }
          : { id: u.targetId, x: t.x, z: t.z, h: this.models.building(t.building.type, t.building.owner).height * this.buildingScale };
        continue;
      }
      // Frames don't always name the target while a unit is attack-moving, and a crowd stacked on one
      // tile beside a building fights from a little further back, so look a tile beyond reach.
      const reach = (u.type === 'Archer' ? 4 : u.type === 'Trebuchet' ? 7 : 1) + 1;
      const foe = nearestEnemy(u, reach);
      let best = foe && { id: foe.unit.id, unit: true }, bd = foe ? foe.d : Infinity;
      for (const b of s.buildings) {
        if (b.owner === u.owner) continue;
        const d = Math.max(Math.abs(b.x - u.x), Math.abs(b.y - u.y));
        if (d <= reach && d < bd) {
          bd = d;
          best = { id: b.id, x: b.x + 0.5, z: b.y + 0.5, h: this.models.building(b.type, b.owner).height * this.buildingScale };
        }
      }
      a.tgt = best;
    }
    for (const u of hurt) {
      const a = this.units.get(u.id);
      if (shelled.has(u.y * 4096 + u.x)) {
        // Caught under a siege shot: hit as it lands (updateShells), not by whoever is targeting it.
        a.hitT = now + lag + 30;
        a.hitFrom = null;
        continue;
      }
      const archer = this.anyArcher(attackers.get(u.id));
      a.hitT = now + lag + (archer ? 140 + flight * 1000 : 150);
      a.hitFrom = attackers.get(u.id)?.[0];
    }
    for (const shot of towerShotsOf(prev, s)) drawTowerShot(this, shot, q);

    // Buildings: rise, finish, take hits, burn, explode.
    const bSeen = new Set();
    for (const b of s.buildings) {
      bSeen.add(b.id);
      const rec = this.buildings.get(b.id);
      const p = this.ground(b.x + 0.5, b.y + 0.5);
      const def = this.models.building(b.type, b.owner);
      if (!rec) {
        q(() => this.effects.dust(p, 14, [0.62, 0.55, 0.44], 0.9));
        this.buildings.set(b.id, { b, hitT: -1e9, bornT: step ? now : -Infinity, cut: b.completed ? NO_CUT : def.height * Math.max(0.04, b.constructionPercent / 100) });
        continue;
      }
      if (b.completed && !rec.b.completed) q(() => this.effects.completed(p, teamRGB(b.owner), def.height * this.buildingScale));
      if (!b.completed && b.constructionPercent > rec.b.constructionPercent) {
        rec.workT = now + lag;
        if (Math.random() < 0.5) q(() => this.effects.dust(p, 2, [0.7, 0.62, 0.5], 0.5));
      }
      if (fx && b.hp < rec.b.hp && b.completed) {
        rec.hitT = now + lag + (shelled.has(b.y * 4096 + b.x) ? 30 : 150);
        strike(b.id, p, def.height);
      }
      rec.b = b;
    }
    for (const [id, rec] of this.buildings) {
      if (bSeen.has(id) || rec.deathT != null) continue;
      if (jump) { this.buildings.delete(id); continue; }
      rec.deathT = now;
      rec.deathFx = fx;
    }
    for (const r of prev?.resources || []) {
      if (!s.resources.some((x) => x.id === r.id)) q(() => this.effects.dust(this.ground(r.x + 0.5, r.y + 0.5), 10, [0.75, 0.62, 0.3], 0.6));
    }
    this.applyVision();
    this.crowd.tick(now, { jump, same });
    this.updateLabels();
    this.updateWork();
    if (this.commentary) {
      // A live stream may skip a tick or two; a seek in a replay starts the commentary afresh.
      const close = prev && s.tick > prev.tick && s.tick - prev.tick <= 5;
      if (!close && !same) this.commentary.reset();
      this.commentary.update(close ? prev : null, s, (fn) => this.later(fn));
    }
  }

  /**
   * A sound for something happening at p: only if it's in view, quieter the further away it is, and
   * panned to where it is on screen.
   */
  sound(kind, p, vol = 1) {
    if (!this.audio?.live) return;
    const v = this._snd ??= new THREE.Vector3();
    v.set(p.x, p.y, p.z).project(this.camera);
    if (v.z > 1 || Math.abs(v.x) > 1.05 || Math.abs(v.y) > 1.05) return;
    const d = this.camera.position.distanceTo(v.set(p.x, p.y, p.z));
    const near = 7;   // tiles: anything closer plays at full volume
    this.audio.sfx(kind, vol * Math.pow(near / Math.max(d, near), 1.3), clamp(v.copy(p).project(this.camera).x * 0.75, -1, 1));
  }

  /** Show who said what, in their color, for as long as they're talking (and a moment more). */
  caption(slot, name, text, secs, hive = false) {
    if (!this.audio?.settings.captions) return;
    const line = document.createElement('p');
    line.className = hive ? 'cap hive' : 'cap';
    const who = document.createElement('b');
    who.textContent = `${name}: `;
    who.style.color = `#${teamOf(slot).getHexString()}`;
    line.append(who, document.createTextNode(text));
    this.captions.appendChild(line);
    while (this.captions.children.length > 3) this.captions.firstChild.remove();
    setTimeout(() => line.remove(), (secs + 2) * 1000);
  }

  anyArcher(list) { return (list || []).some((u) => u.type === 'Archer'); }

  ground(x, z) { return new THREE.Vector3(x, this.terrain.heightAt(x, z), z); }

  // ---------------------------------------------------------------- per frame

  /** The view's clock in milliseconds: the wall clock, or whatever the caller set in manual mode. */
  now() { return this.manual ? this.clockMs : this.gameMs; }

  /**
   * Pause the picture with the match (or the replay): units finish moving to the newest frame, then
   * stand still, and effects freeze mid-air. A frame that arrives while paused (stepping) plays out,
   * then the picture stops again. The camera keeps working.
   */
  setPaused(on) {
    if (on === (this.holdAt != null)) return;
    if (on) this.holdAt = this.lastSet + this.lag;
    else {
      this.holdAt = null;
      // Time stood still for the picture, so don't count the pause as a slow tick.
      this.lastSet = this.gameMs;
    }
  }

  setClock(ms) { this.clockMs = ms; }

  frame() {
    if (!this.terrain || !this.ready) {
      this.renderer.setClearColor('#9fb3c2');
      this.renderer.clear();
      return;
    }
    const dt = Math.min(0.1, this.clock.getDelta());
    let g = this.gameMs + dt * 1000;
    if (this.holdAt != null) g = Math.max(this.gameMs, Math.min(g, this.holdAt));
    const gameDt = (g - this.gameMs) / 1000;
    this.gameMs = g;
    this.renderFrame(dt, gameDt);
  }

  /**
   * Draw one frame, dt seconds after the last; gameDt is how far the picture's clock moved (less than
   * dt while paused). In manual mode the caller has placed the camera.
   */
  renderFrame(dt, gameDt = dt) {
    const now = this.now();
    // Run two ticks behind (a little more if ticks arrive unevenly), so the curve through a unit's path
    // already knows the position after the stretch it's drawing and never bends mid-stride when a tick
    // lands. Ease toward it so speed changes don't jolt the picture.
    const lagGoal = clamp(Math.max(this.interval * 2.05, (this.gapMax ?? this.interval) * 1.05 + this.interval), 60, 2600);
    this.lagS = this.manual ? lagGoal : this.lagS + (lagGoal - this.lagS) * (1 - Math.exp(-2 * gameDt));
    if (this.queue.length) {
      const due = this.queue.filter((e) => e.t <= now);
      if (due.length) {
        this.queue = this.queue.filter((e) => e.t > now);
        for (const e of due) e.fn();
      }
    }
    if (!this.manual) this.rig.update(dt, this.effects.shake);
    this.readability();
    updateUnits(this, now, gameDt);
    this.crowd.frame(now);
    updateShells(this, now);
    updateBuildings(this, now, gameDt);
    this.effects.update(gameDt);
    this.terrain.marks.update(dt);
    this.terrain.grass.update(this.camera);
    updateLight(this, dt, gameDt);
    this.terrain.uniforms.uTime.value += dt;
    if (this.composer) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
    // The work tags fade out when the camera is far back, where they'd only be clutter.
    if ((this.tidyT = (this.tidyT ?? 0) + dt) > 0.15 && !this.manual) { this.tidyT = 0; declutter(this, this.w, this.h); }
    const far = this.rig.cur.dist > 30;
    if (far !== this.workFar) { this.workFar = far; this.labels.domElement.classList.toggle('work-far', far); }
    this.labels.render(this.tags, this.camera);
    this.pace.update();
  }

  /**
   * How far back the camera is decides how units are drawn: larger than life, with a stronger rim of
   * team color, and with map-key icons over them once they'd otherwise be specks. The promo (manual mode)
   * frames its own shots and keeps true scale.
   */
  readability() {
    let d = 10;
    if (!this.manual) {
      const c = this.camera.position;
      d = this.rig.mode === 'fly' ? (c.y - this.terrain.heightAt(c.x, c.z)) * 1.6 : this.rig.cur.dist;
    }
    this.farScale = this.manual ? 1 : clamp(1 + (d - 14) / 32, 1, 1.6);
    this.unitMat.userData.rim.value = 0.22 + 0.6 * clamp((d - 8) / 32, 0, 1);
    this.icons.begin(this.manual ? 0 : d, this.camera.aspect);
    // The director shoots like a film: letterboxed, with the fight in focus and the rest soft.
    const cinema = !this.manual && this.rig.mode === 'director';
    if (cinema !== this.cinema) { this.cinema = cinema; this.container.classList.toggle('map3d-cinema', cinema); }
    if (this.bokeh) {
      this.bokeh.enabled = cinema && this.pace.settings.dof && !reducedMotion();
      this.bokeh.uniforms.focus.value = d;
    }
  }

  visibleTo(x, y) {
    if (!this.visRows) return true;
    return this.visRows[y]?.[x] !== '0';
  }

  /** A unit's model: the Formics' insects (formics.js) in their seats, else the theme's. */
  unitDef(u) {
    if (!this.formics.has(u.owner)) return this.models.units[u.type];
    this.formicModels ??= formicUnits();
    return this.formicModels[u.type];
  }

  /** The instanced mesh a unit model is drawn with, made the first time the model shows up. */
  unitLayer(def) {
    if (!this.uLayers.has(def)) this.uLayers.set(def, new Instances(this.scene, def.geo, this.unitMat, this.depthMat, 64));
    return this.uLayers.get(def);
  }

  updateWork() { updateWorkTags(this); }
  updateLabels() { updateNameTags(this); }

  // ---------------------------------------------------------------- camera helpers for the page

  /** Center of the biggest fight right now, or a fresh explosion. */
  /** Where the director should look (director.js), worked out once per frame of the match. */
  hotspot() {
    const s = this.state;
    if (!s) return null;
    const now = this.now();
    this.hotspots = this.hotspots.filter((h) => now - h.t < 4000);
    if (this.hotCache?.tick !== s.tick) this.hotCache = { tick: s.tick, spot: directorSpot(s.units, this.hotspots, now, this.rig.director.subject) };
    return this.hotCache.spot;
  }

  setMode(mode) {
    if (!this.rig) return;
    if (mode === 'director') this.rig.startDirector(() => this.hotspot());
    else this.rig.setMode(mode);
  }

  get mode() { return this.rig?.mode ?? 'orbit'; }

  overview() { this.rig?.overview(); }
  zoom(f) { this.rig?.zoom(f); }
  /** One step in ('in') or out ('out'): what a zoom button or one press of + or - does. */
  zoomStep(dir) { this.zoom(dir === 'in' ? 1 / ZOOM_STEP : ZOOM_STEP); }
  /** 'in' or 'out' for a zoom key (+ = - _), else undefined: for pages that zoom on keys pressed outside the view. */
  zoomDir(key) { return ZOOM_KEYS[key]; }

  setGrid(on) {
    this.grid = on;
    if (this.terrain) this.terrain.uniforms.uGrid.value = on ? 1 : 0;
  }

  setFollowed(id) {
    this.followed = id;
    if (id == null) this.onFollowChange?.(null);
  }

  /** Click: follow the unit under the cursor, or look at the building there. */
  pick(clientX, clientY) {
    if (!this.positions) return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3();
    let best = null, bd = 26;
    for (const [id, p] of this.positions) {
      const a = this.units.get(id);
      v.set(p.x, this.terrain.heightAt(p.x, p.z) + 0.22, p.z).project(this.camera);
      if (v.z > 1) continue;
      const sx = r.left + (v.x + 1) / 2 * r.width, sy = r.top + (1 - v.y) / 2 * r.height;
      const d = Math.hypot(sx - clientX, sy - clientY);
      if (d < bd && (this.vision == null || a.u.owner === this.vision || this.visibleTo(a.u.x, a.u.y))) { bd = d; best = id; }
    }
    if (best != null) {
      this.follow(best);
      return;
    }
    const hit = this.rig.groundAt(clientX, clientY);
    const b = hit ? this.state?.buildings.find((x) => x.x === Math.floor(hit.x) && x.y === Math.floor(hit.z)) : null;
    // With onPickBuilding (the Block Bot cockpit) a click shows the building's details instead of
    // flying to it, and a click on open ground (null) closes them. Only what this view can see counts.
    if (this.onPickBuilding) {
      const seen = b && (this.vision == null || b.owner === this.vision || this.visibleTo(b.x, b.y));
      this.onPickBuilding(seen ? b : null);
      return;
    }
    if (b) this.rig.focus(b.x + 0.5, b.y + 0.5, 5);
  }

  /** Ride along with a unit (by id), as clicking it does. */
  follow(id) {
    if (!this.rig) return;
    this.setFollowed(id);
    this.rig.follow(() => {
      const p = this.positions?.get(this.followed);
      if (p) return new THREE.Vector3(p.x, this.terrain.heightAt(p.x, p.z) + 0.2, p.z);
      // The unit fell: linger where it went down, then let go.
      const lost = this.followedLost;
      if (lost && this.now() - lost.t < 2500) return new THREE.Vector3(lost.x, this.terrain.heightAt(lost.x, lost.z), lost.z);
      return null;
    });
  }

  /**
   * Look at a tile from dist away, pitch radians above the horizon (about 0.35 to 1.4) if given, leaving
   * the camera free to move.
   */
  lookAtTile(x, y, { dist = 7, pitch } = {}) {
    this.rig?.lookAt(x + 0.5, y + 0.5, { dist, pitch });
  }

  hover(clientX, clientY) {
    const hit = clientX == null || !this.map ? null : this.rig.groundAt(clientX, clientY);
    const x = hit ? Math.floor(hit.x) : -1, y = hit ? Math.floor(hit.z) : -1;
    const inside = hit && x >= 0 && y >= 0 && x < this.map.width && y < this.map.height;
    this.showRange(clientX == null ? null : this.towerAt(clientX, clientY, inside ? { x, y } : null));
    if (!this.onHoverTile) return;
    if (!inside) { this.onHoverTile(null); return; }
    const r = this.renderer.domElement.getBoundingClientRect();
    this.onHoverTile({ x, y }, { x: clientX - r.left, y: clientY - r.top });
  }

  /** The guard tower under the cursor: on the hovered tile, or whose tower is drawn under the cursor. */
  towerAt(clientX, clientY, tile) {
    const towers = (this.state?.buildings || []).filter((b) => b.type === 'GuardTower'
      && (this.vision == null || b.owner === this.vision || this.visibleTo(b.x, b.y)));
    const onTile = tile && towers.find((b) => b.x === tile.x && b.y === tile.y);
    if (onTile) return onTile;
    const r = this.renderer.domElement.getBoundingClientRect();
    const v = new THREE.Vector3();
    let best = null, bd = 28;
    for (const b of towers) {
      const h = this.models.building('GuardTower', b.owner).height * this.buildingScale;
      for (const up of [0.3, 0.65, 0.95]) {
        v.copy(this.ground(b.x + 0.5, b.y + 0.5)).setY(this.terrain.heightAt(b.x + 0.5, b.y + 0.5) + h * up).project(this.camera);
        if (v.z > 1) continue;
        const d = Math.hypot(r.left + (v.x + 1) / 2 * r.width - clientX, r.top + (1 - v.y) / 2 * r.height - clientY);
        if (d < bd) { bd = d; best = b; }
      }
    }
    return best;
  }

  /**
   * Outline what a guard tower can hit: a square, since its reach counts diagonal steps like straight
   * ones. Draped over the ground in the owner's color, faint, with a fainter wash inside.
   */
  showRange(b) {
    if (this.range?.id === (b?.id ?? null)) return;
    if (this.range) {
      this.scene.remove(this.range.group);
      this.range.group.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
      this.range = null;
    }
    if (!b || !this.terrain) return;
    const x0 = Math.max(0, b.x - TOWER_RANGE), z0 = Math.max(0, b.y - TOWER_RANGE);
    const x1 = Math.min(this.map.width, b.x + TOWER_RANGE + 1), z1 = Math.min(this.map.height, b.y + TOWER_RANGE + 1);
    const lift = 0.05;
    const col = teamOf(b.owner);
    const group = new THREE.Group();

    // The wash: a grid of quads, four to a tile, following the ground.
    const nx = (x1 - x0) * 4, nz = (z1 - z0) * 4;
    const fill = new THREE.PlaneGeometry(x1 - x0, z1 - z0, nx, nz).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, (z0 + z1) / 2);
    const fp = fill.attributes.position;
    for (let i = 0; i < fp.count; i++) fp.setY(i, this.terrain.heightAt(fp.getX(i), fp.getZ(i)) + lift);
    group.add(new THREE.Mesh(fill, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.07, depthWrite: false })));

    // The edge: a narrow ribbon around the square, inset so it sits inside the outermost tiles.
    const w = 0.07, pts = [];
    const side = (ax, az, bx, bz) => {
      const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) * 4));
      for (let i = 0; i < n; i++) pts.push([ax + (bx - ax) * i / n, az + (bz - az) * i / n]);
    };
    side(x0, z0, x1, z0); side(x1, z0, x1, z1); side(x1, z1, x0, z1); side(x0, z1, x0, z0);
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const pos = [], idx = [];
    for (const [px, pz] of pts) {
      // Step the inner edge toward the center along both axes, so corners stay square.
      const ix = px + Math.sign(cx - px) * w, iz = pz + Math.sign(cz - pz) * w;
      pos.push(px, this.terrain.heightAt(px, pz) + lift + 0.01, pz, ix, this.terrain.heightAt(ix, iz) + lift + 0.01, iz);
    }
    for (let i = 0; i < pts.length; i++) {
      const a = i * 2, c = ((i + 1) % pts.length) * 2;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
    const edge = new THREE.BufferGeometry();
    edge.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    edge.setIndex(idx);
    group.add(new THREE.Mesh(edge, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })));

    group.children.forEach((m) => { m.renderOrder = 2; });
    this.scene.add(group);
    this.range = { id: b.id, group };
  }

  destroy() {
    this.alive = false;
    this.showRange(null);
    this.captions.remove();
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.rig?.dispose();
    this.renderer.domElement.remove();
    this.labels.domElement.remove();
    // The GPU side waits for a shader compile still in flight (leaving the page while the valley is being
    // built): three.js polls the programs until they're ready and fails on ones already disposed.
    const release = () => {
      this.effects?.dispose();
      this.crowd?.dispose();
      for (const l of Object.values(this.layers || {})) l.dispose();
      for (const l of this.bLayers?.values() || []) l.dispose();
      this.icons?.dispose();
      this.terrain?.dispose();
      this.composer?.dispose();
      this.envRT?.dispose();
      this.renderer.dispose();
      this.renderer.forceContextLoss?.();
    };
    if (this.compiling) this.compiling.then(release, release);
    else release();
  }
}
