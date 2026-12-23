// 3D match view: the post-processing chain. The scene renders into a half-float target; then ambient
// occlusion, depth of field (the director's shots), bloom, the finish (color grade, tone mapping and the
// screen's color space in one pass) and anti-aliasing. Every pass is built at every level of detail and
// switched on or off by the rung the view stands on (pace.js), so changing rungs never compiles anything:
// warmUp compiles them all at load. A screen-sized pass costs about as much however little it does (1.5 ms
// at 2528x1568 on a laptop GPU), so the chain is kept to as few of them as it can be.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { BokehShader } from 'three/addons/shaders/BokehShader.js';
import { GTAOShader, generateMagicSquareNoise } from 'three/addons/shaders/GTAOShader.js';
import { gradeShader, setGrade } from './atmosphere.js';

/** A share of a size, at least one pixel. */
const part = (n, share) => Math.max(1, Math.ceil(n * share));

/** Depth of field over a picture whose depth is already in a texture: one screen-sized blur, no drawing of the scene. */
class DepthOfField extends Pass {
  constructor(camera, depthTexture, { focus, aperture, maxblur }) {
    super();
    this.camera = camera;
    const material = new THREE.ShaderMaterial({
      defines: { ...BokehShader.defines, DEPTH_PACKING: 0 },   // a depth texture, not depth packed into colors
      uniforms: THREE.UniformsUtils.clone(BokehShader.uniforms),
      vertexShader: BokehShader.vertexShader,
      fragmentShader: BokehShader.fragmentShader,
    });
    this.uniforms = material.uniforms;
    this.uniforms.tDepth.value = depthTexture;
    this.uniforms.focus.value = focus;
    this.uniforms.aperture.value = aperture;
    this.uniforms.maxblur.value = maxblur;
    this.quad = new FullScreenQuad(material);
  }

  render(renderer, writeBuffer, readBuffer) {
    this.uniforms.tColor.value = readBuffer.texture;
    this.uniforms.nearClip.value = this.camera.near;
    this.uniforms.farClip.value = this.camera.far;
    renderer.setRenderTarget(writeBuffer);
    this.quad.render(renderer);
  }

  setSize(w, h) { this.uniforms.aspect.value = w / h; }

  dispose() { this.quad.material.dispose(); this.quad.dispose(); }
}

const QUAD_VERTEX = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const AO_RADIUS = 0.35;        // tiles a corner is shaded from
const AO_FADE = [16, 9];       // that radius in pixels of the screen: full strength at the first, gone by the second

/**
 * Ambient occlusion from the scene's depth alone, in three steps: the shading (three.js's GTAO shader,
 * which works a normal out of the depth: the models are flat-shaded), a small blur that takes its grain
 * off, and the picture multiplied by it. The first step also writes down each pixel's normal and distance,
 * so the blur reads one texture a tap. (three.js's own denoiser works the normal out again for every tap,
 * nine depth reads each: it was most of what occlusion cost.) Far from the camera the radius is a few
 * pixels wide and all it shades is grass against grass, as grain: it fades out there, and when everything
 * in shot is that far (the overview) the whole thing is skipped.
 */
