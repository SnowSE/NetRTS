# AAA polish: where it stands

Work on the "what keeps this from looking and acting like a AAA game" list was paused on 2026-12-12
part-way through and picked up again on 2026-12-22 (branch `aaa-polish-2`). This is what shipped, what
the second pass measured and finished, and what is still open.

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

## Second pass (2026-12-22, branch `aaa-polish-2`)

### Measured on a quiet machine

Radeon 780M, headless Chrome on Vulkan, a 2544x1584 canvas, a 16-player replay with 450 to 600 units.
GPU time per pass comes from timer queries around each composer pass; frame rates read with vsync off
were bimodal and are not used.

| | Low | Medium | High |
|---|---|---|---|
| GPU ms a frame, before | 8.2 | 16 to 17 | 19 |
| GPU ms a frame, after | 8.2 | 12 to 13 | 15 to 17 |
| Holds 60 with vsync | yes (about 100 fps uncapped) | yes (it was 53 to 58 fps) | no, about 50 to 53 fps |

- Passes at Medium, before: scene 7.3 to 7.6, bloom 3.2 to 3.6, grade and tone map 1.4 to 1.6, SMAA 4.0 to
  4.5. Bloom now works at half size (2.0) and Medium uses the one-pass smoothing (1.2) in place of SMAA.
  Ambient occlusion adds about 2 ms to the scene pass on High. Night on High: 13.1 ms.
- Inside the scene pass at Medium (7.8 ms): grass 1.3, scenery 0.8, shadows 0.7 to 1.0 for the redraw
  and 0.7 for reading them, units and buildings 1.6, the ground itself about 4. The soft shadow filter
  costs 0.25 ms over the plain one and stays.
- Script: about 40% of a frame's time at 60 fps before, 36% after. `setState` 5 to 6 ms a tick, of which
  `formation.place` 1.6 to 2.1 and the crowd's upload 0.9 to 1.2. The costliest script on the page was the
  minimap reading its own size every frame (64 ms a second); it now waits for a resize.
- The crowd path made no difference to frame time at 500 units: the frame is bound by the GPU. Its value
  is at thousands of units, which this pass did not measure again.
- Effects (about 180 particles in a fight) and the light pool (lit or unlit) could not be told apart from
  the 2 ms that two runs of the same scene differ by.

### Finished

- **Lighting**: the ambient occlusion rework, tone mapping in the grade pass and the one-pass smoothing
  were already in `3d/post.js`. Dusk and night were reviewed on screen: the lake no longer glares after
  dark (`water` in `MOODS`), dusk is a little dimmer, and after dark every building's window shows (the
  pool lights six; the rest spill a warm patch on the ground, `3d/lights.js`).
- **Auto quality** sat on High at 50 fps. It now steps back when a step up costs frames (`HELD` in
  `3d/pace.js`) and holds Medium at 60. `applyDetail` was not re-running: it is called once per move of
  the governor.
- **Score and army series from the server**: `series` in the replay manifest and
  `GET /api/v1/matches/{id}/series` for a running match (`ReplayFrameRecorder`, every 5 ticks). Graphs
  and the end screen no longer read ahead; a late joiner gets the graph from tick 0. Matches recorded
  before this fall back to reading ahead.
- **Far units' rings and icons** are on the crowd's shader path: the unit loop went from 17 to 7 ms a
  second.
- **First build**: a match page is ready about 1.6 s after navigation on the quiet machine (the 2.7 s
  and 1.4 s figures were taken under load). `Terrain` is 0.9 s of that (ground 0.38, grass 0.32, scenery
  0.18), `View3D` 0.08 s, the first warm-up render 0.28 s. Labels are drawn from a group of their own
  (10 to 13 ms a second down to 7).
- **Defects**: debris, smoke, ruins and scorch marks were wiped whenever a live tick arrived late (any
  skipped tick counted as a seek); only a real seek clears them now. A collapse has a sound. Stones,
  brush, trees and grass dim under fog of war. The Snow "S" sat half on a steep bank and under the hill's
  coarse mesh; it is farther up and lies on the mesh. Low and Medium surfaces were looked at beside High:
  the same painting with less grass, nothing wrong found. Spawn and death rings on High now show a faint
  haze, not a disc; left as they are.

### Third look (2026-12-28)

A fresh look at screenshots found four things that read as unfinished, all fixed: white web panels over
the 3D view (now dark glass, `.hud-dark` on the frame in 3D), a hard hoop round every blast (a soft swell),
wildflowers drawn as squares (five petals), and building sites whose seam of light bloomed whole slabs to
white. The pale "dome" inside blast rings was the blast's own light bounded by the ring's hard edge, not
a filled disc.

### Building and falling (2026-12-28)

A site was a full-height cage with the model revealed by a level slice that jumped once a tick. Walls
are now laid a course at a time around the building (`COURSES` in `3d/material.js`), a tick's progress is
spread over the tick, and the scaffold is fitted to the building and climbs a tier ahead of the walls,
with a hoist lifting loads from stacks that shrink; finished, the scaffold is struck (`3d/site.js`).
Coming down has more beats: windows, charges round the foot, the blast, floors landing one on another
as it goes over to one side, a slanted stump that burns and drops a last wall. The minimap over the 3D
view has its own dark colors. Checked in screenshots at two ticks a second; the three new sounds
(charge, floor, scaffold) were run but, like the collapse rumble, not heard.

