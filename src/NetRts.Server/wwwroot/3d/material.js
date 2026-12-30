// 3D match view: the materials units and buildings are drawn with (models.js builds the shapes).
import * as THREE from 'three';

/**
 * The material for units and buildings: vertex colors, with the player's color where `team` is set,
 * self-lit where `glow` is set, a red-white flash when hit, and (for buildings under construction)
 * everything above the build height cut away with a glowing seam. With rim set (units), edges catch a
 * light in the player's color, as strong as mat.userData.rim.value (the view raises it as the camera
 * pulls back), so armies read by color from far off.
 */
/** iCut.x for an instance that is whole: the height (in its model's own units) above which it isn't drawn, as a building going up. */
export const NO_CUT = 99;
/** How bright the lit parts of a model glow (windows, lamps): day's measure, and the one in use, which a mood raises after dark (atmosphere.js). */
export const GLOW = { value: 2.6, day: 2.6 };

/**
 * The vertex shader's posing, shared with the shadow pass so a unit's shadow walks, chops and draws a bow
 * as the unit does.
 */
const POSE = `
        // Swing limbs about the hip or shoulder: iWalk = (phase, leg swing, arm swing). A negative arm
        // swing raises both arms together, up to that many radians (a pickaxe, hammer or sword chop).
        float kind = abs(limb.x);
        // Standing still (no stride, arms down), a unit breathes and now and then shifts its weight from
        // one foot to the other. iWalk.x keeps running at rest and starts at the unit's id, so no two
        // keep time; a building's is 0, and every term here is a sine of it, so buildings stay put.
        float poseStill = (1.0 - smoothstep(0.0, 0.2, abs(iWalk.y))) * (1.0 - smoothstep(0.1, 0.3, abs(iWalk.z)));
        float poseBreath = sin(iWalk.x * 0.4) * poseStill;
        float poseShift = clamp(sin(iWalk.x * 0.13 + sin(iWalk.x * 0.05) * 2.0) * 2.5, -1.0, 1.0) * poseStill;
        // Chopping or hacking (both arms overhead): how far the blow is wound up, 0 to 1.
        float poseWind = iWalk.z < -1.8 ? sin(iWalk.x) * 0.5 + 0.5 : 0.0;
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
          // Legs (1, a mount's 3) and arms (2) swing about the hip or shoulder. A kind with a fraction is
          // jointed: a leg (1.25, 3.25) folds at the knee as it swings forward, so the foot lifts and
          // plants instead of sweeping like a pendulum; an arm (2.2) bends at the elbow, more as it comes
          // forward or winds up overhead, and what its hand holds (2.4) turns with the forearm.
          float pivot = kind < 1.5 ? 0.13 : (kind < 2.5 ? 0.28 : 0.19);
          bool isArm = kind > 1.5 && kind < 2.5;
          float part = fract(kind), side = sign(limb.x);
          float swing = sin(iWalk.x) * side;
          float ang, bend;
          if (isArm && iWalk.z < 0.0) {
            float up = sin(iWalk.x) * 0.5 + 0.5;
            ang = up * iWalk.z;
            bend = -0.55 * up * smoothstep(1.5, 2.1, -iWalk.z);   // overhead, not an archer's level aim
            // An archer's string arm folds at the elbow as the string comes back to the cheek.
            if (iWalk.z > -1.8 && side < 0.0) bend -= 1.7 * iDraw.y * up;
          } else if (isArm) {
            ang = -swing * iWalk.z + sin(iWalk.x * 0.4 + side) * 0.06 * poseStill;   // at rest the arms drift with the breath
            bend = -iWalk.z * (0.5 + 0.9 * max(0.0, swing)) - 0.12;
          } else {
            ang = swing * iWalk.y;
            bend = max(0.0, -cos(iWalk.x) * side) * iWalk.y * 1.7;
          }
          if (part > 0.1) {
            float jointY = isArm ? 0.212 : pivot * 0.5;
            if (part > 0.3 || position.y < jointY) {
              float cb = cos(bend), sb = sin(bend);
              vec3 fold = vec3(0.0, jointY, limb.y);
              vec3 f = transformed - fold;
              transformed = vec3(f.x, f.y * cb - f.z * sb, f.y * sb + f.z * cb) + fold;
            }
          }
          float c = cos(ang), s = sin(ang);
          vec3 hinge = vec3(0.0, pivot, limb.y);
          vec3 p = transformed - hinge;
          transformed = vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c) + hinge;
        }
        // The shoulders turn against the hips as a walker strides, and the arms go with them.
        // The hips turn a little the other way, the feet not at all. Winding up a blow turns the weapon
        // shoulder back and leans the body away; the blow brings both through.
        if (kind < 6.5 && (iWalk.y != 0.0 || poseWind > 0.0)) {
          float upper = smoothstep(0.13, 0.3, position.y);
          float hips = smoothstep(0.03, 0.12, position.y) * (1.0 - smoothstep(0.12, 0.2, position.y));
          float twist = sin(iWalk.x) * iWalk.y * 0.32 * (upper - 0.3 * hips) + poseWind * 0.3 * upper;
          transformed.z -= (poseWind - 0.35) * 0.22 * max(0.0, transformed.y - 0.14) * step(0.001, poseWind);
          float ct = cos(twist), st = sin(twist);
          transformed.xz = vec2(transformed.x * ct + transformed.z * st, transformed.z * ct - transformed.x * st);
        }
        if (kind < 6.5) {
          // Weight onto one foot (the feet stay planted), and the chest filling as it breathes.
          transformed.x += poseShift * 0.014 * smoothstep(0.0, 0.3, position.y);
          transformed.y -= abs(poseShift) * 0.004 * smoothstep(0.1, 0.3, position.y);
          float chest = smoothstep(0.16, 0.26, position.y) * (1.0 - smoothstep(0.3, 0.36, position.y));
          transformed.z *= 1.0 + poseBreath * 0.05 * chest;
          transformed.y += poseBreath * 0.004 * smoothstep(0.2, 0.3, position.y);
        }`;

