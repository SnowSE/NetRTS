using System.Text.Json;
using System.Text.RegularExpressions;

namespace NetRts.Server.Tests;

/// <summary>
/// What the match page puts on for a crowd, run under node: which moment the play of the game shows again,
/// how loud the music thinks a tick is, the light across a match day, the scars' budget, when an idle
/// worker lies down, and what a clip is called. The pieces that draw need a browser; what they decide doesn't.
/// </summary>
public partial class MatchShowTests
{
    private static readonly string Site = Repo.Path("src", "NetRts.Server", "wwwroot");

    /// <summary>
    /// Runs a script with load(path) to import one of the site's modules. "three" goes where the page's own
    /// import map sends it, and there is just enough of a document for lore.js to read the brand from and
    /// for a texture to be drawn on.
    /// </summary>
    private static JsonElement Node(string script)
    {
        var map = ImportMap().Match(File.ReadAllText(Path.Combine(Site, "index.html"))).Groups[1].Value;
        const string Start = """
            import { register } from 'node:module';
            const [root, map] = [process.argv[1], JSON.parse(process.argv[2]).imports];
            register('data:text/javascript,' + encodeURIComponent(`const map = ${JSON.stringify(map)}, root = ${JSON.stringify(root)};
              export function resolve(s, c, n) {
                for (const [from, to] of Object.entries(map)) {
                  if (s === from || (from.endsWith('/') && s.startsWith(from))) return { url: new URL(to + s.slice(from.length), root).href, shortCircuit: true };
                }
                return n(s, c);
              }`));
            const paper = new Proxy({}, { get: () => () => ({}), set: () => true });   // a canvas nobody looks at
            globalThis.document = { documentElement: { dataset: {} }, createElement: () => ({ getContext: () => paper }) };
            const load = (path) => import(new URL(path, root).href);

            """;
        var (exit, output) = Repo.Run("node", "--input-type=module", "-e", Start + script, new Uri(Site + Path.DirectorySeparatorChar).AbsoluteUri, map);
        Assert.True(exit == 0, output);
        return JsonDocument.Parse(output).RootElement;
    }

    [GeneratedRegex("""<script type="importmap">(.*?)</script>""", RegexOptions.Singleline)]
    private static partial Regex ImportMap();

    [Fact]
    public void The_play_of_the_game_is_the_fiercest_fight_or_else_the_last_Command_Center_to_fall()
    {
        var r = Node("""
            const { momentsOf } = await load('matchmoments.js');
            const { playOf } = await load('matchhighlight.js');
            const kills = (from, n) => Array.from({ length: n }, (_, i) => ({ tick: from + i % 10, kind: 'UnitKilled', message: 'x' }));
            const hq = { tick: 150, kind: 'BuildingDestroyed', message: 'Destroyed enemy CommandCenter 7', entityId: 7 };
            console.log(JSON.stringify({
              nothing: playOf(momentsOf([], 300)),
              tooShort: playOf(momentsOf([hq], 40)),
              walkover: playOf(momentsOf([hq], 300)),
              brawl: playOf(momentsOf([...kills(40, 9), ...kills(200, 30), hq], 300)),
            }));
            """);

        Assert.Equal(JsonValueKind.Null, r.GetProperty("nothing").ValueKind);
        Assert.Equal(JsonValueKind.Null, r.GetProperty("tooShort").ValueKind);

        // Nobody fought: the Command Center that fell, and which building it was, for the camera to stay on.
        var walkover = r.GetProperty("walkover");
        Assert.Equal(150, walkover.GetProperty("tick").GetInt32());
        Assert.Equal(7, walkover.GetProperty("building").GetInt32());

        // Two fights: the one thirty fell in, not the earlier one or the building.
        var brawl = r.GetProperty("brawl");
        Assert.Equal(200, brawl.GetProperty("tick").GetInt32());
        Assert.Contains("30", brawl.GetProperty("text").GetString());
        Assert.False(brawl.TryGetProperty("building", out _));
    }

