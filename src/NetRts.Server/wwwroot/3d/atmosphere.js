// 3D match view: the light a match is played in. Each map gets a time of day from its seed (a clear
// morning, high noon, golden hour, a gray day, dusk, or a moonlit night), which sets the sun, the sky, the
// haze and the color grade together, so the looks are each consistent and the same map always looks the
// same. Also here: fitting the sun's shadow map to what is in shot, and the small lights of a battle and
// of windows after dark (lights.js), kept up once a frame.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { clamp } from './noise.js';
import { Lights } from './lights.js';
import { GLOW } from './material.js';

const sunFrom = (elevation, azimuth) => new THREE.Vector3().setFromSphericalCoords(1,
  THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));

/**
 * The looks. sky: three.js Sky settings; grade: warm (highlight tint), cool (shadow tint), split (how much
 * of each), contrast, saturation, vignette. haze tints the far ground toward the horizon. A low sun lights
 * level ground at a slant, so morning and golden hour carry a stronger sun and exposure than noon to keep
 * the field as bright; exposures are tuned for the renderer's neutral tone mapping.
 *
 * After dark the "sun" is whatever lights the field (the last glow in the west, the moon) and skySun is
 * where the real one has got to, below the horizon, for the sky's color. glow: how much brighter lit
 * windows are than by day; windows: the power of the light each building throws from its front (0: none);
 * stars: how bright; skyTint: a color over the sky; water: how much of the sky and sun the lake gives back (1 by day). Both are kept bright enough to play by: it is a moonlit night, not a dark one, and
 * team colors, rings and rim light don't depend on the light at all.
 */
export const MOODS = {
  morning: {
    sun: sunFrom(26, 125), sunColor: '#ffd9b0', sunI: 2.9, shadow: 0.9,
    sky: { turbidity: 4, rayleigh: 1.9, mieCoefficient: 0.004, mieDirectionalG: 0.8 },
    hemi: ['#bfd6ff', '#5d5442', 0.6], env: 0.6, exposure: 1.05, fog: '#c8d5e2', fogFar: 4.2,
    grade: { warm: [1.06, 1.0, 0.9], cool: [0.9, 0.97, 1.1], split: 0.55, contrast: 1.06, saturation: 1.0, vignette: 0.5 },
  },
  noon: {
    sun: sunFrom(52, 205), sunColor: '#fff0da', sunI: 2.9, shadow: 1,
    sky: { turbidity: 3.2, rayleigh: 1.1, mieCoefficient: 0.003, mieDirectionalG: 0.82 },
    hemi: ['#b9d3ff', '#6a5a40', 0.55], env: 0.55, exposure: 1.0, fog: '#bccbd8', fogFar: 4.6,
    grade: { warm: [1.04, 1.0, 0.94], cool: [0.95, 0.99, 1.05], split: 0.35, contrast: 1.06, saturation: 1.02, vignette: 0.45 },
  },
  golden: {
    sun: sunFrom(20, 250), sunColor: '#ffb27a', sunI: 3.4, shadow: 0.95,
    sky: { turbidity: 7.5, rayleigh: 2.6, mieCoefficient: 0.006, mieDirectionalG: 0.86 },
    hemi: ['#c4bdf0', '#6b4a30', 0.5], env: 0.5, exposure: 1.12, fog: '#e0c6a8', fogFar: 3.8,
    grade: { warm: [1.12, 1.0, 0.82], cool: [0.86, 0.96, 1.12], split: 0.8, contrast: 1.08, saturation: 1.04, vignette: 0.65 },
  },
  overcast: {
    sun: sunFrom(42, 190), sunColor: '#e9eef4', sunI: 1.25, shadow: 0.45,
    sky: { turbidity: 12, rayleigh: 0.5, mieCoefficient: 0.02, mieDirectionalG: 0.6 },
    hemi: ['#d2dbe4', '#5e5a50', 1.0], env: 0.95, exposure: 1.05, fog: '#b9c1c9', fogFar: 3.4,
    grade: { warm: [1.0, 1.0, 0.98], cool: [0.94, 0.98, 1.04], split: 0.3, contrast: 1.04, saturation: 0.9, vignette: 0.45 },
  },
  dusk: {
    sun: sunFrom(16, 262), skySun: sunFrom(1.5, 262), sunColor: '#ffa582', sunI: 2.4, shadow: 0.7,
    sky: { turbidity: 9, rayleigh: 3.2, mieCoefficient: 0.012, mieDirectionalG: 0.9 },
    hemi: ['#a79ae6', '#5a4650', 1.4], env: 0.8, exposure: 1.3, fog: '#b9a2b8', fogFar: 3.6,
    grade: { warm: [1.12, 0.98, 0.86], cool: [0.84, 0.9, 1.16], split: 0.85, contrast: 1.08, saturation: 1.02, vignette: 0.6 },
    glow: 2.2, windows: 2.2, stars: 0.35, water: 0.6,
  },
  night: {
    sun: sunFrom(50, 150), skySun: sunFrom(-9, 300), sunColor: '#8fb0ff', sunI: 2.6, shadow: 0.8,
    sky: { turbidity: 2, rayleigh: 0.6, mieCoefficient: 0.002, mieDirectionalG: 0.8 },
    hemi: ['#5a76c4', '#232c44', 1.5], env: 1.2, exposure: 1.15, fog: '#1c2a48', fogFar: 3.4,
    grade: { warm: [1.06, 1.0, 0.92], cool: [0.84, 0.94, 1.18], split: 0.7, contrast: 1.1, saturation: 0.94, vignette: 0.6 },
    glow: 3.2, windows: 3.4, stars: 1, skyTint: '#5f86ff', water: 0.28,
  },
};

