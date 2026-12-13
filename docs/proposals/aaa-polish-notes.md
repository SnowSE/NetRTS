# AAA polish: where it stands

Work on the "what keeps this from looking and acting like a AAA game" list was paused on 2026-12-12
part-way through. This is what shipped, what is in the tree but unfinished, and what was never started.

## Shipped and checked in a browser

- **Formations** (`3d/formation.js`): a tile's units spread into a crowd, off cliffs and buildings.
- **Unit animation**: knees, elbows and a shoulder twist (`POSE` in `3d/material.js`); four different
  deaths, bodies that lie 4.6 s (`3d/unitframe.js`); baked crease shading on unit models.
- **Far units on the graphics card** (`3d/crowd.js`): beyond about 44 units from the camera, bodies are
  walked along their paths by the vertex shader. Looks the same as the near path at the same camera.
- **Buildings**: damage states, collapse, debris, ruins (`3d/buildingframe.js`, `3d/debris.js`).
- **Effects**: churning smoke, flames, embers, explosions with a shock ring (`3d/particles.js`, `3d/effects.js`).
- **Surfaces and world**: painted ground and cliff rock (`3d/surface.js`), baked shading (`3d/shade.js`),
  a lake (`3d/water.js`), more scenery that sways (`3d/scenery.js`), worn base yards, wildflowers.
- **Match page**: 3D minimap, replay-bar marks with `[` `]` and a link to a moment (`?t=<tick>`), score
  and army graphs, an end screen over the page, an intro card, 3D on capable phones.
- **Loading**: replay chunks are fetched and cut in a worker (`framechunks.js`); `modulepreload` from the
  server's import graph (`ModuleGraph.cs`), 16 request waves down to 4.
- **Lighting, as far as it got**: a pool of small lights for fires and blasts (`3d/lights.js`), dusk and
  night moods, one-pass anti-aliasing on the Low rungs, shadows refreshed less often on Low.

## In the tree but unfinished or unmeasured

Every frame-time number taken during this work came from a machine at load 20+ (six browsers at once).
None of them should be trusted; measure again on a quiet machine before tuning anything.

- **Lighting track was stopped mid-way.** It had not reported. Not done: the ambient occlusion rework
  (it was about to rewrite `3d/post.js`: one small blur, tone mapping folded into the grade pass), cascaded
  or cached-static shadows, and any measurement of what the light pool, the night mood or the Low
  anti-aliasing cost. Nobody has reviewed the dusk and night moods beyond one screenshot each; the lake
  has not been looked at after dark.
- **Crowd path cost.** On the loaded machine at 2,950 units: a frame's CPU about 9 ms with it, 17 ms
  without, and about 4 ms more per tick for the upload. Rings and icons of far units are still placed on
  the CPU each frame; moving them to the same shader path is the next step if the loop still shows.
  Far units throw no sparks or arrows and make no sword sounds.
- **Formation cost.** About 1 ms a tick at 750 units in node under load; the tick-path measurement saw
  3.2 ms in the browser, the largest part of `setState`. Units with no company now skip the later passes;
  whether that helped could not be told from the noise.
- **Effects cost** was never measured on the GPU. In one capture all debris vanished mid-collapse; it
  did not recur in three runs and no cause was found.
- **`applyDetail`** (`3d/view.js`) showed 11.4 ms inside the render loop in one live run with quality on
  Auto: check the pace governor isn't re-running it.
- **First build of a match in 3D**: `Terrain` takes about 2.7 s of main thread (grass 1.2, ground 1.0)
  and `View3D` 1.4 s. That, and 490 KB of script, is what a first visit waits for now.
- **CSS2D labels** repaint the document every frame units move (about 1.5 ms).
- **Graphs for a late joiner** of a live match start when they joined; a replay's graph fills in by
  reading ahead (about 26 s for a 16-player replay on the loaded machine). A per-tick score series in
  the replay manifest would fix both (a server change, not made).
- **Phones**: 3D on a phone was only checked with a faked GPU name in a phone-sized window.
- Team spawn and death rings bloom into bright discs on High. No collapse sound. Stones and brush on
  the field are not dimmed by fog of war. On the 64x64 map the Snow "S" is part-buried for a stretch.

## Not started

- Animation from rigged models (needs authored art; the joints above are procedural).
- Delta frames and a worker for the live stream: measured and judged not worth it (parsing a live frame
  is 0.4 ms; everything after it walks the whole state).
- A bundler: judged not needed after `modulepreload`.
- Listening to the audio.

## Tools

The capture and measurement scripts lived in a scratch directory and are gone after a reboot. The
recipe for a real-GPU headless Chrome is in the project memory ("3D perf profiling").