    [Fact]
    public void The_music_hears_a_fight_and_not_a_seek()
    {
        var r = Node("""
            const { Music } = await load('3d/music.js');
            const music = new Music({ settings: { score: true, music: 1 } });
            const unit = (id, hp, activity = 'Idle') => ({ id, hp, activity });
            const hall = (hp) => ({ id: 900, type: 'CommandCenter', hp });
            const heard = (tick, units, hp = 100) => { music.tick({ tick, units, buildings: [hall(hp)] }); return music.target; };
            const out = {};
            out.calm = heard(1, [unit(1, 10), unit(2, 10)]);
            out.unitHurt = heard(2, [unit(1, 8), unit(2, 10)]);
            out.buildingHurt = heard(3, [unit(1, 8), unit(2, 10)], 90);
            out.battle = heard(4, Array.from({ length: 40 }, (_, i) => unit(i, 10, 'Attacking')), 90);
            out.afterSeek = heard(500, [unit(1, 2), unit(2, 3)], 20);
            music.dispose();
            console.log(JSON.stringify(out));
            """);

        double At(string name) => r.GetProperty(name).GetDouble();
        Assert.Equal(0, At("calm"));
        Assert.InRange(At("unitHurt"), 0.01, 0.1);
        Assert.True(At("buildingHurt") > At("unitHurt") * 3, "a building under attack weighs more than a unit");
        Assert.InRange(At("battle"), 0.9, 1);
        Assert.Equal(0, At("afterSeek"));   // health that differs across a jump isn't damage
    }

    [Fact]
    public void The_light_never_goes_out_across_a_match_day()
    {
        var r = Node("""
            const { dayLook } = await load('3d/atmosphere.js');
            const light = (look) => (look.sunI + look.hemi[2]) * look.exposure;
            const steps = 500, noon = light(dayLook(0.4));
            let dimmest = Infinity, jump = 0, lowestSun = Infinity, before = null;
            for (let i = 0; i <= steps; i++) {
              const look = dayLook(i / steps), now = light(look);
              dimmest = Math.min(dimmest, now);
              lowestSun = Math.min(lowestSun, look.sun.y);
              if (before != null) jump = Math.max(jump, Math.abs(now - before));
              before = now;
            }
            console.log(JSON.stringify({ noon, dimmest, jump, lowestSun, windowsAtNoon: dayLook(0.4).windows, windowsAtNight: dayLook(0.95).windows, starsAtNight: dayLook(0.95).stars }));
            """);

        double At(string name) => r.GetProperty(name).GetDouble();
        // Dusk hands the light over to the moon: dimmer in between, but the field stays as readable as at noon.
        Assert.True(At("dimmest") >= At("noon") * 0.85, $"the darkest moment is {At("dimmest"):0.00}, noon is {At("noon"):0.00}");
        Assert.True(At("jump") < 0.1, $"the light jumps by {At("jump"):0.000} in one five-hundredth of a match");
        Assert.True(At("lowestSun") > 0.1, "the light always comes from above the horizon");
        Assert.Equal(0, At("windowsAtNoon"));
        Assert.True(At("windowsAtNight") > 1);
        Assert.Equal(1, At("starsAtNight"));
    }

    [Fact]
    public void Scars_keep_to_their_budget_and_a_seek_clears_them()
    {
        var r = Node("""
            const { Scars, CRATER } = await load('3d/scars.js');
            const scars = new Scars(64, 64, { uMapSize: { value: null }, uVis: { value: null }, uVisOn: { value: 0 } }, () => 0);
            const drawn = () => scars.mesh.geometry.instanceCount;
            const out = {};
            for (let i = 0; i < 384; i++) scars.add(CRATER, i, 1, 1);
            out.full = drawn();
            scars.add(CRATER, 1000, 1, 1);
            out.over = drawn();
            out.oldestSlot = scars.place.array[0];   // the newest took the oldest's place
            scars.clear();
            out.cleared = drawn();
            scars.fallen(10, 10); scars.fallen(10.5, 10.2);
            out.twoDeaths = drawn();
            scars.fallen(11, 11);
            out.threeDeaths = drawn();
            console.log(JSON.stringify(out));
            """);

        int At(string name) => r.GetProperty(name).GetInt32();
        Assert.Equal(384, At("full"));
        Assert.Equal(384, At("over"));
        Assert.Equal(1000, At("oldestSlot"));
        Assert.Equal(0, At("cleared"));
        Assert.Equal(0, At("twoDeaths"));     // a death or two leaves nothing
        Assert.Equal(1, At("threeDeaths"));   // the third in the same patch stains the ground
    }

