# NetRts Development Guidelines

Auto-generated from all feature plans. Last updated: 2025-12-10

## Active Technologies

- C# 12 with .NET 10 (LTS) (001-rts-game-engine)

## Project Structure

```text
src/
tests/
```

## Commands

# Add commands for C# 12 with .NET 10 (LTS)

## Code Style

C# 12 with .NET 10 (LTS): Follow standard conventions

## Recent Changes

- 001-rts-game-engine: Added C# 12 with .NET 10 (LTS)

<!-- MANUAL ADDITIONS START -->
## NetRts specifics

RTS game for bot programming competitions: bots play over REST, the server ticks the simulation.

```bash
dotnet build                                   # warnings are errors
dotnet test                                    # Microsoft.Testing.Platform (see global.json)
dotnet test --project tests/NetRts.Engine.Tests
dotnet run --project src/NetRts.Server         # http://localhost:5080 (SQLite), /scalar for API docs
dotnet run --project src/NetRts.AppHost        # Aspire + PostgreSQL (needs Docker)
dotnet run --project src/NetRts.BotRunner -- --server http://localhost:5080 --name x --strategy rusher --vs sitter
```

- `src/NetRts.Engine` — deterministic simulation (`GameSimulation` partials: core, Commands, Tick, Views, Testing), `GameRules`, `MapGenerator`, `Pathfinder`. No clocks, `System.Random` or unordered iteration; the replay test checks determinism.
- `src/NetRts.Protocol` — JSON DTOs shared with bots. Add fields; don't rename them.
- `src/NetRts.Server` — ASP.NET Core minimal APIs; `Matches/MatchHost` wraps one simulation behind a lock.
- `src/NetRts.Bots` — `NetRtsClient`, `BotLoop`, `PlanBot` + house bot plans, `Formics/` (the hardest house bot, its own code; `FormicsTuning` holds its numbers), and `Blocks/` (Block Bot: rule programs the server plays for a player). Both server-played bots stand on `BotView` (one tick's queries), `BotMemory` (what a bot keeps between ticks), `BotTurn` (one tick's budget, reserved units and commands; `TryTrain`/`TryBuild`/`TryResearch`/`Order` return an `Attempt`). `BotCharacterizationTests` hash every command the house bots and Block Bot send: a refactor must leave the hashes alone.
- `docs/bot-guide.md` is the player-facing rules/API doc — keep it in sync with `GameRules` and the endpoints. `docs/requirements-coverage.md` maps the spec to code.
- `src/NetRts.Server/Achievements` — the 85 achievements (`AchievementCatalog`; ids are stored, never change one) and their evaluation; `Recaps` — nightly ladder snapshots and the recap brief.
- `recap/` — the nightly recap video job (Node: Azure OpenAI gpt-5.5 + Azure Speech in Foundry, Playwright + ffmpeg); `deploy/recap/setup.sh` + `main.bicep` create its Azure resources.
- `src/NetRts.AppHost` — Aspire: local dev and the Azure deployment (private network, see `docs/deploying.md`).

### Sources of truth (one owner per idea)

Before adding a list, name table, constant or helper, find its owner here and use it; if the other language needs it too, serve it from an endpoint or add a test that compares the two copies.