class Occlusion {
  constructor(camera, depthTexture) {
    this.camera = camera;
    this.enabled = true;
    this.share = 0.5;          // of the picture's resolution
    this.strength = 0.85;
    this.height = 1;           // of the picture, in its own pixels
    this.rough = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.smooth = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    const full = { depthTest: false, depthWrite: false, blending: THREE.NoBlending };
    this.shade = new THREE.ShaderMaterial({
      ...full,
      // Out: the shade, the normal (toward the camera, so two numbers are enough) and the distance.
      defines: { ...GTAOShader.defines, SAMPLES: 16, NORMAL_VECTOR_TYPE: 0, DEPTH_SWIZZLING: 'x', FRAGMENT_OUTPUT: 'vec4(ao, viewNormal.xy, -viewPos.z)' },
      uniforms: THREE.UniformsUtils.clone(GTAOShader.uniforms),
      vertexShader: GTAOShader.vertexShader,
      fragmentShader: GTAOShader.fragmentShader,
    });
    this.shade.uniforms.tDepth.value = depthTexture;
    this.noise = generateMagicSquareNoise();
    this.shade.uniforms.tNoise.value = this.noise;
    for (const [k, v] of Object.entries({ radius: AO_RADIUS, distanceExponent: 1.6, thickness: 1, distanceFallOff: 1, scale: 1 })) this.shade.uniforms[k].value = v;
    this.blur = new THREE.ShaderMaterial({
      ...full,
      uniforms: { tAo: { value: this.rough.texture }, uTexel: { value: new THREE.Vector2() }, uUnproject: { value: new THREE.Vector2() }, uFade: { value: new THREE.Vector2() } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: `
        uniform sampler2D tAo; uniform vec2 uTexel; uniform vec2 uUnproject; uniform vec2 uFade; varying vec2 vUv;
        vec3 placeOf(vec2 uv, float far) { return vec3((uv * 2.0 - 1.0) * uUnproject * far, -far); }
        vec3 normalOf(vec2 xy) { return vec3(xy, sqrt(max(0.0, 1.0 - dot(xy, xy)))); }
        void main() {
          vec4 c = texture2D(tAo, vUv);
          vec3 n = normalOf(c.yz), p = placeOf(vUv, c.a);
          // The shading's grain repeats every five pixels, so five by five takes it out; a neighbor counts
          // as far as it lies on this pixel's surface and faces the same way. The surface test loosens
          // with distance, where a pixel covers more ground than the grass on it is tall.
          float sum = c.r, weight = 1.0, slack = 0.03 + 0.012 * c.a;
          for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
            if (x == 0 && y == 0) continue;
            vec2 uv = vUv + vec2(float(x), float(y)) * uTexel;
            vec4 s = texture2D(tAo, uv);
            float w = max(0.0, 1.0 - abs(dot(placeOf(uv, s.a) - p, n)) / slack) * mix(0.3, 1.0, max(0.0, dot(n, normalOf(s.yz))));
            sum += s.r * w; weight += w;
          }
          gl_FragColor = vec4(mix(sum / weight, 1.0, smoothstep(uFade.x, uFade.y, c.a)), 0.0, 0.0, 1.0);
        }`,
    });
    this.blend = new THREE.ShaderMaterial({
      ...full,
      uniforms: { tDiffuse: { value: null }, tAo: { value: this.smooth.texture }, uStrength: { value: 1 } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: `
        uniform sampler2D tDiffuse; uniform sampler2D tAo; uniform float uStrength; varying vec2 vUv;
        void main() { vec4 c = texture2D(tDiffuse, vUv); gl_FragColor = vec4(c.rgb * mix(1.0, texture2D(tAo, vUv).r, uStrength), c.a); }`,
    });
    this.quad = new FullScreenQuad(this.shade);
    this.white = new THREE.Color(1, 1, 1);
    this.was = new THREE.Color();
  }

  /**
   * Whether anything in shot is near enough to show it (the camera is at least its height from the
   * ground), having worked out how far that is: where the radius is AO_FADE pixels wide on the screen.
   */
  inReach(renderer) {
    const wide = AO_RADIUS * this.camera.projectionMatrix.elements[5] * this.height / renderer.getPixelRatio() / 2;
    this.blur.uniforms.uFade.value.set(wide / AO_FADE[0], wide / AO_FADE[1]);
    return this.camera.position.y - 4 < wide / AO_FADE[1];
  }

  /** The picture in `scene` (a render target), shaded, into `out`. */
  render(renderer, out, scene) {
    const cam = this.camera, u = this.shade.uniforms;
    u.cameraNear.value = cam.near;
    u.cameraFar.value = cam.far;
    u.cameraProjectionMatrix.value.copy(cam.projectionMatrix);
    u.cameraProjectionMatrixInverse.value.copy(cam.projectionMatrixInverse);
    u.cameraWorldMatrix.value.copy(cam.matrixWorld);
    const e = cam.projectionMatrix.elements;
    this.blur.uniforms.uUnproject.value.set(1 / e[0], 1 / e[5]);
    // The sky is left out of the shading: it keeps what the target is cleared to, no shade and close by.
    renderer.getClearColor(this.was);
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(this.white, 1);
    this.pass(renderer, this.shade, this.rough, true);
    renderer.setClearColor(this.was, alpha);
    this.pass(renderer, this.blur, this.smooth);
    this.blend.uniforms.tDiffuse.value = scene.texture;
    this.blend.uniforms.uStrength.value = this.strength;
    this.pass(renderer, this.blend, out);
  }

  pass(renderer, material, target, clear = false) {
    renderer.setRenderTarget(target);
    if (clear) renderer.clear(true, false, false);
    this.quad.material = material;
    this.quad.render(renderer);
  }

  setSize(w, h) {
    const sw = part(w, this.share), sh = part(h, this.share);
    this.rough.setSize(sw, sh);
    this.smooth.setSize(sw, sh);
    this.shade.uniforms.resolution.value.set(sw, sh);
    this.blur.uniforms.uTexel.value.set(1 / sw, 1 / sh);
    this.height = h;
  }

  dispose() {
    for (const o of [this.rough, this.smooth, this.shade, this.blur, this.blend, this.noise, this.quad]) o.dispose();
  }
}

/**
 * The first pass: the scene, then whichever of ambient occlusion and depth of field are on. Both need
 * the scene's depth. Left to themselves each draws the whole scene again with a plain material to get it
 * (a second and a third scene per frame, and blind to a building's construction cut-away); here the scene
 * is drawn once, into a target of its own with a depth texture, and both read that. While neither is on
 * the scene goes straight into the chain as an ordinary render pass does.
 */
class ScenePass extends Pass {
  constructor(scene, camera, size) {
    super();
    this.draw = new RenderPass(scene, camera);
    this.target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType, samples: 0, depthTexture: new THREE.DepthTexture(size.x, size.y),
    });
    this.ao = new Occlusion(camera, this.target.depthTexture);
    // Depth of field (view.readability turns it on for the director).
    this.dof = new DepthOfField(camera, this.target.depthTexture, { focus: 10, aperture: 0.00035, maxblur: 0.007 });
    this.dof.enabled = false;
  }

