// 3D match view: what the ground is made of up close. The land's shape and its broad colors come from
// terrain.js; this paints the surface: grass with a brushed grain, pebbled dirt, cracked dry ground and
// bedded sandstone, each with relief that catches the sun. The pictures are painted here when the view
// opens (nothing is downloaded) and are the same for every map, so they're made once and kept.
//
// The ground shader lays them down by where a spot is (never by the mesh's own coordinates): flat ground
// from above, cliff faces from the side, so the beds of a cliff run level instead of smearing down it.
// What a match does to the ground (groundmarks.js) and the fog of war are drawn over them here too.
import * as THREE from 'three';
import { hash2, rng } from './noise.js';

/**
 * GLSL: a color at a spot on the field (tiles), as it shows to the chosen player: gray and dim where the
 * fog of war lies, untouched where they can see, off the field or with no player chosen. The ground uses
 * it, and so does whatever stands on the ground (grass.js, scenery.js), by where its root is. Needs the
 * terrain's uVis, uVisOn and uMapSize.
 */
export const UNDER_FOG = `
  vec3 underFog(vec3 color, vec2 at) {
    vec2 m = at / uMapSize;
    if (uVisOn < 0.5 || m.x < 0.0 || m.y < 0.0 || m.x > 1.0 || m.y > 1.0) return color;
    float gray = dot(color, vec3(0.3, 0.59, 0.11));
    return mix(vec3(gray) * vec3(0.32, 0.36, 0.45), color, texture2D(uVis, m).r);
  }`;

const N = 512;              // texels along a picture's side
const GROUND_SCALE = 0.31;  // pictures per tile on flat ground: one covers a little over three tiles
const ROCK_SCALE = 0.45;    // and on a cliff face: a little over two tiles wide and high

const fade = (t) => t * t * (3 - 2 * t);

/** Smooth noise over the square that meets itself at the edges: cx by cy cells (unequal for streaks). */
function field(cx, cy, seed) {
  const out = new Float32Array(N * N), lat = new Float32Array(cx * cy);
  for (let i = 0; i < lat.length; i++) lat[i] = hash2(i % cx, Math.floor(i / cx), seed);
  for (let y = 0; y < N; y++) {
    const fy = (y / N) * cy, y0 = Math.floor(fy), ty = fade(fy - y0), y1 = (y0 + 1) % cy;
    for (let x = 0; x < N; x++) {
      const fx = (x / N) * cx, x0 = Math.floor(fx), tx = fade(fx - x0), x1 = (x0 + 1) % cx;
      const a = lat[y0 * cx + x0], b = lat[y0 * cx + x1], c = lat[y1 * cx + x0], d = lat[y1 * cx + x1];
      out[y * N + x] = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
    }
  }
  return out;
}

/**
 * A gray picture drawn with the canvas's brushes, as numbers 0..1. draw(g, wrap) paints it; wrap(x, y,
 * reach, stroke) runs a stroke once more on the far side for anything within reach of an edge, so the
 * picture tiles.
 */
function painted(draw, ground = '#808080') {
  const c = document.createElement('canvas');
  c.width = c.height = N;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = ground;
  g.fillRect(0, 0, N, N);
  const shifts = (v, m) => (v < m ? [0, N] : v > N - m ? [0, -N] : [0]);
  draw(g, (x, y, reach, stroke) => {
    for (const dx of shifts(x, reach)) for (const dy of shifts(y, reach)) { g.setTransform(1, 0, 0, 1, dx, dy); stroke(); }
  });
  const px = g.getImageData(0, 0, N, N).data, out = new Float32Array(N * N);
  for (let i = 0; i < out.length; i++) out[i] = px[i * 4] / 255;
  return out;
}