    [Fact]
    public void A_worker_long_out_of_work_sits_then_lies_down_and_a_seek_wakes_it()
    {
        var r = Node("""
            const THREE = await import('three');
            const { updateWhimsy } = await load('3d/whimsy.js');
            const worker = { id: 7, owner: 0, type: 'Worker', x: 5, y: 5, activity: 'Idle' };
            const van = { id: 8, owner: 0, type: 'Trebuchet', x: 9, y: 9, activity: 'Idle' };
            const record = (u) => ({ id: u.id, u, pos: { x: u.x, z: u.y }, scale: 1, yaw: 0, rest: 0, down: 0, bornT: -Infinity });
            const view = {
              scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), badger: true, vision: null, lag: 0, unitScale: 1, farScale: 1, buildingScale: 1,
              units: new Map([[7, record(worker)], [8, record(van)]]), buildings: new Map(), formics: new Set(), hotspots: [],
              terrain: { groundAt: () => 0, heightAt: () => 0 }, mood: { windows: 0 },
              now: () => 0, unitDef: (u) => ({ height: 0.5, vehicle: u.type === 'Trebuchet' }), hotspot: () => null, later: (fn) => fn(), sound() {},
            };
            const at = (tick, change = {}) => {
              Object.assign(worker, change);
              view.state = { tick, maxTicks: 1800, units: [worker, van], buildings: [] };
              updateWhimsy(view, tick * 100, 0.1);
              return view.units.get(7).rest;
            };
            const out = { rest: {}, ticket: {} };
            for (let tick = 100; tick <= 200; tick++) {
              const rest = at(tick);
              if ([100, 129, 130, 179, 180].includes(tick)) out.rest[tick] = rest;
              if ([159, 160].includes(tick)) out.ticket[tick] = view.whimsy.ticketed.length;
            }
            out.sleepers = view.whimsy.sleepers.length;
            out.moved = at(201, { x: 6, activity: 'Moving' });
            out.idleAgain = at(202, { activity: 'Idle' });
            for (let tick = 203; tick <= 300; tick++) at(tick);
            out.asleepAgain = view.units.get(7).rest;
            out.afterSeek = at(50);
            console.log(JSON.stringify(out));
            """);

        int Rest(string tick) => r.GetProperty("rest").GetProperty(tick).GetInt32();
        Assert.Equal(0, Rest("100"));
        Assert.Equal(0, Rest("129"));
        Assert.Equal(1, Rest("130"));   // thirty ticks idle: it sits
        Assert.Equal(1, Rest("179"));
        Assert.Equal(2, Rest("180"));   // eighty: it lies down
        Assert.Equal(1, r.GetProperty("sleepers").GetInt32());
        Assert.Equal(0, r.GetProperty("ticket").GetProperty("159").GetInt32());
        Assert.Equal(1, r.GetProperty("ticket").GetProperty("160").GetInt32());   // a Snow Mobile parked for sixty ticks
        Assert.Equal(0, r.GetProperty("moved").GetInt32());
        Assert.Equal(0, r.GetProperty("idleAgain").GetInt32());
        Assert.Equal(2, r.GetProperty("asleepAgain").GetInt32());
        Assert.Equal(0, r.GetProperty("afterSeek").GetInt32());   // a jump through the replay: nobody has been idle
    }

