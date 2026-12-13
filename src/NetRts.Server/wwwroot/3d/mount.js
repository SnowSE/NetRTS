// Starting the 3D view on a page (the spectator's 3D mode, the Block Bot cockpit). three.js is big, so
// view.js and audio.js load only when a page asks for them; this module itself imports neither.
import { SNOW } from '../lore.js';
import { preloadModules } from '../preload.js';
import { weakDevice, capablePhone } from './pace.js';

const load = () => {
  preloadModules(import.meta.url, './view.js', './audio.js');
  return Promise.all([import('./view.js'), import('./audio.js')]);
};

/** Fetches the 3D view's code ahead of time (while the reader watches in 2D, say). */
export function preload3d() { load().catch(() => {}); }

let suits = null;
/**
 * Whether a page should open in 3D before its viewer has chosen: WebGL 2 starts on a real graphics card,
 * the computer isn't guessed weak (or is a phone with a flagship's chip: pace.js capablePhone, which then
 * starts on Low), and the browser isn't saving data. Looked at once; costs no download.
 */
export function suits3d() {
  if (suits != null) return suits;
  suits = false;
  if (navigator.connection?.saveData) return suits;
  try {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!gl) return suits;
    suits = !weakDevice(gl) || capablePhone(gl);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch { /* no WebGL here */ }
  return suits;
}

/**
 * A View3D (with its sound) filling box. names: () => Map(slot -> name). Other options go to View3D, and
 * onReady (called once the valley is built) is set on it. scope: a mountScope; if the page has gone by the
 * time the code has loaded, nothing is made and the promise never settles (see mountScope.wait). Throws
 * when the code can't load or WebGL can't start.
 *
 * Returns { view3d, audio, dispose }; dispose stops the sound and destroys the view.
 */
export async function mount3d(box, { names, scope = null, onReady = null, ...opts } = {}) {
  const [{ View3D }, { GameAudio }] = await (scope ? scope.wait(load()) : load());
  const audio = new GameAudio();
  let view3d;
  try {
    view3d = new View3D(box, { badger: SNOW, names, audio, ...opts });
  } catch (e) {
    audio.dispose?.();
    throw e;
  }
  box.view3d = view3d;   // handy from the dev tools console
  if (onReady) view3d.onReady = onReady;
  let disposed = false;
  return {
    view3d,
    audio,
    dispose() {
      if (disposed) return;
      disposed = true;
      audio.setActive(false);
      audio.dispose?.();
      view3d.destroy();
      if (box.view3d === view3d) delete box.view3d;
    },
  };
}