/** Grass from above: short brush strokes of lighter and darker green lying mostly one way, as wind combs it. */
function grassPicture(R) {
  const strokes = painted((g, wrap) => {
    g.lineCap = 'round';
    for (let i = 0; i < 5600; i++) {
      const x = R() * N, y = R() * N, a = -0.9 + (R() - 0.5) * 2.4, len = 6 + R() * 13, v = Math.round(50 + R() * 185);
      g.strokeStyle = `rgba(${v},${v},${v},0.62)`;
      g.lineWidth = 1.3 + R() * 1.7;
      wrap(x, y, len + 3, () => { g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); g.stroke(); });
    }
  });
  const clumps = field(9, 9, 11);
  return strokes.map((s, i) => s * 0.78 + clumps[i] * 0.22);
}

/** Bare earth: pebbles, each lit on top with a shadow under it, on speckled soil. */
function earthPicture(R) {
  const pebbles = painted((g, wrap) => {
    for (let i = 0; i < 520; i++) {
      const x = R() * N, y = R() * N, r = 1.2 + R() * R() * 7, turn = R() * Math.PI, v = Math.round(150 + R() * 90);
      wrap(x, y, r + 4, () => {
        g.fillStyle = 'rgba(30,30,30,0.55)';
        g.beginPath(); g.ellipse(x + r * 0.3, y + r * 0.35, r, r * 0.75, turn, 0, Math.PI * 2); g.fill();
        g.fillStyle = `rgb(${v},${v},${v})`;
        g.beginPath(); g.ellipse(x, y, r, r * 0.75, turn, 0, Math.PI * 2); g.fill();
      });
    }
  });
  const grit = field(120, 120, 21), lumps = field(14, 14, 22);
  return pebbles.map((p, i) => p * 0.5 + grit[i] * 0.22 + lumps[i] * 0.28);
}

/** Dried mud: plates of slightly different tone with cracks between them. 1 on a plate, toward 0 in a crack. */
function crackPicture(R) {
  const G = 12, cell = N / G, pts = [];
  for (let i = 0; i < G * G; i++) pts.push([(i % G + 0.15 + R() * 0.7) * cell, (Math.floor(i / G) + 0.15 + R() * 0.7) * cell, 0.82 + R() * 0.18]);
  const out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const gy = Math.floor(y / cell);
    for (let x = 0; x < N; x++) {
      const gx = Math.floor(x / cell);
      let d1 = 1e9, d2 = 1e9, tone = 1;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const cx = gx + i, cy = gy + j, p = pts[((cy + G) % G) * G + (cx + G) % G];
          // The neighbor across an edge is the plate from the far side, moved over.
          const d = Math.hypot(p[0] + (cx < 0 ? -N : cx >= G ? N : 0) - x, p[1] + (cy < 0 ? -N : cy >= G ? N : 0) - y);
          if (d < d1) { d2 = d1; d1 = d; tone = p[2]; } else if (d < d2) d2 = d;
        }
      }
      out[y * N + x] = tone * (0.25 + 0.75 * Math.min(1, (d2 - d1) / 3.2));
    }
  }
  return out;
}

/**
 * Sandstone seen side on: level beds of uneven thickness, some standing proud of the ones under them,
 * streaked along the bed, with a few cracks running down. Returns how light it is and how far it stands out.
 */
function rockPicture(R) {
  const tone = new Float32Array(N), proud = new Float32Array(N), ledge = new Float32Array(N);
  for (let y = 0; y < N;) {
    const thick = Math.round(12 + R() * R() * 70), t = 0.25 + R() * 0.6, p = R();
    for (let k = 0; k < thick && y < N; k++, y++) {
      tone[y] = t; proud[y] = p;
      ledge[y] = k < 3 ? 1 - k / 3 : 0;   // the seam at the foot of each bed, in the shade of the bed above
    }
  }
  const cracks = painted((g, wrap) => {
    g.strokeStyle = '#fff';
    for (let i = 0; i < 34; i++) {
      let x = R() * N, y = R() * N;
      const steps = 4 + Math.floor(R() * 16);
      g.lineWidth = 1 + R() * 1.4;
      wrap(x, y, 110, () => {
        let px = x, py = y;
        g.beginPath(); g.moveTo(px, py);
        for (let s = 0; s < steps; s++) { px += (hash2(i, s, 5) - 0.5) * 7; py += 5; g.lineTo(px, py); }
        g.stroke();
      });
    }
  }, '#000');
  const streak = field(5, 110, 31), grain = field(150, 150, 32), wave = field(7, 7, 33);
  const light = new Float32Array(N * N), height = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      // Beds dip and rise a little along the cliff instead of running ruler straight.
      const row = (y + Math.round((wave[i] - 0.5) * 14) + N) % N;
      const rough = streak[i] * 0.6 + grain[i] * 0.4;
      light[i] = 0.2 + tone[row] * 0.42 + rough * 0.4 - ledge[row] * 0.3 - cracks[i] * 0.6;
      height[i] = proud[row] * 0.55 + rough * 0.45 - ledge[row] * 0.35 - cracks[i] * 0.2;
    }
  }
  return { light, height };
}

