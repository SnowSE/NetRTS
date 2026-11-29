// 3D match view: the post-processing chain. The scene renders into a half-float target; then ambient
// occlusion, depth of field (the director's shots), bloom, the color grade, tone mapping and
// anti-aliasing. Every pass is built at every level of detail and switched on or off by the rung the view
// stands on (pace.js), so changing rungs never compiles anything: warmUp compiles them all at load.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { gradeShader, setGrade } from './atmosphere.js';

/** A share of a size, at least one pixel. */
const part = (n, share) => Math.max(1, Math.ceil(n * share));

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
  composer.addPass(new RenderPass(scene, camera));
  const ao = new GTAOPass(scene, camera, part(size.x, 0.5), part(size.y, 0.5));
  ao.share = 0.5;
  const setAo = ao.setSize.bind(ao);
  ao.setSize = (w, h) => setAo(part(w, ao.share), part(h, ao.share));   // it sizes only its own buffers; the blend reads them smoothly
  ao.output = GTAOPass.OUTPUT.Default;
  ao.blendIntensity = 0.85;
  ao.updateGtaoMaterial({ radius: 0.35, distanceExponent: 1.6, thickness: 1, scale: 1 });
  composer.addPass(ao);
  // Depth of field (view.readability turns it on for the director): the blur keeps the screen's full size
  // and aspect, the depth it reads is coarse (nearest-sampled, so edges stay clean).
  const bokeh = new BokehPass(scene, camera, { focus: 10, aperture: 0.00035, maxblur: 0.007 });
  const setBokeh = bokeh.setSize.bind(bokeh);
  bokeh.setSize = (w, h) => { setBokeh(w, h); bokeh.renderTargetDepth.setSize(part(w, 0.5), part(h, 0.5)); };
  bokeh.enabled = false;
  composer.addPass(bokeh);
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.55, 0.5, 1.25);
  composer.addPass(bloom);
  const gradePass = new ShaderPass(gradeShader());
  setGrade(gradePass, view.mood);
  composer.addPass(gradePass);
  composer.addPass(new OutputPass());
  const smaa = new SMAAPass(size.x, size.y);
  composer.addPass(smaa);
  return { composer, ao, bokeh, bloom, gradePass, smaa };
}

/** Draw one frame with every pass on, so each one's shaders are compiled before the match is shown. */
export function warmUp(composer) {
  const was = composer.passes.map((p) => p.enabled);
  composer.passes.forEach((p) => { p.enabled = true; });
  composer.render(0);
  composer.passes.forEach((p, i) => { p.enabled = was[i]; });
}