  render(renderer, writeBuffer, readBuffer, dt) {
    const ao = this.ao.enabled && (this.ao.inReach(renderer) || this.warm), dof = this.dof.enabled;
    this.needsSwap = ao || dof;   // the picture ends in the write buffer when a pass ran after the scene
    if (!this.needsSwap) { this.draw.render(renderer, null, readBuffer, dt); return; }
    this.draw.render(renderer, null, this.target, dt);
    if (ao) this.ao.render(renderer, dof ? readBuffer : writeBuffer, this.target);
    if (dof) this.dof.render(renderer, writeBuffer, ao ? readBuffer : this.target, dt);
  }

  setSize(w, h) {
    this.target.setSize(w, h);
    this.ao.setSize(w, h);
    this.dof.setSize(w, h);
  }

  dispose() {
    this.target.dispose();
    this.ao.dispose();
    this.dof.dispose();
  }
}

/** The finish: the mood's color grade, tone mapping and the screen's color space, in one screen-sized pass (atmosphere.js gradeShader). */
class FinishPass extends ShaderPass {
  constructor() {
    super(gradeShader());
    this.material.toneMapped = false;   // the shader does it itself, whether it draws to the screen or to the anti-aliasing after it
  }

  render(renderer, ...rest) {
    this.uniforms.toneMappingExposure.value = renderer.toneMappingExposure;
    super.render(renderer, ...rest);
  }
}

/**
 * Anti-aliasing for the Low rungs: one pass (the usual fast approximate kind) that finds an edge by its
 * contrast and blurs along it. Softer than SMAA's three passes, at a third of the cost.
 */