/** Which way a bumpy surface leans at each texel, from its heights: x and y in -1..1. */
function leans(height, strength) {
  const out = new Float32Array(N * N * 2);
  for (let y = 0; y < N; y++) {
    const up = ((y + N - 1) % N) * N, down = ((y + 1) % N) * N;
    for (let x = 0; x < N; x++) {
      const i = y * N + x;
      out[i * 2] = Math.max(-1, Math.min(1, (height[y * N + (x + N - 1) % N] - height[y * N + (x + 1) % N]) * strength));
      out[i * 2 + 1] = Math.max(-1, Math.min(1, (height[up + x] - height[down + x]) * strength));
    }
  }
  return out;
}

function texture(fill, sharp) {
  const data = new Uint8Array(N * N * 4);
  const byte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let i = 0; i < N * N; i++) fill(i, (k, v) => { data[i * 4 + k] = byte(v); });
  const tex = new THREE.DataTexture(data, N, N);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = sharp;   // how well it holds up seen at a low angle; each step costs every pixel of ground
  tex.needsUpdate = true;
  return tex;
}

let pictures = null;

/**
 * The three pictures the ground shader reads. surf: grass, earth and cracked-mud lightness in r, g, b.
 * surfN: the lean of grass in rg and of earth in ba. rock: its lean in rg and its lightness in b.
 */
function surfacePictures() {
  if (pictures) return pictures;
  const R = rng(4177);
  const grass = grassPicture(R), earth = earthPicture(R), crack = crackPicture(R), rock = rockPicture(R);
  const gn = leans(grass, 2.2), en = leans(earth, 3.2), rn = leans(rock.height, 3.4);
  pictures = {
    surf: texture((i, set) => { set(0, grass[i]); set(1, earth[i]); set(2, crack[i]); set(3, 1); }, 4),
    surfN: texture((i, set) => { set(0, gn[i * 2] * 0.5 + 0.5); set(1, gn[i * 2 + 1] * 0.5 + 0.5); set(2, en[i * 2] * 0.5 + 0.5); set(3, en[i * 2 + 1] * 0.5 + 0.5); }, 2),
    rock: texture((i, set) => { set(0, rn[i * 2] * 0.5 + 0.5); set(1, rn[i * 2 + 1] * 0.5 + 0.5); set(2, rock.light[i]); set(3, 1); }, 4),
  };
  return pictures;
}

/** Lets go of the pictures' copies on the graphics card (the numbers stay, for the next match). */
export function releaseSurface() {
  if (pictures) for (const t of Object.values(pictures)) t.dispose();
}

const HEAD = `
  varying vec3 vWorld; varying vec3 vWorldN; varying vec2 vSurf;
  uniform float uGrid; uniform vec2 uMapSize; uniform sampler2D uVis; uniform float uVisOn; uniform float uTime;
  ${UNDER_FOG}
  uniform sampler2D uMarks; uniform vec3 uPathCol; uniform vec3 uBurnCol;
  uniform sampler2D uSurf; uniform sampler2D uSurfN; uniform sampler2D uRock;
  uniform vec3 uDirtCol; uniform vec3 uStrata[5]; uniform vec3 uRockDark; uniform vec3 uPeakCol;
  float hsh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hsh(i), hsh(i + vec2(1.0, 0.0)), f.x), mix(hsh(i + vec2(0.0, 1.0)), hsh(i + vec2(1.0, 1.0)), f.x), f.y);
  }`;