### Things to make a crowd say "wow" (2026-12-29 and 30)

Five went in on the 29th, built in a hurry and checked in a browser afterward; the day after paid the
hurry back.

- **A match is a day.** Dawn at tick 0, noon through the middle, golden hour, dusk, night for the last
  tenth; windows light as it darkens. `DAY` and `dayLook` in `3d/atmosphere.js`; the Light button holds
  one time of day still. Between dusk and night the light changes hands (sunset glow to moon) and used
  to go out on the way; it now dims to 40% with the sky's fill lifted, and a test walks the whole day.
- **Battle scars.** Craters, the footprints of fallen buildings and dark patches where several units
  died stay on the ground: `3d/scars.js`, 384 decals in one draw, the oldest fading as new ones come.
- **Play of the game.** A replay watched to its end in 3D shows its biggest moment once more, slowly,
  from a low circling camera (`matchhighlight.js`). The fiercest fight, else the last Command Center to
  fall, and for that one the camera now stays on the building. The key or click that skips it does
  nothing else (Space used to restart the replay as well).
- **Broadcast mode** for a projector: B, the Broadcast button, or `?broadcast=1` (`matchbroadcast.js`).
- **Music that follows the fight** (`3d/music.js`): three layers by how much fighting a tick has. Off
  unless chosen in the Sound panel, because nobody has listened to it yet.

Paid back: the Sound panel moved out of `spectate.js` (`matchsound.js`) and the tower range ring out of
`3d/view.js` (`3d/towers.js`), which leaves both files smaller than before the five went in.
`MatchShowTests` runs what these modules decide under node: the highlight's choice, the music's ear,
the day's light, the scars' budget.

Two more went in on the 30th:

- **One-click clips** (`matchclip.js`). Clip, or C, saves the last 12 to 24 seconds of the 3D view as a
  720p video with the players and the tick along the bottom: mp4 where the browser records it (Chrome
  does), else webm. Two recorders run a step apart, because a recording can't be cut afterward. Nothing
  records until Clip has been clicked once on a device. No sound in a clip yet.
- **Small touches** (`3d/whimsy.js`, drawn with `3d/props.js`), all read off the frames: a worker idle
  for 30 ticks sits and after 80 lies down and sleeps; a Snow Mobile parked for 60 gets a ticket; scouts
  of two teams that pass without fighting tip their hats; one unit in a hundred goes down with a long
  cry; whoever knocks down a Compost Heap takes its flies; a Makerspace studying after dark has a screen
  lit and a pizza box outside; coffee steams from Housing in the last hundred ticks; the Fairview mammoth
  turns its skull toward the fighting and Moroni's turkeys bolt from a blast nearby.

And later on the 30th:

- **The director sits farther back.** Follow the brawl and Broadcast framed a fight so tightly that the
  army walking up to it was off screen. The camera is now about 45% farther away at every size of fight
  (`director` in `3d/camera.js`: `near` 6.3, `far` 17, `spread` 1.75). The 2D map's follow zoom (3×) is
  as it was.
- **Units at rest** breathe and shift their weight, the body turns into a blow, and an archer's string
  arm folds at the elbow (`POSE` in `3d/material.js`). It ran on its own branch for a day. In a browser
  every shader compiles on High and Low and a worker asleep on the ground still lies flat, but the idle
  motion is under a pixel at an ordinary zoom: whether it reads as alive is for someone watching it move.

### Still open

- **The two new sounds (the long cry, the turkeys) have not been heard** either.
- **The music has not been heard by a person.** It runs, follows a fight and makes no errors; whether
  it sounds good, and whether it should be on by default, is for someone with speakers.
- **Play of the game** restores an orbit camera after fly or follow instead of the view the viewer had.
- **Scars** were checked on open ground; not specifically on steep slopes or under tall grass.

- **Cascaded or cached-static shadows: not built.** Redrawing the shadow map costs about 1 ms of GPU, and
  the map is already fitted to the shot each frame, so a cached copy of the still casters would be thrown
  away whenever the camera moves. Cascades would add passes to a frame that is bound by the GPU.
- **Near units on the GPU: not built.** With far units' marks moved, the unit loop is 7 ms a second.
- **High does not hold 60** on this integrated GPU at 2544x1584; Auto settles on Medium there.
- **First build** is still 0.9 s of noise evaluation on the main thread. Moving `Terrain` into a worker
  is the remaining step.
- **Dusk**: the rim light on the valley wall is a strong orange. Left alone; a matter of taste.
- The collapse sound was written without being heard. Far units still throw no sparks or arrows and make
  no sword sounds.
- Not possible unattended: listening to the audio, a real phone (3D on a phone has only been checked with
  a faked GPU name), animation from rigged models.

## Judged not worth doing

- Delta frames and a worker for the live stream (parsing a live frame is 0.4 ms).
- A bundler, after `modulepreload`.

## Tools

The capture and measurement scripts lived in a scratch directory and are gone after a reboot. The
recipe for a real-GPU headless Chrome is in the project memory ("3D perf profiling"). Timer queries
(`EXT_disjoint_timer_query_webgl2`, `TIME_ELAPSED` around each composer pass) are the numbers to trust.