class EdgeSmooth extends ShaderPass {
  constructor() {
    super({
      uniforms: { tDiffuse: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: QUAD_VERTEX,
      fragmentShader: `
        uniform sampler2D tDiffuse; uniform vec2 uTexel; varying vec2 vUv;
        float luma(vec2 at) { return dot(texture2D(tDiffuse, vUv + at * uTexel).rgb, vec3(0.299, 0.587, 0.114)); }
        void main() {
          vec4 mid = texture2D(tDiffuse, vUv);
          float m = dot(mid.rgb, vec3(0.299, 0.587, 0.114));
          float nw = luma(vec2(-1.0, -1.0)), ne = luma(vec2(1.0, -1.0)), sw = luma(vec2(-1.0, 1.0)), se = luma(vec2(1.0, 1.0));
          float lo = min(m, min(min(nw, ne), min(sw, se))), hi = max(m, max(max(nw, ne), max(sw, se)));
          // Not an edge: leave the pixel as it is.
          if (hi - lo < max(0.05, hi * 0.166)) { gl_FragColor = mid; return; }
          // Along the edge (across the steepest change), two samples near and two far.
          vec2 dir = vec2((sw + se) - (nw + ne), (nw + sw) - (ne + se));
          dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + max((nw + ne + sw + se) * 0.03, 0.008)), -4.0, 4.0) * uTexel;
          vec3 near = 0.5 * (texture2D(tDiffuse, vUv - dir / 6.0).rgb + texture2D(tDiffuse, vUv + dir / 6.0).rgb);
          vec3 far = 0.5 * near + 0.25 * (texture2D(tDiffuse, vUv - dir * 0.5).rgb + texture2D(tDiffuse, vUv + dir * 0.5).rgb);
          float f = dot(far, vec3(0.299, 0.587, 0.114));
          gl_FragColor = vec4(f < lo || f > hi ? near : far, mid.a);
        }`,
    });
  }

  setSize(w, h) { this.uniforms.uTexel.value.set(1 / w, 1 / h); }
}

/**
 * The composer for a view, with the passes the view adjusts as it runs. Ambient occlusion is soft, so
 * it runs at half resolution (ao.share): it looks the same at a quarter of the cost. (Full size held a
 * laptop GPU to 24 frames a second in a sixteen-player match.) fxaa and smaa are the
 * two kinds of anti-aliasing: a rung has one or the other.
 */
export function buildComposer(view) {
  const { renderer, scene, camera } = view;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 0 });
  const composer = new EffectComposer(renderer, rt);
  const stage = new ScenePass(scene, camera, size);
  const { ao, dof: bokeh } = stage;
  composer.addPass(stage);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.55, 0.5, 1.25);
  // Bloom is a blur, so it is worked out at half the size three.js would (a quarter of the picture's each
  // way, then down from there): 3.2 ms of a 16 ms frame at 2544x1584 on a laptop GPU became 2.0 (what is left is laying it over the picture).
  const bloomSize = bloom.setSize.bind(bloom);
  bloom.setSize = (w, h) => bloomSize(part(w, 0.5), part(h, 0.5));
  bloom.setSize(size.x, size.y);
  composer.addPass(bloom);
  const gradePass = new FinishPass();
  setGrade(gradePass, view.mood);
  composer.addPass(gradePass);
  const smaa = new SMAAPass(size.x, size.y);
  composer.addPass(smaa);
  const fxaa = new EdgeSmooth();
  fxaa.enabled = false;
  composer.addPass(fxaa);
  const dispose = composer.dispose.bind(composer);
  composer.dispose = () => { dispose(); stage.dispose(); };
  return { composer, stage, ao, bokeh, bloom, gradePass, smaa, fxaa, view };
}

/**
 * Draw one frame with every pass on, so each one's shaders are compiled before the match is shown; and
 * build the scene's shaders for each number of small lights a rung can ask for (lights.js).
 */
export function warmUp({ composer, stage, ao, bokeh, view }) {
  view.lights.warm(view.renderer, view.scene, view.camera);
  const all = [...composer.passes, ao, bokeh];
  const was = all.map((p) => p.enabled);
  all.forEach((p) => { p.enabled = true; });
  stage.warm = true;   // occlusion too, though the camera may start out of its reach
  composer.render(0);
  stage.warm = false;
  all.forEach((p, i) => { p.enabled = was[i]; });
}