/**
 * A damaged building sags (iHurt = how hurt, 0 to 1, and the model's height; more than 1 is a ruin): its
 * upper parts slump and lean, each corner its own way, the same way every frame. Shared with the shadow
 * pass. hurtAt is the place in the model the damage is laid out from, different for every building.
 * (A vertex shader gets sixteen attributes and these models use most of them, so values share: the hit
 * flash rides in iTeam.a, and the damage beside the cut height in iCut.yz.)
 */
const SAG = `
        vec2 iHurt = iCut.yz;
        vec3 hurtAt = position;
        #ifdef USE_INSTANCING
          hurtAt += floor(instanceMatrix[3].xyz) * 0.371;
        #endif
        if (iHurt.x > 0.0) {
          float sagUp = smoothstep(0.3, 1.0, position.y / max(0.01, iHurt.y));
          float sagK = min(1.0, iHurt.x) * min(1.0, iHurt.x) * sagUp;
          vec3 sagH = fract(sin(vec3(dot(hurtAt, vec3(12.9898, 78.233, 37.719)), dot(hurtAt, vec3(93.989, 67.345, 24.123)), dot(hurtAt, vec3(39.346, 11.135, 83.155)))) * 43758.5453);
          transformed.y -= sagK * sagH.y * 0.17 * iHurt.y;
          transformed.xz += sagK * (sagH.xz - 0.5) * 0.1;
        }`;

/**
 * Where a building going up stops, at a place around it: walls are laid a course at a time, each course
 * around the building from the same corner, so the top is a step that travels and not a level slice.
 * courseLap is how far around the course in hand has got (0 to 1), courseAround this fragment's place.
 * Shared with the shadow pass.
 */
export const COURSE = 0.05;
const COURSES = `
        varying vec2 vLocalXZ;
        float courseAround() { return atan(vLocalXZ.y, vLocalXZ.x) / 6.2832 + 0.5; }
        float courseCut(float cut) {
          float lap = fract(cut / ${COURSE.toFixed(3)});
          return floor(cut / ${COURSE.toFixed(3)}) * ${COURSE.toFixed(3)} + (courseAround() < lap ? ${COURSE.toFixed(3)} : 0.0);
        }`;

/** Soot, char and embers on a damaged building, and the broken edge of a ruin (the fragment side of iHurt). */
const HURT_NOISE = `
        float hurtHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float hurtNoise(vec3 p) {
          vec3 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(hurtHash(i), hurtHash(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hurtHash(i + vec3(0.0, 1.0, 0.0)), hurtHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
            mix(mix(hurtHash(i + vec3(0.0, 0.0, 1.0)), hurtHash(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hurtHash(i + vec3(0.0, 1.0, 1.0)), hurtHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
        }`;