/**
 * The sun's shadow-pass material for the land and what grows and stands on it: only the part on the
 * playing field (W by H tiles from the origin) casts. The wall around the field and the valley rim behind
 * it are tall enough that a morning or evening sun would lay their shadow across the players' bases, or
 * the whole field, flattening the very light those moods are for.
 */
export function fieldCasterDepth(W, H) {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uField = { value: new THREE.Vector2(W, H) };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vCastAt;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 castAt = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          castAt = instanceMatrix * castAt;
        #endif
        vCastAt = (modelMatrix * castAt).xz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vCastAt; uniform vec2 uField;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        // 0.3 in from the edge: the foot of the wall around the field stands on the outermost tiles.
        if (vCastAt.x < 0.3 || vCastAt.y < 0.3 || vCastAt.x > uField.x - 0.3 || vCastAt.y > uField.y - 0.3) discard;`);
  };
  return mat;
}

/** Which look a map gets: mostly fair weather by day, now and then a gray day, dusk or night. */
export function moodFor(seed) {
  const order = ['noon', 'morning', 'golden', 'dusk', 'noon', 'morning', 'golden', 'overcast', 'noon', 'night', 'morning'];
  return order[((seed % order.length) + order.length) % order.length];
}

/** The match day: not a look of its own but the others in turn, by how far through its ticks the match is. */
export const DAY = 'day';
/** What a viewer can pick, in the order the light button steps through. */
export const MOOD_CHOICES = [[DAY, 'Match day'], ['morning', 'Morning'], ['noon', 'Noon'], ['golden', 'Golden hour'], ['overcast', 'Overcast'], ['dusk', 'Dusk'], ['night', 'Night']];

// Dawn is dusk's light from the east. Then the day: [how far through the match, the look by then].
const DAWN = { ...MOODS.dusk, sun: sunFrom(14, 100), skySun: sunFrom(2, 100), glow: 1.8, windows: 1.4, stars: 0.2 };
const DAY_KEYS = [[0, DAWN], [0.1, MOODS.morning], [0.3, MOODS.noon], [0.5, MOODS.noon], [0.66, MOODS.golden], [0.78, MOODS.dusk], [0.9, MOODS.night], [1, MOODS.night]];
const SUN_STEP = THREE.MathUtils.degToRad(0.5);   // the sun (and the shadow map squared up to it) moves when it is this far behind
const LOOK_STEP = 0.0004;                         // of a match: the colors move this often (2500 steps, none of them seen)
const ENV_STEP = 0.02;                            // of a match: the light off the sky is taken again this often (it is a render of its own)
const SEEK = 0.05;                                // of a match: a jump this big is a seek, and the sky goes straight there

const num = (a, b, t, none) => THREE.MathUtils.lerp(a ?? none, b ?? none, t);
const hue = (a, b, t) => new THREE.Color(a).lerp(new THREE.Color(b), t);
const each = (a, b, t) => Object.fromEntries(Object.keys(a).map((k) => [k, Array.isArray(a[k]) ? a[k].map((v, i) => num(v, b[k][i], t)) : num(a[k], b[k], t)]));
function arc(a, b, t) {
  const angle = a.angleTo(b), s = Math.sin(angle);
  if (s < 1e-4) return a.clone();
  return a.clone().multiplyScalar(Math.sin((1 - t) * angle) / s).addScaledVector(b, Math.sin(t * angle) / s);
}

/**
 * The look `p` of the way through a match day (0 dawn, 1 the end, at night): the two looks either side,
 * mixed. Colors and numbers go straight across and the sun along an arc, except from dusk to night, where
 * the light changes hands (the glow in the west to the moon): the one fades out, then the other in.
 */
export function dayLook(p) {
  let i = 1;
  while (i < DAY_KEYS.length - 1 && p > DAY_KEYS[i][0]) i++;
  const [p0, a] = DAY_KEYS[i - 1], [p1, b] = DAY_KEYS[i];
  const t = clamp((p - p0) / (p1 - p0), 0, 1);
  const hands = a !== b && a.skySun && b.skySun ? 0.4 + 0.6 * Math.abs(1 - 2 * t) : 1;   // both after sunset: two lights, not one moving (dimmed between, never out: the field stays readable)
  return {
    sun: hands < 1 ? (t < 0.5 ? a.sun : b.sun) : arc(a.sun, b.sun, t),
    skySun: arc(a.skySun ?? a.sun, b.skySun ?? b.sun, t),
    sunColor: hue(a.sunColor, b.sunColor, t), sunI: num(a.sunI, b.sunI, t) * hands, shadow: num(a.shadow, b.shadow, t) * hands,
    sky: each(a.sky, b.sky, t), grade: each(a.grade, b.grade, t),
    hemi: [hue(a.hemi[0], b.hemi[0], t), hue(a.hemi[1], b.hemi[1], t), num(a.hemi[2], b.hemi[2], t) * (1.6 - 0.6 * hands)],
    env: num(a.env, b.env, t), exposure: num(a.exposure, b.exposure, t), fog: hue(a.fog, b.fog, t), fogFar: num(a.fogFar, b.fogFar, t),
    glow: num(a.glow, b.glow, t, 1), windows: num(a.windows, b.windows, t, 0), stars: num(a.stars, b.stars, t, 0),
    skyTint: hue(a.skyTint ?? '#ffffff', b.skyTint ?? '#ffffff', t), water: num(a.water, b.water, t, 1),
  };
}

/** How far through its day the match is: by its ticks, so a replay sought to a tick has that tick's sky. */
const dayAt = (view) => clamp((view.state?.tick ?? 0) / (view.state?.maxTicks || view.maxTicks || 1800), 0, 1);

/**
 * Light the view's scene for `name`: the sky dome and the image-based light taken from it, the sun and
 * its shadows, the fill light, the haze and the exposure. The grade pass picks the mood up from
 * view.mood (setGrade). DAY is the match day, which updateLight then keeps moving; any other holds still.
 */
export function applyMood(view, name) {
  view.moodName = name === DAY || MOODS[name] ? name : 'noon';
  view.dayP = view.moodName === DAY ? dayAt(view) : null;
  view.sunDir = null;
  view.envP = null;
  light(view, view.dayP == null ? MOODS[view.moodName] : dayLook(view.dayP));
}

/** The next of MOOD_CHOICES after the view's; its name for a button is moodLabel. */
export const nextMood = (view) => MOOD_CHOICES[(MOOD_CHOICES.findIndex(([k]) => k === view.moodName) + 1) % MOOD_CHOICES.length][0];
export const moodLabel = (view) => MOOD_CHOICES.find(([k]) => k === view.moodName)?.[1] ?? '';

/** Once a frame on a match day: ease toward the tick's time of day (never a step), and relight when it has moved enough to see. */
function dayStep(view, dt) {
  const to = dayAt(view), gap = to - view.dayP;
  view.dayP = Math.abs(gap) > SEEK ? to : view.dayP + gap * (1 - Math.exp(-dt * 1.5));
  if (Math.abs(view.dayP - view.dayLit) >= LOOK_STEP) light(view, dayLook(view.dayP));
}

/**
 * Put a look on the scene. The cheap parts (colors, strengths, the sky's own shader) every time; the sun's
 * direction, which the shadow map is squared up to, only when it has moved SUN_STEP; the light off the sky
 * only every ENV_STEP of a day.
 */
function light(view, mood) {
  view.mood = mood;
  view.dayLit = view.dayP;
  const u = view.sky.material.uniforms;
  for (const [k, v] of Object.entries(mood.sky)) u[k].value = v;
  u.sunPosition.value.copy(mood.skySun ?? mood.sun);
  u.uTint.value.set(mood.skyTint ?? '#ffffff');
  if (!view.sunDir || view.sunDir.angleTo(mood.sun) > SUN_STEP) {
    view.sunDir = mood.sun.clone();
    view.shadowAxes = null;   // the shadow map is squared up to the field again for this sun (updateSun)
  }
  if (view.envP == null || Math.abs(view.dayP - view.envP) > ENV_STEP) {
    view.envP = view.dayP ?? 0;
    skyLight(view);
  }
  view.scene.environmentIntensity = mood.env;
  view.sun.color.set(mood.sunColor);
  view.sun.intensity = mood.sunI;
  view.sun.shadow.intensity = mood.shadow;
  view.hemi.color.set(mood.hemi[0]);
  view.hemi.groundColor.set(mood.hemi[1]);
  view.hemi.intensity = mood.hemi[2];
  view.scene.fog.color.set(mood.fog);
  if (view.map) view.scene.fog.far = Math.max(view.map.width, view.map.height) * mood.fogFar;
  view.renderer.toneMappingExposure = mood.exposure;
  if (view.terrain) view.terrain.uniforms.uWater.value = mood.water ?? 1;
  view.effects?.setLight(mood);
  if (view.gradePass) setGrade(view.gradePass, mood);
  GLOW.value = GLOW.day * (mood.glow ?? 1);
  view.stars.visible = (mood.stars ?? 0) > 0.01;
  view.stars.material.uniforms.uBright.value = mood.stars ?? 0;
}

/** Image-based lighting from the sky as it is now, so every surface picks up its color. */
function skyLight(view) {
  const u = view.sky.material.uniforms;
  const pmrem = new THREE.PMREMGenerator(view.renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(100);
  for (const [k, v] of Object.entries(u)) if (envSky.material.uniforms[k]) envSky.material.uniforms[k].value = v.value?.clone ? v.value.clone() : v.value;   // not the night's tint: the light off the sky stays as it was
  envScene.add(envSky);
  view.envRT?.dispose();
  view.envRT = pmrem.fromScene(envScene, 0, 0.1, 200);
  view.scene.environment = view.envRT.texture;
  pmrem.dispose();
  envSky.material.dispose();
}

/** Copy a mood's grade into the grade pass's uniforms. */
export function setGrade(pass, mood) {
  const g = mood.grade, u = pass.uniforms;
  u.uWarm.value.set(...g.warm);
  u.uCool.value.set(...g.cool);
  u.uSplit.value = g.split;
  u.uContrast.value = g.contrast;
  u.uSaturation.value = g.saturation;
  u.uVignette.value = g.vignette;
}

/**
 * The finish, after bloom: the color grade (split toning with cool shadows and warm highlights, a gentle
 * S-curve for contrast, saturation, a soft vignette), then the renderer's tone mapping and the screen's
 * color space. One pass does all three: each used to be a screen-sized pass of its own.
 */
export function gradeShader() {
  return {
    uniforms: {
      tDiffuse: { value: null },
      uWarm: { value: new THREE.Vector3(1.04, 1, 0.94) }, uCool: { value: new THREE.Vector3(0.95, 0.99, 1.05) },
      uSplit: { value: 0.35 }, uContrast: { value: 1.08 }, uSaturation: { value: 1.08 }, uVignette: { value: 0.55 },
      toneMappingExposure: { value: 1 },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform vec3 uWarm; uniform vec3 uCool;
      uniform float uSplit; uniform float uContrast; uniform float uSaturation; uniform float uVignette;
      varying vec2 vUv;
      #include <tonemapping_pars_fragment>
      void main() {
        vec4 c = texture2D(tDiffuse, vUv);
        float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
        // Split toning: shadows lean cool, highlights warm.
        vec3 tint = mix(uCool, uWarm, smoothstep(0.05, 0.9, l));
        c.rgb = mix(c.rgb, c.rgb * tint, uSplit);
        // Contrast about mid-gray in a log-ish space, so HDR highlights aren't crushed.
        vec3 lc = log2(max(c.rgb, vec3(1e-4)) / 0.18);
        c.rgb = 0.18 * exp2(lc * uContrast);
        l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
        c.rgb = max(mix(vec3(l), c.rgb, uSaturation), 0.0);
        vec2 d = vUv - 0.5;
        c.rgb *= 1.0 - dot(d, d) * uVignette;
        c.rgb = NeutralToneMapping(c.rgb);
        gl_FragColor = sRGBTransferOETF(c);
      }`,
  };
}

