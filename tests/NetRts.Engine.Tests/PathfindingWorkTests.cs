using NetRts.Bots;
using NetRts.Protocol;

namespace NetRts.Engine.Tests;

/// <summary>
/// Keeps the pathfinder's work in a big battle in check, counted in tiles searched (the same on any machine)
/// rather than timed. Until units already as close as they can get stopped searching the whole map every
/// tick (f584408), the server fell behind its tick rate in 16-player matches.
/// </summary>
public class PathfindingWorkTests
{
    [Fact]
    public void A_sixteen_player_brawl_searches_a_bounded_number_of_tiles()
    {
        // Classic rules: armies crowd round buildings sooner than under spring's spreading out.
        const int players = 16, seed = 7, ticks = 160;
        var size = (MapGenerator.MinSizeFor(players) + 16 + 7) / 8 * 8; // what the server makes for 16 players
        var sim = new GameSimulation(new Guid(seed, 0, 0, new byte[8]),
            new GameConfig { Seed = seed, MaxTicks = 6000, Rules = GameRules.Classic, MapWidth = size, MapHeight = size },
            Enumerable.Range(0, players).Select(i => new PlayerSeat(new Guid(seed, (short)i, 1, new byte[8]), $"p{i}")).ToList());
        var bots = Enumerable.Range(0, players).Select(_ => HouseBots.Create("formics")).ToArray();
        var map = sim.Map.ToDto();
        var rules = GameRules.Classic.ToDto();

        while (sim.Tick < ticks && sim.Status == MatchStatus.Active)
        {
            for (var slot = 0; slot < players; slot++)
            {
                var view = sim.GetPlayerView(slot);
                if (!view.Players[slot].Eliminated)
                {
                    var commands = bots[slot].Decide(new BotContext(view, map, rules));
                    sim.Submit(slot, commands.Take(sim.Config.MaxCommandsPerSubmit).ToList());
                }
            }

            sim.Step();
        }

        // 15,621 tiles when this was written; 3,225,950 before f584408. A change in how the Formics play moves
        // the number a little; a change that makes stuck units search again moves it a hundredfold.
        var (tiles, relabels) = sim.PathWork;
        Assert.True(tiles < 50_000, $"{tiles:N0} tiles searched in {ticks} ticks");
        Assert.True(relabels <= ticks, $"the regions were labeled {relabels:N0} times in {ticks} ticks: more than once a tick");
    }
}