/** How many of a unit's recent places the crowd keeps on the graphics card (crowd.js). */
export const CROWD_POINTS = 6;

/**
 * The crowd: units far from the camera, placed by the vertex shader instead of an instance matrix
 * (crowd.js). Each carries its last six places (cPathA-C, oldest first; the ticks they belong to are
 * uCrowdT, in milliseconds before the newest), its color and the way it faces at rest (cTeam), its
 * odometer, size and the times it is born and falls (cMisc), and what it is doing (cAct: 1 fighting,
 * 2 carrying, 3 an archer fighting).
 */
export const CROWD_DECL = `
        attribute vec4 cPathA; attribute vec4 cPathB; attribute vec4 cPathC; attribute vec4 cTeam; attribute vec4 cMisc; attribute float cAct;
        uniform float uCrowdT[${CROWD_POINTS}]; uniform float uCrowdNow; uniform float uCrowdClock; uniform float uCrowdFar;
        uniform sampler2D uCrowdGround; uniform vec4 uCrowdGrid;
        vec2 crowdPt(int i) { return i < 2 ? (i == 0 ? cPathA.xy : cPathA.zw) : i < 4 ? (i == 2 ? cPathB.xy : cPathB.zw) : (i == 4 ? cPathC.xy : cPathC.zw); }`;

/**
 * Where the unit is now and how fast: the curve unitframe.js draws (unitPos), and the tiles walked along it.
 * The unit's ring and icon (unitmarks.js, icons.js) walk the same path with this.
 */
export const CROWD_PATH = `
        vec2 cAt = crowdPt(${CROWD_POINTS - 1}), cVel = vec2(0.0);
        float cOdo = 0.0;
        bool cFound = uCrowdNow <= uCrowdT[0];
        if (cFound) cAt = crowdPt(0);
        for (int i = 0; i < ${CROWD_POINTS - 1}; i++) {
          if (cFound) break;
          vec2 p1 = crowdPt(i), p2 = crowdPt(i + 1);
          if (uCrowdNow < uCrowdT[i + 1]) {
            vec2 p0 = crowdPt(max(i - 1, 0)), p3 = crowdPt(min(i + 2, ${CROWD_POINTS - 1}));
            float span = max(1.0, uCrowdT[i + 1] - uCrowdT[i]), u = (uCrowdNow - uCrowdT[i]) / span;
            float d01 = p0 == p1 ? span : max(1.0, uCrowdT[i] - uCrowdT[max(i - 1, 0)]);
            float d23 = p3 == p2 ? span : max(1.0, uCrowdT[min(i + 2, ${CROWD_POINTS - 1})] - uCrowdT[i + 1]);
            vec2 m1 = (p2 - p0) * (span / (span + d01)), m2 = (p3 - p1) * (span / (span + d23));
            float u2 = u * u, u3 = u2 * u;
            cAt = (2.0 * u3 - 3.0 * u2 + 1.0) * p1 + (u3 - 2.0 * u2 + u) * m1 + (3.0 * u2 - 2.0 * u3) * p2 + (u3 - u2) * m2;
            cVel = ((6.0 * u2 - 6.0 * u) * p1 + (3.0 * u2 - 4.0 * u + 1.0) * m1 + (6.0 * u - 6.0 * u2) * p2 + (3.0 * u2 - 2.0 * u) * m2) / span;
            cOdo += distance(p1, p2) * u;
            cFound = true;
          } else {
            cOdo += distance(p1, p2);
          }
        }
        // Striding when it moves (shorter under a load), blows or a drawn bow when it fights; the limbs
        // themselves are posed below like any unit's.
        float cSpeed = length(cVel), cGo = smoothstep(0.00015, 0.0006, cSpeed);
        // The ground under it, and its size: nothing before it is trained or after it has fallen.
        float cGround = texture2D(uCrowdGround, cAt * uCrowdGrid.xy + uCrowdGrid.zw).r;
        float cSize = cMisc.y * uCrowdFar * step(cMisc.z, uCrowdNow) * step(uCrowdNow, cMisc.w);
        float cFight = (1.0 - cGo) * step(0.5, cAct) * (1.0 - step(1.5, cAct) + step(2.5, cAct));
        vec4 iTeam = vec4(cTeam.rgb, 0.0);
        vec3 iCut = vec3(99.0, 0.0, 0.0);
        vec3 iWalk = vec3(cMisc.x + cOdo * 7.0, cGo * (cAct == 2.0 ? 0.7 : 0.95), cGo * (cAct == 2.0 ? 0.2 : 0.75));
        vec2 iDraw = vec2(0.0);
        if (cFight > 0.5) {
          iWalk = cAct > 2.5 ? vec3(1.5708, 0.0, -1.45) : vec3(uCrowdClock * 7.0 + cMisc.x, 0.0, -2.1);
          if (cAct > 2.5) iDraw = vec2(1.0, fract(uCrowdClock * 0.8 + cMisc.x) < 0.6 ? fract(uCrowdClock * 0.8 + cMisc.x) / 0.6 : 0.0);
        }`;