const PAINT = `#include <color_fragment>
  vec3 surfBump;
  {
    vec3 Nw = normalize(vWorldN);
    vec2 p = vWorld.xz;
    float inMap = step(0.0, p.x) * step(0.0, p.y) * step(p.x, uMapSize.x) * step(p.y, uMapSize.y);
    // What the match has done here (groundmarks.js): r worn by feet, g burned, b the yard a base starts with.
    vec3 mk = texture2D(uMarks, p / uMapSize).rgb * inMap;
    float n = vnoise(p * 6.0) - 0.5;
    float worn = smoothstep(0.12, 0.6, max(mk.r, mk.b) + n * 0.25);

    vec4 sf = texture2D(uSurf, p * ${GROUND_SCALE.toFixed(2)});
    vec4 sn = texture2D(uSurfN, p * ${GROUND_SCALE.toFixed(2)});
    // The same picture again, far larger and turned, so no patch of ground matches the one beside it.
    vec4 far = texture2D(uSurf, mat2(0.8, -0.6, 0.6, 0.8) * p * 0.047);
    // Cliff faces take the rock from the side they face. The beds bend a little along the cliff.
    vec3 bw = pow(abs(Nw), vec3(4.0));
    bw /= bw.x + bw.y + bw.z;
    float bend = (vnoise(p * 0.21) - 0.5) * 1.6;
    // Level ground, most of what's on screen, has no rock in it and doesn't look the rock up. (The slopes
    // of the picture's coordinates are taken out here, where every pixel takes them, as the lookup needs.)
    vec2 ux = vec2(vWorld.z + bend, vWorld.y) * ${ROCK_SCALE.toFixed(2)}, uz = vec2(vWorld.x + bend, vWorld.y) * ${ROCK_SCALE.toFixed(2)};
    vec2 uxdx = dFdx(ux), uxdy = dFdy(ux), uzdx = dFdx(uz), uzdy = dFdy(uz);
    vec4 rx = vec4(0.5), rz = vec4(0.5);
    float sides = max(bw.x + bw.z, 0.001);
    if (sides > 0.004) {
      rx = textureGrad(uRock, ux, uxdx, uxdy);
      rz = textureGrad(uRock, uz, uzdx, uzdy);
    }
    float rockLight = (rx.b * bw.x + rz.b * bw.z) / sides;

    // How much of each: rock by how steep it is, earth at the cliffs' feet and where the grass is worn
    // through. Each gives way to the next along its own grain, not along a smooth line.
    float slope = 1.0 - Nw.y;
    float rock = smoothstep(0.22, 0.42, slope + (rockLight - 0.5) * 0.1);
    float bare = max(vSurf.x, worn * 0.92);
    float earth = smoothstep(0.34, 0.66, bare + (sf.g - 0.5) * 2.4 * bare * (1.0 - bare));

    vec3 grassCol = diffuseColor.rgb * mix(vec3(0.78, 0.84, 0.86), vec3(1.2, 1.17, 0.98), sf.r) * (0.88 + far.r * 0.24);
    // Dry ground cracks.
    grassCol *= mix(1.0, sf.b, min(1.0, vSurf.y * 1.5));
    vec3 earthCol = mix(uDirtCol, uPathCol, worn) * mix(0.66, 1.26, sf.g) * (0.9 + far.g * 0.2);
    earthCol *= mix(1.0, 0.75 + sf.b * 0.25, vSurf.y);

    // Sandstone in bands of color by height, each band many beds thick.
    float band = vWorld.y * 2.1 + (vnoise(p * 0.35) - 0.5) * 0.9 + (rockLight - 0.5) * 0.3;
    float b0 = floor(band);
    vec3 rockCol = mix(uStrata[int(mod(b0, 5.0))], uStrata[int(mod(b0 + 1.0, 5.0))], smoothstep(0.75, 1.0, band - b0));
    rockCol = mix(rockCol, uRockDark, smoothstep(0.55, 0.9, slope) * 0.4);
    rockCol = mix(rockCol, uPeakCol, smoothstep(9.0, 22.0, vWorld.y) * 0.8);
    rockCol *= mix(0.62, 1.3, rockLight);

    diffuseColor.rgb = mix(mix(grassCol, earthCol, earth), rockCol, rock);

    // The relief each surface has, for the light (applied where the normal is worked out, below).
    vec2 gl = mix(sn.rg, sn.ba, earth) * 2.0 - 1.0;
    vec2 lx = rx.rg * 2.0 - 1.0, lz = rz.rg * 2.0 - 1.0;
    surfBump = vec3(gl.x, 0.0, gl.y) * bw.y * (1.0 - rock) * mix(0.55, 1.0, earth)
      + (vec3(0.0, lx.y, lx.x) * bw.x + vec3(lz.x, lz.y, 0.0) * bw.z) * rock * 1.2;

    // Tile grid, anti-aliased with screen-space derivatives.
    vec2 w = fwidth(p);
    vec2 f = fract(p);
    vec2 l = smoothstep(vec2(0.0), w * 1.2, f) * smoothstep(vec2(0.0), w * 1.2, 1.0 - f);
    float line = (1.0 - min(l.x, l.y)) * inMap * uGrid * clamp(1.6 - length(w) * 6.0, 0.0, 1.0);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.97, 0.88), line * 0.45);
    // The edge of the playing field.
    vec2 e = min(p, uMapSize - p);
    float edge = (1.0 - smoothstep(0.0, 0.18, abs(min(e.x, e.y)))) * step(-0.2, min(e.x, e.y));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.9, 0.6), edge * 0.2);
    // Scorched ground. Charred, not painted black: the ground still shows through, and the edge is a soft one.
    float burnt = smoothstep(0.05, 0.95, mk.g + n * 0.2) * step(0.004, mk.g);
    diffuseColor.rgb = mix(diffuseColor.rgb, uBurnCol, burnt * 0.7);
    // Cloud shadows drifting across the valley.
    vec2 wind = vec2(uTime * 0.35, uTime * 0.2);
    float cloud = vnoise((p + wind) * 0.045) * 0.65 + vnoise((p + wind * 1.4) * 0.11) * 0.35;
    diffuseColor.rgb *= 1.0 - smoothstep(0.55, 0.78, cloud) * 0.24;
    // Fog of war for the chosen player.
    diffuseColor.rgb = underFog(diffuseColor.rgb, p);
  }`;

/**
 * The ground's material. `uniforms` are the terrain's (marks, map size, fog of war, time); `pal` its
 * colors for dirt, the sandstone bands, dark rock and the gray of high peaks. The mesh carries the broad
 * color of the ground in `color` and, in `surf`, how much of a spot is bare earth (x) and dry (y).
 */
export function groundMaterial(uniforms, pal) {
  const pics = surfacePictures();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
  const own = {
    uSurf: { value: pics.surf }, uSurfN: { value: pics.surfN }, uRock: { value: pics.rock },
    uDirtCol: { value: pal.dirt }, uStrata: { value: pal.strata }, uRockDark: { value: pal.rockDark }, uPeakCol: { value: pal.peak },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms, own);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 surf; varying vec3 vWorld; varying vec3 vWorldN; varying vec2 vSurf;')
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vWorldN = normalize(mat3(modelMatrix) * objectNormal);
        vSurf = surf;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>${HEAD}`)
      .replace('#include <color_fragment>', PAINT)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        normal = normalize(normal + mat3(viewMatrix) * surfBump);`);
  };
  mat.customProgramCacheKey = () => 'netrts-ground';
  return mat;
}