| Idea | Owner | Other side |
|---|---|---|
| Game balance (costs, stats, prerequisites) | `GameRules` | pages read `GET /api/v1/rules` |
| Snow College names (Housing, grubs, Snow Mobile, ...) | `wwwroot/lore.js` | `NetRts.Bots/SnowLore.cs`, kept equal by `SnowLoreTests` |
| Block Bot words, choices, limits, defaults | `BlockProgramValidator` (`Vocabulary`) | pages read `GET /api/v1/blocks/vocabulary` |
| Who plays a seat | `Seat` (`IsHouseBot`, `IsBlockBot`, `IsOwnCode`) | `players[]` in the match summary; `match_players` |
| Live match stream (SSE, backoff, gone, end) | `wwwroot/matchfeed.js` `openMatchFeed` | |
| A tick's spectator frame (serialized and gzipped once, the same bytes to every watcher) | `Matches/SpectatorFrames.cs` | `MatchHost.GetSpectatorFrame`; `matchfeed.js` asks for `fog` only when a page needs it |
| 3D view on a page | `wwwroot/3d/mount.js` `mount3d` | |
| Whether a computer is too weak to open in 3D | `wwwroot/3d/pace.js` `weakDevice` | `mount.js` `suits3d`, the view's first rung |
| Every unit, every frame (pose, culling, the unit record) | `wwwroot/3d/unitframe.js` | `view.js` calls `updateUnits`; where the director looks is `3d/director.js`; the limbs' joints are `POSE` in `3d/material.js` |
| Where a unit stands (a tile's units spread into a crowd, off cliffs and buildings) | `wwwroot/3d/formation.js` `Formation.place` | `view.js` `setState`, once a tick |
| Units far from the camera (their paths go to the graphics card once a tick; the vertex shader walks them) | `wwwroot/3d/crowd.js` `Crowd` | the shader half is the `crowd` option of `entityMaterial` in `3d/material.js`; their rings and icons ride the same values (`crowdMaterial` in `3d/unitmarks.js` and `3d/icons.js`); `unitframe.js` skips them |
| Buildings, frame by frame (rising, damage, collapse, ruins) and siege shots | `wwwroot/3d/buildingframe.js` | a site (the walls' pace, scaffold, hoist, topping out) is `3d/site.js`; debris is `3d/debris.js`; the damaged look is `SAG` and the hurt code in `3d/material.js`, the courses walls are laid in `COURSES` there |
| The instanced mesh units and buildings are drawn with, and what its per-instance values carry | `wwwroot/3d/instances.js` `Instances` | the entity shader is at WebGL's sixteen attributes: pack values, don't add one |
| Music that follows the fight (intensity from the tick's state, three layers, the Command Center sting, the final chord) | `wwwroot/3d/music.js` `Music` | plays into `audio.js`'s music bus on its context; the `score` audio setting, which silences the looped soundtrack while on; `view.js` calls `music.tick` |
| Smoke, fire, sparks (the particle pool and its sprites) | `wwwroot/3d/particles.js` | `3d/effects.js` composes them into explosions, hits and fires |
| The ground's surface (grass, earth and rock pictures, the ground shader) | `wwwroot/3d/surface.js` | `3d/terrain.js` builds the mesh; marks on it are `3d/groundmarks.js` |
| Shade baked into a model's colors | `wwwroot/3d/shade.js` `bakeShade` | buildings, scenery, landmarks; units through `unitShade` in `3d/models.js` |
| What a match leaves on the ground: worn paths and burned ground (a texture the ground and grass read), and scars that stay (craters, fallen buildings' footprints, where units died) | `wwwroot/3d/groundmarks.js` `GroundMarks` | the scars are decals in one instanced draw with a fixed budget, `3d/scars.js`; `effects.js` makes them (`scorch`, `collapse`, `death`) |
| Trees, rocks and brush around and on the field; the lake | `wwwroot/3d/scenery.js`, `wwwroot/3d/water.js` | |
| Sun, sky and time of day (`MOODS`; `DAY`, the match's own day, `dayLook`) | `wwwroot/3d/atmosphere.js` | lights that fires and blasts cast are `3d/lights.js` |
| The match page's minimap, replay-bar marks, graphs, end screen and intro | `wwwroot/matchminimap.js`, `matchreplaybar.js` + `matchmoments.js`, `matchseries.js` + `matchgraph.js`, `matchend.js` + `matchstory.js`, `matchintro.js` | `spectate.js` mounts them; their styles are `match.css` |
| A page's own stylesheet (added once, awaited before the page shows) | `wwwroot/util.js` `pageStyles` | the match page, Block Bot's canvas, Stats, the Pick-up Game |
| Clock, progress bar, building details | `wwwroot/matchui.js` | |
| The match page's Sound panel (volumes, music that follows the fight, captions) | `wwwroot/matchsound.js` `soundPanel` | the settings themselves are `3d/audio.js` |
| The play of the game (a replay's biggest moment once more before the end screen) | `wwwroot/matchhighlight.js` | which moment: `playOf`, from `matchmoments.js`; `spectate.js` `showHighlight` starts it |
| One-click clips (the last seconds of the 3D view as a video; two recorders a step apart; C) | `wwwroot/matchclip.js` `matchClip` | the picture comes from `View3D.afterFrame`; `spectate.js` mounts it |
| Small touches for whoever looks closely (sleeping workers, parking tickets, hats, flies, the mammoth, the turkeys) | `wwwroot/3d/whimsy.js` `updateWhimsy` | the things it puts down are `3d/props.js`; a worker's sitting and lying is `rest` in `3d/unitframe.js` |
| Guard tower fire, and the range square for the tower under the cursor | `wwwroot/3d/towers.js` | which shots, and the reach: `wwwroot/towershots.js` |
| Broadcast mode for a projector (name cards, who's-winning bar, clock, captions as lower thirds; B or `?broadcast=1`) | `wwwroot/matchbroadcast.js` `matchBroadcast` | `spectate.js` mounts it; styles are `.is-broadcast` in `match.css` |
| Block Bot rule editing (sessions, saving, limits, moves, undo/redo) | `wwwroot/blocks/editor-core.js` `EditorCore` | the styles extend it: cards `rule-editor.js`, drag-and-drop `block-editor.js`, and the cockpit's phone Rules tab `phone-editor.js`, picked in `editors.js` |
| Block Bot block words, inputs and choices | `wwwroot/blocks/editor-parts.js` | both editor styles draw from it |
| A rule in plain English (titles, "when" lines, icons, art) | `wwwroot/blocks/rule-words.js` | the phone Rules list, its rule sheet (`phone-sheet.js`) and the result screen |
| The cockpit on a phone (match bar, Watch/Rules tabs, rule line, switch dock) | `wwwroot/blocks/cockpit-tabs.js` `phoneTabs` | `cockpit.js` fills it; sheets and the Undo snackbar come from `wwwroot/sheets.js`; its CSS is `wwwroot/blocks/phone.css` |
| A strategy as code (the edit page's Python / C# download) | rules: `wwwroot/blocks/python.js`, `csharp.js`; bots: `wwwroot/blocks/export/*.txt` | `BlockExportTests`: every block kind has code, every call is on the bot, the bots parse/build |
| Page lifetime (timers, listeners, late replies; `every` for a poll, which rests while the tab is hidden) | `util.js` `mountScope` | |
| The site's file addresses and how long a browser keeps them (`/v/{version}/`) | `VersionedAssets.cs` | `index.html` names its files plainly; the server puts them under the version |
| What a module imports, so its files are fetched side by side (`modulepreload`) | `ModuleGraph.cs` reads it from the files; `VersionedAssets` puts it in the page | `wwwroot/preload.js` `preloadModules`, called just before an `import()` of a deep page (`app.js`, `3d/mount.js`); `ModuleGraphTests` |
| A match's score and army over time (every 5 ticks, in the replay manifest and at `/series` while it runs) | `Matches/ReplayFrames.cs` `ReplayFrameRecorder.Series` | `wwwroot/matchseries.js` `fill`; `matchstory.js` asks for it; old matches fall back to reading ahead |
| What fog of war does to a color | `wwwroot/3d/surface.js` `UNDER_FOG` | the ground, `3d/grass.js`, `3d/scenery.js` |
| A finished match's recorded frames (fetched and cut into lines in a worker, parsed one at a time) | `wwwroot/framechunks.js` `loadFrames` | the replay (`spectate.js`) and its graphs (`matchseries.js`) |
| Bottom sheets and toast on a phone | `wwwroot/sheets.js` `createSheets` (styles in `styles.css`, colors from `--sh-*`) | the Pick-up Game, Block Bot's phone editor |
| Browser storage | `wwwroot/storage.js` (API keys in sessionStorage unless the player opts in) | |
| Player names, ranking, `fmt`, `downloadJson`, `botLabel` | `wwwroot/util.js` | |

### Keeping it from turning into mud

- `DuplicationTests` fails when ten meaningful lines appear twice anywhere in `src`. Fix it by extracting what both places call, never by widening the window or adding an exception.
- The second feature that needs a piece (a stream, a 3D mount, a card) pulls it into a shared module and moves the first user onto it in the same change.
- New JS modules stay under about 800 lines; split along their seams (see `wwwroot/blocks/`). `3d/view.js`, `mapview.js` and `spectate.js` are already over: don't grow them, take pieces out when you touch them.
- New pages load with `import()` from `app.js` (`mountLazy`, as Block Bot does) instead of a static import every visitor parses, and every async callback in a page runs inside its `mountScope`.
<!-- MANUAL ADDITIONS END -->