/** Stand the posed model where the unit is: facing its way, at its size, on the ground, with a step's bounce. */
const CROWD_PLACE = `
        vec2 cFace = normalize(mix(vec2(sin(cTeam.a), cos(cTeam.a)), cVel / max(cSpeed, 1e-6), cGo));
        transformed = vec3(transformed.x * cFace.y + transformed.z * cFace.x, transformed.y, transformed.z * cFace.y - transformed.x * cFace.x) * cSize;
        transformed += vec3(cAt.x, cGround + abs(sin(iWalk.x)) * 0.04 * cGo * cSize, cAt.y);`;

export function entityMaterial({ rim = false, crowd = null } = {}) {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.72, metalness: 0.04 });
  mat.userData.rim = { value: 0.3 };
  mat.userData.time = { value: 0 };   // seconds, for embers that flicker (buildingframe.js keeps it)
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uRim = mat.userData.rim;
    sh.uniforms.uHurtTime = mat.userData.time;
    sh.uniforms.uGlow = GLOW;
    if (crowd) Object.assign(sh.uniforms, crowd);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float team; attribute float glow; attribute vec2 limb;
        ${crowd ? CROWD_DECL : 'attribute vec4 iTeam; attribute vec3 iCut; attribute vec3 iWalk; attribute vec2 iDraw;'}
        varying float vTeam; varying float vGlow; varying vec3 vTeamCol; varying float vFlash; varying float vCut; varying float vLocalY;
        varying vec2 vHurt; varying vec3 vHurtAt; varying vec2 vLocalXZ; varying vec2 vLean;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>${crowd ? CROWD_PATH : ''}
        vTeam = team; vGlow = glow; vTeamCol = iTeam.rgb; vFlash = iTeam.a; vCut = iCut.x; vLocalY = position.y; vLocalXZ = position.xz;
        // The side a building falls toward when it comes down (buildingframe.js): buildings have no bow to draw, so it rides in iDraw.
        vLean = iDraw;