/** The stars: points on the sky, behind everything, dimmer toward the horizon where the haze is. One draw; hidden by day. */
function buildStars() {
  const N = 1400, at = new Float32Array(N * 3), size = new Float32Array(N);
  let r = 12345;
  const rand = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < N; i++) {
    const y = rand(), a = rand() * Math.PI * 2, w = Math.sqrt(1 - y * y);
    at.set([Math.cos(a) * w, y, Math.sin(a) * w], i * 3);
    size[i] = 1.4 + rand() ** 5 * 3;   // most are faint, a few are bright
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(at, 3));
  geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
  const stars = new THREE.Points(geo, new THREE.ShaderMaterial({
    uniforms: { uBright: { value: 0 }, uPixel: { value: 1 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    vertexShader: `
      attribute float size; uniform float uPixel; varying float vBright;
      void main() {
        // A direction, not a place: the stars turn with the camera and never come nearer.
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position.z = gl_Position.w;
        gl_PointSize = size * uPixel;
        vBright = (0.5 + 0.6 * size) * smoothstep(0.03, 0.4, position.y);
      }`,
    fragmentShader: `
      uniform float uBright; varying float vBright;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        gl_FragColor = vec4(vec3(0.85, 0.9, 1.0) * uBright * vBright * smoothstep(0.5, 0.1, d), 1.0);
      }`,
  }));
  stars.frustumCulled = false;
  stars.renderOrder = -1;
  stars.visible = false;
  return stars;
}

export function setupSky(view) {
  const scene = view.scene;
  // The sky, sun and fill light; their colors and the time of day come from the map (atmosphere.js).
  view.sky = new Sky();
  view.sky.scale.setScalar(4000);
  // A tint, for the night: with the sun down three.js's sky goes gray, where a moonlit one is deep blue.
  view.sky.material.uniforms.uTint = { value: new THREE.Color(1, 1, 1) };
  view.sky.material.fragmentShader = view.sky.material.fragmentShader
    .replace('gl_FragColor = vec4( retColor, 1.0 );', 'gl_FragColor = vec4( retColor * uTint, 1.0 );')
    .replace('varying vec3 vSunDirection;', 'varying vec3 vSunDirection; uniform vec3 uTint;');
  scene.add(view.sky);
  view.stars = buildStars();
  scene.add(view.stars);
  scene.fog = new THREE.Fog('#bccbd8', 60, 240);
  const sun = new THREE.DirectionalLight('#ffe0b5', 2.7);
  sun.castShadow = true;
  sun.shadow.normalBias = 0.025;
  scene.add(sun, sun.target);
  view.sun = sun;
  view.hemi = new THREE.HemisphereLight('#b9d3ff', '#6a5a40', 0.55);
  scene.add(view.hemi);
  view.lights = new Lights(scene);
  applyMood(view, 'noon');
}

const SHADOW_STEP = 1.1;       // the shadow box grows and shrinks by this much at a time, so its texels hold still between steps
const CAST_HEIGHT = 5;         // tiles: nothing on the field that casts or takes a shadow stands taller
const FIELD_MARGIN = 3;        // tiles past the field's edge that still take the shadows of what stands on it
const corner = new THREE.Vector3(), spot = new THREE.Vector3();
const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

/**
 * The shadow map's own left-right and up-down (across the sun's direction), turned so the field lies as
 * square in the map as it can: fewer texels fall outside it. Fixed for a map and mood, and with them the
 * part of the map the whole field takes up (box: [minX, maxX, minY, maxY] along those axes) and how far
 * back the sun stands (back: far enough that the whole field is in front of it, whatever the map's size).
 */
function shadowAxes(view) {
  const d = view.sunDir, W = view.map?.width ?? 64, H = view.map?.height ?? 64;
  const right = new THREE.Vector3(0, 1, 0).cross(d).normalize(), up = new THREE.Vector3().crossVectors(d, right);
  const x = new THREE.Vector3(), y = new THREE.Vector3();
  let best = null;
  for (let deg = -45; deg < 45; deg++) {
    const a = THREE.MathUtils.degToRad(deg);
    x.copy(right).multiplyScalar(Math.cos(a)).addScaledVector(up, Math.sin(a));
    y.crossVectors(d, x);
    const box = [Infinity, -Infinity, Infinity, -Infinity];
    for (const px of [-FIELD_MARGIN, W + FIELD_MARGIN]) for (const pz of [-FIELD_MARGIN, H + FIELD_MARGIN]) for (const py of [-1, CAST_HEIGHT]) grow(box, spot.set(px, py, pz), x, y);
    const area = (box[1] - box[0]) * (box[3] - box[2]);
    if (!best || area < best.area) best = { area, box, x: x.clone(), y: y.clone() };
  }
  best.back = 60 + 0.75 * Math.max(W, H);
  return best;
}

function grow(box, p, x, y) {
  const px = p.dot(x), py = p.dot(y);
  box[0] = Math.min(box[0], px); box[1] = Math.max(box[1], px);
  box[2] = Math.min(box[2], py); box[3] = Math.max(box[3], py);
}

/** A half-width for the shadow box: `half` or a little more, on the ladder of sizes it steps through. */
const stepped = (half) => SHADOW_STEP ** Math.ceil(Math.log(Math.max(half, 3)) / Math.log(SHADOW_STEP));

/**
 * Shadows follow the camera: the shadow map covers the ground in shot and no more. The box is the ground
 * the picture's four corners reach (no farther out than a couple of times the camera's distance: beyond
 * that a shadow is a few pixels), cut down to the field, measured along the sun's direction, so a low sun
 * doesn't spend most of the map on ground lying edge-on to it. Texels per tile across and along the
 * light at the overview of a 120-tile map (4096 map): at golden hour 26 and 25, at noon 28 and 30. (A box
 * 0.9 camera distances each way, square to the sun, gave 29 across both times but 10 and 23 along, and
 * left the field's corners out.) Returns the camera's distance from what it looks at.
 */
export function updateSun(view) {
  let dist;
  if (view.manual && view.lookAt) dist = view.camera.position.distanceTo(view.lookAt);
  else dist = view.rig.mode === 'fly' ? 18 : view.rig.cur.dist;
  fitShadows(view, dist);
  return dist;
}

function fitShadows(view, dist) {
  const far = clamp(dist * 2.4, 16, 170), cam = view.camera, sun = view.sun, d = view.sunDir;
  const axes = view.shadowAxes ??= shadowAxes(view);
  const box = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [cx, cy] of CORNERS) {
    corner.set(cx, cy, 0.5).unproject(cam).sub(cam.position).normalize();
    // Where this corner's line of sight meets the ground, or `far` along it when that is nearer (or it
    // never does); the same for the tops of the tallest things, which it meets sooner; and what stands
    // on the ground at the first.
    for (const h of [0, CAST_HEIGHT]) {
      const reach = corner.y < -1e-4 ? clamp((h - cam.position.y) / corner.y, 0, far) : far;
      grow(box, spot.copy(cam.position).addScaledVector(corner, reach).setY(h), axes.x, axes.y);
      if (!h) grow(box, spot.setY(CAST_HEIGHT), axes.x, axes.y);
    }
  }
  const f = axes.box;
  const x0 = Math.max(box[0], f[0]), x1 = Math.min(box[1], f[1]), y0 = Math.max(box[2], f[2]), y1 = Math.min(box[3], f[3]);
  if (x1 <= x0 || y1 <= y0) return;   // looking away from the field: the shadows stay where they were
  const c = sun.shadow.camera, n = sun.shadow.mapSize.x;
  const hx = stepped((x1 - x0) / 2), hy = stepped((y1 - y0) / 2);
  if (c.right !== hx || c.top !== hy || c.far !== axes.back * 2) {
    c.left = -hx; c.right = hx; c.top = hy; c.bottom = -hy;
    c.near = 1; c.far = axes.back * 2;
    c.updateProjectionMatrix();
    sun.shadow.bias = -0.09 / c.far;   // the same slack in tiles whatever the depth range
  }
  // Snap to shadow texels so edges don't crawl as the camera moves.
  const tx = (2 * hx) / n, ty = (2 * hy) / n;
  const mx = Math.round((x0 + x1) / 2 / tx) * tx, my = Math.round((y0 + y1) / 2 / ty) * ty;
  spot.copy(axes.x).multiplyScalar(mx).addScaledVector(axes.y, my);
  spot.addScaledVector(d, -spot.y / d.y);   // the same spot in the map, down on the ground
  c.up.copy(axes.y);
  sun.target.position.copy(spot);
  sun.position.copy(spot).addScaledVector(d, axes.back);
}

