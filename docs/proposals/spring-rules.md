# Plan: spring-semester rule changes (cell occupancy, mining slots, trebuchet blast)

Status: **built, being tuned** (interview started 2026-11-02; rounds 3 and 4 decided 2026-11-26; student feedback round 6, 2026-12-02). Target: spring semester 2027.

> Built on branch `spring-rules`; prod runs the `spring-draft` rule set when a match opts in (`"rules": "spring-draft"`). The
> separate test server (netrts-spring) was removed on 2026-12-02.
> Tune with `netrts-sim` (see `src/NetRts.Sim`).
> Images explaining the changes to students: [`docs/spring-rules/`](../spring-rules/README.md).

## Where things stand today

- Units never block each other: any number can stand on one tile. Only rock, buildings and deposits block
  (`GameSimulation.Passable`, `GameSimulation.cs:292`).
- New units take the nearest empty tile, and stack when none is near (`FindFreeTileNear`, `GameSimulation.cs:322`).
- A grub node is a single-tile `DepositEntity`; any number of workers can mine it. A worker whose node runs dry
  moves on to the nearest other deposit (`UpdateGatherer`).
- Trebuchet shells land `ShotTicks` later and hit every enemy on the target tile only.
- `GameRules` is static constants; `GET /api/v1/rules` notes say "Units may share tiles" (`GameRules.cs:164`),
  which has been public since launch. (Left alone for now; see open question G.)

## Decisions so far

1. **Occupancy, in whole numbers out of 9 per cell.** Worker 2, Soldier 1, Archer 1, Scout 2, Trebuchet 9.
   So a cell holds at most 4 workers, 9 soldiers/archers, 4 scouts or 1 trebuchet. Types mix freely
   (e.g. 2 workers + 5 soldiers).
2. **Both players share a cell's capacity.**
3. **Units pass through each other.** Occupancy only matters for units that have stopped: idle, mining or
   building (attacking: open question A).
4. **First in keeps the cell.** A newcomer that doesn't fit goes to the nearest cell it can reach that has room.
   Units already in a cell never move, so bumps can't chain.
5. **Ties: zipper merge.** Units from different players stopping on the same cell in the same tick alternate by
   player, in an order derived from the match seed. Same rule for contested grub nodes.
6. **Mining: 2 workers per grub node, 2 more queued.** The first two to arrive mine; the next two wait in line.
   Later arrivals look for another node within their vision and apply the same rules there. A worker leaving to
   deliver frees its slot at once (the next in line takes it); on return it queues like a newcomer.
7. **Spawning:** new units are bumped outward from the building as far as occupancy requires.
8. **Trebuchet blast radius:** 100% damage on the target cell, 50% on the 8 adjacent cells.
9. **Economy changes are intended.** Rebalance with simulations (gather rate, carry, node layout near starts,
   trebuchet numbers).
10. **Spectator badges, now (independent of the rules):** one icon per unit type (per player) in a cell, with a
    count badge (threshold: open question H).

## Round 3 decisions (2026-11-26)

Driven by prod data (52 rated matches + practice matches with 2+ student bots, Oct 9 - Nov 26, 644
player-games): half of rated matches hit the tick limit and economy (all ore ever banked) decides a third of
those; guard towers made 22% of all kills (3,064 towers vs 1,602 barracks); 11% of players ever built a
trebuchet; Fortify 2.5% and Armor3 <1% of players; the median student in long games exhausts all 9 home
patches.

11. **Guard tower:** attack cooldown 1 -> 3 and a higher cost (amount from simulations). New upgrade cuts the
    cooldown to 2.
12. **Spoils:** destroying an enemy building pays the killer a fraction of its cost in grubs. Start at 50%;
    pick the number from simulations (must not snowball the leader or end games too early).