    [Fact]
    public void Hats_are_tipped_once_a_meeting_and_flies_and_caps_go_to_whoever_earned_them()
    {
        var r = Node("""
            const THREE = await import('three');
            const { updateWhimsy } = await load('3d/whimsy.js');
            let clock = 0;
            const heard = [];
            const view = {
              scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), badger: true, vision: null, lag: 0, unitScale: 1, farScale: 1, buildingScale: 1,
              units: new Map(), buildings: new Map(), formics: new Set(), hotspots: [],
              terrain: { groundAt: () => 0, heightAt: () => 0 }, mood: { windows: 0 }, visibleTo: () => true,
              now: () => clock, unitDef: (u) => ({ height: 0.5, vehicle: u.type === 'Trebuchet' }), hotspot: () => null, later: (fn) => fn(),
              ground: (x, z) => ({ x, y: 0, z }), sound: (kind) => heard.push(kind),
            };
            const step = (tick, units, buildings = []) => {
              for (const u of units) {
                const a = view.units.get(u.id) ?? { id: u.id, scale: 1, yaw: 0, rest: 0, down: 0, bornT: -Infinity };
                a.u = u; a.pos = { x: u.x, z: u.y };
                view.units.set(u.id, a);
              }
              clock = tick * 100;
              view.state = { tick, maxTicks: 1800, units, buildings };
              updateWhimsy(view, clock, 0.1);
              return view.whimsy;
            };
            const unit = (id, owner, type, x, y, more = {}) => ({ id, owner, type, x, y, activity: 'Moving', ...more });
            const out = {};

            // Two scouts pass, stay near, part, and pass again; two more meet with swords out.
            const pass = (x1, x2, more) => [unit(1, 0, 'Scout', x1, 10), unit(2, 1, 'Scout', x2, 10), unit(3, 0, 'Scout', 40, 40, more), unit(4, 1, 'Scout', 41, 40, more)];
            const fighting = { activity: 'Attacking' };
            step(100, pass(10, 20, fighting));
            out.met = step(101, pass(10, 11, fighting)).tips.map((t) => t.id).sort();
            out.stillNear = step(102, pass(10, 11, fighting)).tips.length;
            step(103, pass(10, 16, fighting));
            out.again = step(104, pass(10, 11, fighting)).tips.length;

            // A Compost Heap falls with an enemy at it, and another with nobody there.
            const heaps = [{ id: 50, owner: 0, type: 'Farm', x: 30, y: 30 }, { id: 51, owner: 0, type: 'Farm', x: 60, y: 60 }];
            const raider = [unit(7, 1, 'Soldier', 31, 30, fighting), unit(8, 0, 'Soldier', 31, 31, fighting)];
            step(200, raider, heaps);
            out.flies = step(201, raider, []).swarms.map((x) => x.id);

            // Two come back in caps; one side has a Command Center again when the caps come off, the other doesn't.
            const hq = [{ id: 60, owner: 2, type: 'CommandCenter', x: 70, y: 70 }];
            const back = (effects) => [unit(9, 2, 'Soldier', 72, 70, { effects }), unit(10, 3, 'Soldier', 90, 90, { effects })];
            out.capped = [...step(300, back(['alumni']), hq).capped.keys()];
            out.tossed = step(301, back([]), hq).tosses.length;

            // Four hundred fall, one at a time: about one in a hundred cries out, and never a Snow Mobile.
            for (let i = 0; i < 400; i++) { step(400 + 2 * i, [unit(1000 + i, 0, 'Soldier', 5, 5), unit(3000 + i, 0, 'Trebuchet', 6, 6)]); step(401 + 2 * i, []); }
            out.cries = heard.filter((k) => k === 'wail').length;
            console.log(JSON.stringify(out));
            """);

        int[] Ints(string name) => [.. r.GetProperty(name).EnumerateArray().Select(x => x.GetInt32())];
        Assert.Equal([1, 2], Ints("met"));                           // the two that passed, not the two fighting
        Assert.Equal(2, r.GetProperty("stillNear").GetInt32());      // near for another tick: no second tip
        Assert.Equal(4, r.GetProperty("again").GetInt32());          // parted and met again: one more each
        Assert.Equal([7], Ints("flies"));                            // the enemy at the heap, not its owner's own soldier
        Assert.Equal([9, 10], Ints("capped"));
        Assert.Equal(1, r.GetProperty("tossed").GetInt32());         // only where the stand held
        Assert.InRange(r.GetProperty("cries").GetInt32(), 1, 12);
    }

    [Fact]
    public void A_clip_is_named_for_its_match_and_tick()
    {
        var r = Node("""
            const { clipName, clipType } = await load('matchclip.js');
            console.log(JSON.stringify({
              plain: clipName('Honey Badger vs The Formics', 440),
              long: clipName('Honey Badger vs The Formics vs Grub Hoarder vs Honey Badger 2', 480),
              odd: clipName('  ¡Brawl! #3  ', 7),
              none: clipName('', undefined),
              recorder: clipType(),
            }));
            """);

        Assert.Equal("honey-badger-vs-the-formics-tick-440", r.GetProperty("plain").GetString());
        Assert.Equal("honey-badger-vs-the-formics-vs-grub-hoarder-vs-honey-badger-tick-480", r.GetProperty("long").GetString());
        Assert.Equal("brawl-3-tick-7", r.GetProperty("odd").GetString());
        Assert.EndsWith("-tick-0", r.GetProperty("none").GetString());
        Assert.Equal(JsonValueKind.Null, r.GetProperty("recorder").ValueKind);   // nothing to record with here: the page says so
    }
}