const WINDOW = '#ffb469';

/** After dark every finished building throws a little light from its front (the pool lights the nearest, the rest spill on the ground: lights.js). */
function windowLights(view) {
  const s = view.buildingScale, power = view.mood.windows;
  for (const [id, rec] of view.buildings) {
    if (!rec.b.completed || rec.yaw == null) continue;
    const x = rec.b.x + 0.5 + Math.sin(rec.yaw) * 0.5 * s, z = rec.b.y + 0.5 + Math.cos(rec.yaw) * 0.5 * s;
    const ground = view.terrain.heightAt(x, z);
    view.lights.hold(`window${id}`, spot.set(x, ground + 0.35 * s, z), WINDOW, power, 3.4 * s, 0.06, ground);
  }
}

const FAR_SHADOWS = 50;        // tiles from the camera: past this, shadows are redrawn every other frame at most

/**
 * Once a frame: the shadows fitted to the shot and redrawn, and the small lights handed out. dt: seconds;
 * gameDt: seconds of the match (0 while paused). The shadow map is the scene drawn once more from the
 * sun, so it is redrawn only when this says (every shadowEvery frames on the low rungs: on a weak GPU,
 * shadows a frame or two behind are worth it), and from far off, where a unit moves a pixel or two a
 * frame, every other frame is as good.
 */
export function updateLight(view, dt, gameDt) {
  if (view.dayP != null) dayStep(view, dt);
  const dist = updateSun(view);
  view.shadowAt = (view.shadowAt ?? 0) + 1;
  const every = view.manual ? 1 : Math.max(view.pace.settings.shadowEvery, dist > FAR_SHADOWS ? 2 : 1);   // a caller drawing its own frames gets fresh shadows in each
  if (view.shadowAt % every === 0) view.renderer.shadowMap.needsUpdate = true;
  view.stars.material.uniforms.uPixel.value = view.renderer.getPixelRatio();
  if (view.mood.windows > 0.05 && view.terrain) windowLights(view);
  view.lights.update(dt, gameDt, view.camera);
}
