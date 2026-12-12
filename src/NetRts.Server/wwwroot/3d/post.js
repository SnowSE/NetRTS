// 3D match view: the post-processing chain. The scene renders into a half-float target; then ambient
// occlusion, depth of field (the director's shots), bloom, the color grade, tone mapping and
// anti-aliasing. Every pass is built at every level of detail and switched on or off by the rung the view
// stands on (pace.js), so changing rungs never compiles anything: warmUp compiles them all at load.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { BokehShader } from 'three/addons/shaders/BokehShader.js';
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
    this.ao = new GTAOPass(scene, camera, part(size.x, 0.5), part(size.y, 0.5));
    this.ao.setGBuffer(this.target.depthTexture);   // normals come from the depth: the models are flat-shaded
    // Depth of field (view.readability turns it on for the director).
    this.dof = new DepthOfField(camera, this.target.depthTexture, { focus: 10, aperture: 0.00035, maxblur: 0.007 });
    this.dof.enabled = false;
  }

  render(renderer, writeBuffer, readBuffer, dt) {
    const ao = this.ao.enabled, dof = this.dof.enabled;
    this.needsSwap = ao || dof;   // the picture ends in the write buffer when a pass ran after the scene
    if (!this.needsSwap) { this.draw.render(renderer, null, readBuffer, dt); return; }
    this.draw.render(renderer, null, this.target, dt);
    if (ao) this.ao.render(renderer, dof ? readBuffer : writeBuffer, this.target, dt);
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

/**
 * The composer for a view, with the passes the view adjusts as it runs. Ambient occlusion is soft, so
 * below the top rung it runs at half resolution (ao.share): it looks the same at a quarter of the cost.
 * (Full size held a laptop GPU to 24 frames a second in a sixteen-player match.)
 */
export function buildComposer(view) {
  const { renderer, scene, camera } = view;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 0 });
  const composer = new EffectComposer(renderer, rt);
  const stage = new ScenePass(scene, camera, size);
  const { ao, dof: bokeh } = stage;
  ao.share = 0.5;
  const setAo = ao.setSize.bind(ao);
  ao.setSize = (w, h) => setAo(part(w, ao.share), part(h, ao.share));   // it sizes only its own buffers; the blend reads them smoothly
  ao.output = GTAOPass.OUTPUT.Default;
  ao.blendIntensity = 0.85;
  ao.updateGtaoMaterial({ radius: 0.35, distanceExponent: 1.6, thickness: 1, scale: 1 });
  composer.addPass(stage);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.55, 0.5, 1.25);
  composer.addPass(bloom);
  const gradePass = new ShaderPass(gradeShader());
  setGrade(gradePass, view.mood);
  composer.addPass(gradePass);
  composer.addPass(new OutputPass());
  const smaa = new SMAAPass(size.x, size.y);
  composer.addPass(smaa);
  const dispose = composer.dispose.bind(composer);
  composer.dispose = () => { dispose(); stage.dispose(); };
  return { composer, ao, bokeh, bloom, gradePass, smaa };
}

/** Draw one frame with every pass on, so each one's shaders are compiled before the match is shown. */
export function warmUp({ composer, ao, bokeh }) {
  const all = [...composer.passes, ao, bokeh];
  const was = all.map((p) => p.enabled);
  all.forEach((p) => { p.enabled = true; });
  composer.render(0);
  all.forEach((p, i) => { p.enabled = was[i]; });
}