13. **Trebuchet:** cheaper siege path: drop or halve Siege Engineering (simulations decide).
14. **Fortify:** make it worth buying (bigger armor per tier and/or tower bonus; simulations decide).
15. **Extra headquarters:** each one costs more by how many you own (finished or under construction):
    counting finished ones and sites already started. Changed 2026-11-26 from a flat +25% of the base
    (400, 500, 600, 700) to compounding: each costs 25% more than the one before, cost = base x 1.25^owned,
    rounded down: 400, 500, 625, 781, 976. Integer math: base x 125^owned / 100^owned.
16. **Grub regrowth:** a patch never holds more than it started with. Below that it regrows at a rate
    proportional to what it holds now (small patches crawl, nearly full ones recover fast), capped at the
    starting amount. A patch mined to 0 never comes back, so it can still be removed at 0 as today. Integer
    math: per-patch remainder carried tick to tick (parts per million). Rate tuned so regrowth stays a small
    share of income (first guess: a few percent of the map's ore over a match).
17. **Mining limit is per edge, not per patch (replaces decision 6):** at most 2 miners mine from each tile
    next to a patch. Recommended: the limit belongs to the tile, shared by every patch it touches, so it agrees
    with cell occupancy (4 workers per cell). Overflow (user, 2026-11-26): a cell still holds only 4 workers,
    so 2 mine and up to 2 wait in the same cell; anyone else is bumped to the nearest cell with room (normal
    occupancy rule). A bumped worker whose new cell isn't next to a patch with a free mining spot searches its
    vision (5) for a patch with a free spot and goes there; none, it goes idle (answers open question D). A
    worker leaving to deliver gives up its spot at once and the next one steps up; on return it is a
    newcomer. Harvest rate (gather per tick, carry) may change if the simulations say so.
18. **Farms are farmed:** a Farm (API `Farm`, Snow College name on the site) is a building that holds a set
    number of grubs; workers stand next to it and gather from it like a patch (same per-edge limit). It runs
    out, and an empty farm has to be replanted (paying again) before it yields more. Proposed API: an empty
    farm stays standing; a worker sent to Gather it replants it if the player can pay, so no new command type.
    Destroying one pays spoils like any building. Replaces the compost booster (confirm with user). Cost, size,
    gather rate and replant cost from simulations: a farm must be worth less per worker than a fresh patch,
    and worth it once home patches run dry.
19. **Scoring at the tick limit** (decided 2026-11-26, `ScoreNetWorth` in the spring draft): score = destruction + survival +
    grubs in the bank (what you destroyed plus what you own), with grubs ever gathered only as the tiebreak.
    Economy counts every grub twice once it is spent (gathered, then again as the unit or building it bought),
    so a bot that digs and sits wins on the clock; 15 of 46 tick-limit games in prod flip without it.

## Round 4 decisions (2026-11-26)

20. **Any unit in a cell takes up space** (answers A): idle, digging, building, shooting or waiting. Built as:
    a unit that is standing still holds its share; units walking through hold none until they stop.
21. **Builders count like any worker** (answers B): 2 points, so 4 can stand in a cell.
22. **Ties take turns like dealing cards** (answers C): when units from several players stop in one cell
    on the same tick and don't all fit, they go in one per player in player order (lowest id first within a
    player), starting from the player whose turn it is; each such collision moves the starting player one
    further round the table (a match-wide counter, not per cell).
23. **Rollout** (answers G): opt in for the rest of fall 2026 (the match setting `rules`, the rules picker
    on the exhibition and host forms); after the next regular season match the server default switches
    (`NetRts:Rules=spring-draft`) and classic becomes the opt-out.
24. **No badges** (answers H): spectators just see more units, more spread out.

## Round 5 (2026-11-27)