${POSE}
${SAG}
        vHurt = iHurt; vHurtAt = hurtAt;${crowd ? CROWD_PLACE : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying float vTeam; varying float vGlow; varying vec3 vTeamCol; varying float vFlash; varying float vCut; varying float vLocalY;
        varying vec2 vHurt; varying vec3 vHurtAt; varying vec2 vLean; uniform float uHurtTime; uniform float uGlow;
${COURSES}
${HURT_NOISE}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        float cutAt = vCut;
        if (vHurt.x > 1.0) {
          // A ruin's walls are broken off raggedly, not sliced level, and lowest on the side it fell toward
          // (more so the further down it has come).
          float down = clamp((1.0 - vCut / max(0.01, vHurt.y)) / 0.76, 0.0, 1.0);
          cutAt += ((hurtNoise(vHurtAt * vec3(13.0, 0.0, 13.0)) - 0.4) * 0.5 - dot(vLocalXZ, vLean) * 0.5 * down) * vHurt.y;
        } else if (vCut < 50.0) {
          cutAt = courseCut(vCut);
        }
        if (vLocalY > cutAt) discard;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vTeamCol, vTeam);
        // Contact shading: models darken toward the ground, so they sit in the land rather than on it.
        diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(-0.02, 0.16, vLocalY));
        // Damage: soot creeps over the walls in patches, soonest high up where a fire vents, and the worst
        // of it chars black, with cracks that glow while there's fire in them.
        float hurtSoot = 0.0, hurtEmber = 0.0;
        if (vHurt.x > 0.0) {
          float hurt = min(vHurt.x, 1.0), up = clamp(vLocalY / max(0.01, vHurt.y), 0.0, 1.0);
          vec3 warped = vHurtAt + (hurtNoise(vHurtAt * 6.0 + 3.0) - 0.5) * 0.14;   // so the patches aren't square
          float n = hurtNoise(warped * 9.0) * 0.62 + hurtNoise(warped.zxy * 27.0) * 0.38;
          float cover = hurt * (0.62 + 0.55 * up);
          hurtSoot = smoothstep(0.0, 0.22, n - 0.92 + cover * 1.05);
          if (vHurt.x > 1.0) hurtSoot = 0.72 + 0.28 * hurtSoot;   // a ruin is burned all over
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.2, 0.17, 0.15) + 0.012, hurtSoot * 0.92);
          float crack = 1.0 - smoothstep(0.0, 0.022, abs(hurtNoise(vHurtAt * 14.0 + 5.0) - 0.5));
          float fire = vHurt.x > 1.0 ? pow(2.0 - vHurt.x, 2.0) : smoothstep(0.45, 0.85, hurt) * 0.8;
          hurtEmber = crack * hurtSoot * fire * smoothstep(0.5, 0.75, hurtNoise(vHurtAt * 4.0 + 9.0)) * (0.55 + 0.45 * sin(uHurtTime * 6.0 + n * 40.0));
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vGlow * uGlow;
        totalEmissiveRadiance += vec3(1.0, 0.45, 0.3) * vFlash * 1.8;
        float seam = 1.0 - smoothstep(0.0, 0.022, cutAt - vLocalY);
        // Brightest where the course is being laid.
        float lead = abs(courseAround() - fract(vCut / ${COURSE.toFixed(3)}));
        seam *= 0.45 + 1.4 * (1.0 - smoothstep(0.0, 0.07, min(lead, 1.0 - lead)));
        // The seam is a line of light climbing the walls. A floor or a slab the build is level with would
        // light up whole and burn out white, so what faces up takes little of it.
        seam *= mix(1.0, 0.12, abs(dot(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz))));
        // (Only a building's own walls: its scaffold is drawn without a height, vHurt.y, and stays plain wood.)
        totalEmissiveRadiance += mix(vec3(1.0, 0.8, 0.4), vTeamCol, 0.4) * seam * step(vCut, 50.0) * step(vHurt.x, 1.0) * step(0.001, vHurt.y) * 3.0;
        totalEmissiveRadiance += vec3(1.0, 0.3, 0.05) * hurtEmber * 1.5;${rim ? `
        float facing = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
        totalEmissiveRadiance += vTeamCol * pow(1.0 - facing, 2.2) * uRim;` : ''}`);
    if (rim) sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uRim;');
  };
  mat.customProgramCacheKey = () => (rim ? 'netrts-entity-rim' : 'netrts-entity') + (crowd ? '-crowd' : '');
  return mat;
}

/** Shadow pass companion to entityMaterial: construction sites cast only the part already built, and units cast the pose they're in. */
export function entityDepthMaterial({ crowd = null } = {}) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => {
    if (crowd) Object.assign(sh.uniforms, crowd);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec2 limb; ${crowd ? CROWD_DECL : 'attribute vec3 iCut; attribute vec3 iWalk; attribute vec2 iDraw;'} varying float vCut; varying float vLocalY; varying vec2 vLocalXZ; varying float vRuin;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>${crowd ? CROWD_PATH : ''}\nvCut = iCut.x; vLocalY = position.y; vLocalXZ = position.xz; vRuin = iCut.y;\n${POSE}\n${SAG}${crowd ? CROWD_PLACE : ''}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vCut; varying float vLocalY; varying float vRuin;\n${COURSES}`)
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vLocalY > (vCut < 50.0 && vRuin <= 1.0 ? courseCut(vCut) : vCut)) discard;');
  };
  m.customProgramCacheKey = () => (crowd ? 'netrts-entity-depth-crowd' : 'netrts-entity-depth');
  return m;
}
