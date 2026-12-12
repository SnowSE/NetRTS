// 3D match view: the light a match is played in. Each map gets a time of day from its seed (a clear
// morning, high noon, golden hour, or a gray day), which sets the sun, the sky, the haze and the color
// grade together, so the four looks are each consistent and the same map always looks the same.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

const sunFrom = (elevation, azimuth) => new THREE.Vector3().setFromSphericalCoords(1,
  THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth));

/**
 * The looks. sky: three.js Sky settings; grade: warm (highlight tint), cool (shadow tint), split (how much
 * of each), contrast, saturation, vignette. haze tints the far ground toward the horizon. A low sun lights
 * level ground at a slant, so morning and golden hour carry a stronger sun and exposure than noon to keep
 * the field as bright; exposures are tuned for the renderer's neutral tone mapping.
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

/** Which look a map gets: mostly fair weather, now and then a gray day. */
export function moodFor(seed) {
  const order = ['noon', 'morning', 'golden', 'noon', 'morning', 'golden', 'overcast'];
  return order[((seed % order.length) + order.length) % order.length];
}

/**
 * Light the view's scene for `name`: the sky dome and the image-based light taken from it, the sun and
 * its shadows, the fill light, the haze and the exposure. The grade pass picks the mood up from
 * view.mood (setGrade).
 */
export function applyMood(view, name) {
  const mood = MOODS[name] ?? MOODS.noon;
  view.mood = mood;
  view.moodName = MOODS[name] ? name : 'noon';
  view.sunDir = mood.sun.clone();
  const u = view.sky.material.uniforms;
  for (const [k, v] of Object.entries(mood.sky)) u[k].value = v;
  u.sunPosition.value.copy(mood.sun);

  // Image-based lighting from the same sky, so every surface picks up its color.
  const pmrem = new THREE.PMREMGenerator(view.renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(100);
  Object.entries(u).forEach(([k, v]) => { envSky.material.uniforms[k].value = v.value?.clone ? v.value.clone() : v.value; });
  envScene.add(envSky);
  view.envRT?.dispose();
  view.envRT = pmrem.fromScene(envScene, 0, 0.1, 200);
  view.scene.environment = view.envRT.texture;
  view.scene.environmentIntensity = mood.env;
  pmrem.dispose();
  envSky.material.dispose();

  view.sun.color.set(mood.sunColor);
  view.sun.intensity = mood.sunI;
  view.sun.shadow.intensity = mood.shadow;
  view.hemi.color.set(mood.hemi[0]);
  view.hemi.groundColor.set(mood.hemi[1]);
  view.hemi.intensity = mood.hemi[2];
  view.scene.fog.color.set(mood.fog);
  view.renderer.toneMappingExposure = mood.exposure;
  view.effects?.setLight(mood);
  if (view.gradePass) setGrade(view.gradePass, mood);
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
 * The color grade, after bloom and before tone mapping's output pass: split toning (cool shadows, warm
 * highlights), a gentle S-curve for contrast, saturation, and a soft vignette.
 */
export function gradeShader() {
  return {
    uniforms: {
      tDiffuse: { value: null },
      uWarm: { value: new THREE.Vector3(1.04, 1, 0.94) }, uCool: { value: new THREE.Vector3(0.95, 0.99, 1.05) },
      uSplit: { value: 0.35 }, uContrast: { value: 1.08 }, uSaturation: { value: 1.08 }, uVignette: { value: 0.55 },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D tDiffuse; uniform vec3 uWarm; uniform vec3 uCool;
      uniform float uSplit; uniform float uContrast; uniform float uSaturation; uniform float uVignette;
      varying vec2 vUv;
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
        gl_FragColor = c;
      }`,
  };
}