25. **Marching armies spread out** (replaces decision 3 and 20's "walking units hold none"): every unit, walking or
    standing, holds its share of the cell it ends each tick in. A walker that ends a tick in a full cell is
    bumped to the nearest cell with room, toward where it's going, and keeps its route when it can. Found in a
    16-Formics prod test, where armies of 20-29 soldiers marched in one cell.

## Round 6 (2026-12-02): student feedback

Students voted on the draft in Discord. Up: cell room, farms, splash, spoils, Fortify. Asked: what is the
goal? (Answer: even out strategies, so no one thing dominates.) Against: the HQ price rise (narrows
strategies), regrowth (farms already do that job), and slowing the tower (a big army already walks through
towers). New ideas: unit counters, keeping unlimited stacking so splash can punish a blob, a second
currency for farms, farms as a way to turtle.

Prod replays (140 matches with 2+ student bots, re-simulated; 132 reproduce exactly) answer the tower
question: towers made 26% of all kills, and 66% of their victims were attacking (52% soldiers, 19%
workers); 61% of the towers destroyed fell to 16 or more enemies within 6 tiles, after about 6 kills each.
Towers aren't farming lone workers; they trade well against everything and lose to crowds.

26. **No HQ price rise** (`extraCommandCenterCostPercent` 0): the simulations showed it barely changed
    anything (0.7 to 0.5 extra HQs a game). The mechanic stays in the engine as an option.
27. **No regrowth** (`regrowPartsPerMillion` 0): farms are the visible, chosen answer to dry patches.
28. **Bell Tower shots splash** (`towerSplashPercent` 50): every other enemy unit within 1 tile of the
    target takes half the damage (before armor). Keeps cooldown 3 and cost 150: weaker against a trickle,
    stronger against a crowd. Cell room caps a 3x3 at 81 soldiers, so packing is still a risk, as students
    asked, without one shell or shot deciding a fight.
29. **Counters** (`counters`, +50% before armor): Soldier > Scout, Scout > Archer, Scout > Trebuchet
    (inside its minimum range), Archer > Soldier. Students are asked to argue the graph.
30. **No second currency**: farms trade grubs now for grubs later; a currency would change every bot's state
    and commands for one building.
31. **Economist farms**: the Economist house bot keeps up to 4 farms once the patches near home drop under
    1,500 grubs (`PlanBot.Farms`), and every plan bot and Block Bot digs its own farms and replants them.

## Open questions (round 2)

Recommendations in italics.

- **A. Attacking units:** does a unit attacking from a standstill occupy space like an idle one? *Yes; units
  chasing a target don't, until they stop. Otherwise a blob of firing archers ignores the limit and feeds the
  trebuchet blast.*
- **B. Builders:** around a building site, is it 2 workers per cell (as said in the interview) or the normal
  occupancy (4)? *Normal occupancy, so there is one rule.*
- **C. Zipper order:** within one player, lowest unit id first? Is the player order drawn once per match or per
  tick? *Lowest id first; player order redrawn each tick from the seed, so nobody wins every tie all match.*
- **D. Mining queue:** queue of 2, then look for another node within the worker's vision (5)? Do queued workers
  occupy cells around the node? No node in vision: idle? *Yes to all, and show "waiting" in state.*
- **E. Trebuchet blast:** friendly fire? Buildings hit? Halve before armor or after? *No friendly fire; buildings
  hit; halve before armor.*
- **F. API shape:** the interview floated `/api/v2` so v1 keeps working. A match can only run one rule set, so the
  rules have to be a **per-match setting**; commands don't change and new information is additive fields.
  *Keep `/api/v1`, add fields, make rules a match setting. A v1 bot can still play a new-rules match.*
- **G. Rollout:** admins (and hosts) pick the rules when creating a match? What date does the default switch?
  When does the "Units may share tiles" note come out of `/rules`?
- **H. Badges:** threshold 2+ (two units shouldn't look like one)? Both the 2D map and the 3D view?

## Design sketch

**Occupancy.** Each cell has 9 points. A stopped unit holds its type's points in its cell. Per tick, after
movement: collect units that stopped this tick, group by cell, order each group by the zipper rule, admit while
they fit, and send the rest to the nearest reachable cell with room (BFS over passable cells, fixed neighbour
order, so it stays deterministic). No floating point.

**Rule sets.** `GameRules` becomes a rule set chosen per match (e.g. `Classic`, `Spring2027`), carried in match
settings, the stored match record and replays; `GameRules.Version` per rule set. Old matches replay under the rules
they were played with.

**Mining.** Per node: up to 2 miners plus a queue of 2, kept in arrival order (zipper for ties). A delivering
worker leaves the node; the queue head moves up. Overflow workers search for nodes within vision whose miners and
queue aren't full.

**Trebuchet.** Shell resolution hits the target cell at 100% and the 8 neighbours at 50% (per decision E).

**Spawning.** Reuse the occupancy placement, starting from the building's edge.

**API (additive).**
- `rules`: each unit type's `occupancy`, `cellCapacity` (9), `minersPerNode` (2), `queuePerNode` (2),
  trebuchet `splash`.
- `state`: per deposit, `miners` and `queued`; per worker, a `waiting` status.
- Match summary/settings: the rule set.

## Work plan

0. **Badges (now):** count badges per unit type per cell in the 2D map and 3D view.
1. **Rule sets:** make `GameRules` per match; plumb through create match, league, hosted, exhibitions, recording,
   replays; keep `Classic` byte-for-byte (the determinism/replay test must still pass).
2. **Occupancy engine:** arrival resolution, zipper, bump placement, spawn placement; tests for each, including
   cross-player ties and walls.
3. **Mining slots and queue**, overflow search within vision.
4. **Trebuchet blast radius.**
5. **API fields and docs** (`rules`, `state`, bot guide, OpenAPI), only for the new rule set.
6. **House bots** (`PlanBot` plans) and sample bots (Python, C#), tutorial, Colab notebook: play well under the new
   rules.
7. **Balance:** run house-bot vs house-bot simulations under both rule sets; tune gather rate, carry capacity, node
   layout near starts and trebuchet numbers until early-game income and match length look right.
8. **Rollout:** new rules as an option for preseason/hosted matches first; switch the default on the agreed date;
   then remove the "Units may share tiles" note for the new rule set.

## Risks

- Economy drop for every existing bot; students' bots that send all workers to one node lose income until they
  adapt (intended, but announce it).
- Determinism: ordering bugs in the zipper or BFS would break replays; cover with the replay test under both rule
  sets.
- Performance: occupancy bookkeeping per tick on 16-player maps; keep per-cell totals in an array, not LINQ scans.
- Achievements tied to trebuchet kills or stacking may need new thresholds.

## Simulation results (2026-11-26, branch `spring-rules`, `netrts-sim`)

4-player mirror matches (one house bot x4), 48 games per cell. Mixed line-ups are useless: Formics wins every
game under every variant. Formics game lengths are bimodal (~700 or ~1,300 ticks): compare means, not medians.

- Tower cooldown 3: tower kill share 12% -> 4-5% (Economist, Balanced), tick-limit games 8-17% -> 0%. Cost 150 fine.
- Spoils 50%: 350-640 grubs per player per game; leader at tick 300 wins no more often than classic. Keep 50%.
- HQ +25%: Formics builds slightly fewer extra HQs (0.7 -> 0.5); otherwise no change.
- Regrowth: mean Formics length 1,064 (classic), 1,024 (200 ppm), 890 (500 ppm). 200 ppm is mild; 500 shortens games.
- Siege discount (rusher mirror): trebuchets 12.8 -> 14.0 per game. Rusher already beelines siege, so this can't
  show whether students would start building them.
- Whole draft (spring): mean Formics length 893, no tick-limit games, no extra snowballing.
- Untested: Fortify and RapidFire (no house bot researches them in these games), splash (not implemented), farms,
  occupancy and per-edge mining (not implemented).
- Round 3b (RapidFire/Fortify-aware Formics, splash): Formics buys RapidFire in every spring game and Fortify1 in
  42% (vs 13% classic); spring Formics mean length 984 (was 893 before it bought them; classic 1,065). Splash 50%
  (rusher mirror, the only trebuchet user): mean 996 -> 1,204 alone, 1,112 -> 1,041 inside spring; no clear
  direction, nothing breaks.
- Test server: netrts-spring (rg-netrts-spring) ran the draft until 2026-12-02, when it was deleted; spring matches now run
  on prod by opting in.
- Round 4 (cells, digging spots, farms; 4-player mirrors, 48 games each; mean length / tick-limit games / grubs
  gathered per player):

  | variant | Formics | Economist | Balanced |
  |---|---|---|---|
  | classic | 1,065 / 0% / 17,929 | 1,248 / 17% / 10,394 | 1,332 / 8% / 9,968 |
  | cells (classic + 9-point cells) | 1,057 / 8% / 17,316 | 1,233 / 8% / 10,238 | 1,415 / 25% / 9,731 |
  | cells + 2 diggers per cell | 1,300 / 25% / 17,291 | 1,358 / 17% / 10,244 | 1,517 / 17% / 9,828 |
  | spring without cells | 915 / 0% / 21,214 | 981 / 0% / 9,888 | 1,139 / 0% / 10,018 |
  | spring without farms | 1,065 / 0% / 17,438 | 885 / 0% / 9,752 | 1,299 / 0% / 10,204 |
  | **spring (everything)** | **1,031 / 0% / 18,130** | **885 / 0% / 9,752** | **1,299 / 0% / 10,204** |

  The cell limit and the digging limit cost the house bots only 1-4% of their income (workers spread round
  the patches on their own), but on classic towers they make games longer and more of them reach the clock.
  With the rest of the spring rules (slower towers, spoils) no game reaches the clock. Formics builds 1.3
  farms a game once its home patches run low, for about 4% more grubs; farm variants (500-grub crops, 2 a
  tick, replanting at 150) are all within noise of 300 / 1 / 75, so those stay. Raising the dig rate to 3 to
  make up for the digging limit isn't needed. The leader at tick 300 wins less often under spring rules (8-42%
  vs 42-67% classic): less snowballing. Economist and Balanced never build farms, so their farm rows match.
- Round 6 (2026-12-02; no HQ price rise or regrowth, tower splash 50%, counters, farming Economist; 4-player
  mirrors, 48 games each; mean length / tick-limit games / tower kill share):

  | variant | Formics | Economist | Balanced | Rusher |
  |---|---|---|---|---|
  | classic | 1,065 / 0% / 4% | 1,248 / 17% / 12% | 1,332 / 8% / 12% | 996 / 0% / 0% |
  | **spring** | **1,277 / 17% / 5%** | **996 / 0% / 7%** | **1,204 / 0% / 4%** | **1,019 / 0% / 0%** |
  | spring, tower splash 0 | 1,172 / 0% / 2% | 952 / 0% / 5% | 1,170 / 0% / 4% | same |
  | spring, tower splash 25 | 1,288 / 17% / 2% | 906 / 0% / 5% | 1,252 / 0% / 3% | same |
  | spring, tower splash 100 | 1,411 / 25% / 13% | 1,215 / 25% / 12% | 1,437 / 8% / 6% | same |
  | spring + HQ rise + regrowth | 1,254 / 17% / 6% | 1,015 / 0% / 6% | 1,296 / 0% / 4% | 1,000 / 0% / 0% |

  Tower splash 50% gives towers back some of their share without classic's stalemates, except in Formics
  mirrors, where 8 of 48 games now reach the clock (Formics doesn't yet know shots splash, so it still
  walks its army in packed). 100% is too much. Dropping the HQ rise and regrowth changes little; without the
  HQ rise Formics builds 2.1 extra HQs a game instead of 1.1. Counters change nothing for Formics (all
  soldiers) and little for Rusher (14 vs 13 trebuchets at +100%); the house bots don't pick units by
  counters, so only students' bots will show what they do. The Economist builds 3 farms a game and digs 7%
  more than in classic. In 2-player games it already beats Balanced and Rusher every time, with or without
  farms, so these games can't say whether farms make turtling viable.
