using System.Text.Json;
using System.Text.RegularExpressions;

namespace NetRts.Server.Tests;

/// <summary>
/// What the match page puts on for a crowd, run under node: which moment the play of the game shows again,
/// how loud the music thinks a tick is, the light across a match day, and the scars' budget. The pieces
/// that draw need a browser; what they decide doesn't.
/// </summary>
public partial class MatchShowTests
{
    private static readonly string Site = Repo.Path("src", "NetRts.Server", "wwwroot");

    /// <summary>
    /// Runs a script with load(path) to import one of the site's modules. "three" goes where the page's own
    /// import map sends it, and there is just enough of a document for lore.js to read the brand from.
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
            globalThis.document = { documentElement: { dataset: {} } };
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
}
