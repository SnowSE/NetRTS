// 3D match view: the materials units and buildings are drawn with (models.js builds the shapes).
import * as THREE from 'three';

/**
 * The material for units and buildings: vertex colors, with the player's color where `team` is set,
 * self-lit where `glow` is set, a red-white flash when hit, and (for buildings under construction)
 * everything above the build height cut away with a glowing seam. With rim set (units), edges catch a
 * light in the player's color, as strong as mat.userData.rim.value (the view raises it as the camera
 * pulls back), so armies read by color from far off.
 */
/** iCut for an instance that is whole: the height (in its model's own units) above which it isn't drawn, as a building going up. */
export const NO_CUT = 99;

/**
 * The vertex shader's posing, shared with the shadow pass so a unit's shadow walks, chops and draws a bow
 * as the unit does.
 */
const POSE = `
        // Swing limbs about the hip or shoulder: iWalk = (phase, leg swing, arm swing). A negative arm
        // swing raises both arms together, up to that many radians (a pickaxe, hammer or sword chop).
        float kind = abs(limb.x);
        if (kind > 6.5) {
          // Siege engines. The trebuchet's arm (7) and the stone in its sling (9) turn about the axle,
          // whose height is limb.y, by iDraw.x radians; iDraw.y = 1 while the stone is away. The Snow
          // Mobile's cannon (8) slides back along its barrel by iDraw.x when it fires.
          if (kind > 7.5 && kind < 8.5) {
            transformed += vec3(0.0, -0.025, -0.075) * iDraw.x;
          } else {
            float c = cos(iDraw.x), s = sin(iDraw.x);
            vec3 p = transformed - vec3(0.0, limb.y, 0.0);
            transformed = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c) + vec3(0.0, limb.y, 0.0);
            if (kind > 8.5 && iDraw.y > 0.5) transformed = vec3(0.0, limb.y, 0.0);
          }
        } else if (kind > 3.5) {
          // An archer's bow (4), string (5) and nocked arrow (6). iDraw = (raise, pull): the bow comes up
          // from the hip to aim out front, the string bends back toward the archer, and the arrow on it
          // slides back with the string and only shows while there's an arrow to loose.
          transformed += vec3(0.03, 0.07, 0.17) * iDraw.x;
          if (kind > 4.5 && kind < 5.5) transformed.z -= iDraw.y * 0.1 * max(0.0, 1.0 - abs(position.y - 0.22) / 0.145);
          if (kind > 5.5) {
            transformed.z -= iDraw.y * 0.1;
            if (iDraw.x < 0.5 || iDraw.y < 0.04) transformed = vec3(-0.13, 0.22, -0.06);
          }
        } else if (limb.x != 0.0) {
          float pivot = kind < 1.5 ? 0.13 : (kind < 2.5 ? 0.28 : 0.19);
          bool isArm = kind > 1.5 && kind < 2.5;
          float ang = isArm && iWalk.z < 0.0
            ? (sin(iWalk.x) * 0.5 + 0.5) * iWalk.z
            : sin(iWalk.x) * (isArm ? -iWalk.z : iWalk.y) * sign(limb.x);
          float c = cos(ang), s = sin(ang);
          vec3 hinge = vec3(0.0, pivot, limb.y);
          vec3 p = transformed - hinge;
          transformed = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c) + hinge;
        }`;

export function entityMaterial({ rim = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.72, metalness: 0.04 });
  mat.userData.rim = { value: 0.3 };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uRim = mat.userData.rim;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float team; attribute float glow; attribute vec2 limb;
        attribute vec3 iTeam; attribute float iFlash; attribute float iCut; attribute vec3 iWalk; attribute vec2 iDraw;
        varying float vTeam; varying float vGlow; varying vec3 vTeamCol; varying float vFlash; varying float vCut; varying float vLocalY;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vTeam = team; vGlow = glow; vTeamCol = iTeam; vFlash = iFlash; vCut = iCut; vLocalY = position.y;
${POSE}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vTeam; varying float vGlow; varying vec3 vTeamCol; varying float vFlash; varying float vCut; varying float vLocalY;`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        if (vLocalY > vCut) discard;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vTeamCol, vTeam);
        // Contact shading: models darken toward the ground, so they sit in the land rather than on it.
        diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(-0.02, 0.16, vLocalY));`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vGlow * 2.6;
        totalEmissiveRadiance += vec3(1.0, 0.45, 0.3) * vFlash * 1.8;
        float seam = 1.0 - smoothstep(0.0, 0.035, vCut - vLocalY);
        totalEmissiveRadiance += mix(vec3(1.0, 0.8, 0.4), vTeamCol, 0.4) * seam * step(vCut, 50.0) * 3.0;${rim ? `
        float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        totalEmissiveRadiance += vTeamCol * pow(1.0 - facing, 2.2) * uRim;` : ''}`);
    if (rim) sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRim;');
  };
  mat.customProgramCacheKey = () => (rim ? 'netrts-entity-rim' : 'netrts-entity');
  return mat;
}

/** Shadow pass companion to entityMaterial: construction sites cast only the part already built, and units cast the pose they're in. */
export function entityDepthMaterial() {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 limb; attribute float iCut; attribute vec3 iWalk; attribute vec2 iDraw; varying float vCut; varying float vLocalY;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvCut = iCut; vLocalY = position.y;\n${POSE}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vCut; varying float vLocalY;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vLocalY > vCut) discard;');
  };
  m.customProgramCacheKey = () => 'netrts-entity-depth';
  return m;
}
