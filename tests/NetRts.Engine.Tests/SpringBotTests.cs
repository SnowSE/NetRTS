using NetRts.Bots;
using NetRts.Bots.Blocks;
using NetRts.Protocol;

namespace NetRts.Engine.Tests;

/// <summary>The house bots and Block Bot under the spring rules: farms, Campanology, counters and spreading out.</summary>
public class SpringBotTests
{
    private static readonly RulesDto Spring = GameRules.SpringDraft.ToDto();

    [Fact]
    public void Bots_with_bell_towers_learn_Campanology_and_Fortify_only_where_the_rules_offer_Campanology()
    {
        var economist = new EconomistBot();
        Assert.Equal(
            [UpgradeType.Harvesting1, UpgradeType.RapidFire, UpgradeType.Weapons1, UpgradeType.Armor1, UpgradeType.Fortify1, UpgradeType.Harvesting2, UpgradeType.Weapons2, UpgradeType.Armor2],
            economist.UpgradeOrder(Spring));
        Assert.Equal(economist.Plan.Upgrades, economist.UpgradeOrder(GameRules.ToDto()));

        var rusher = new RusherBot();   // builds no towers
        Assert.Equal(rusher.Plan.Upgrades, rusher.UpgradeOrder(Spring));
    }

    [Fact]
    public void The_counter_is_to_the_enemy_fighter_seen_most_and_is_remembered_out_of_sight()
    {
        var sim = TestGames.New(rules: GameRules.SpringDraft);
        var soldiers = Enumerable.Range(0, 3).Select(i => sim.SpawnUnit(1, UnitType.Soldier, 10 + i, 11)).ToList();
        sim.SpawnUnit(1, UnitType.Archer, 10, 12);
        var memory = new BotMemory();

        Assert.Equal((UnitType.Soldier, UnitType.Archer), Look(sim, memory, Spring).EnemyCounter());

        soldiers.ForEach(sim.RemoveEntity);
        sim.SpawnUnit(1, UnitType.Scout, 11, 12);
        Assert.Equal((UnitType.Archer, UnitType.Scout), Look(sim, memory, Spring).EnemyCounter());   // a tie goes to the type listed first

        sim.ClearArmies();
        Assert.Equal((UnitType.Archer, UnitType.Scout), Look(sim, memory, Spring).EnemyCounter());
        Assert.Null(Look(TestGames.New(), new BotMemory(), GameRules.ToDto()).EnemyCounter());
    }

    private static BotTurn Look(GameSimulation sim, BotMemory memory, RulesDto rules)
    {
        var view = new BotView(new BotContext(sim.GetPlayerView(0), sim.Map.ToDto(), rules));
        memory.Update(view);
        return new BotTurn(view, memory);
    }

    [Fact]
    public void Against_splashing_towers_an_attack_goes_in_as_groups_two_tiles_apart()
    {
        var sim = TestGames.New(rules: GameRules.SpringDraft);
        var ids = Enumerable.Range(0, 10).Select(i => sim.SpawnUnit(0, UnitType.Soldier, 12 + (i % 3), 12 + (i / 3))).ToHashSet();
        var spring = new BotView(new BotContext(sim.GetPlayerView(0), sim.Map.ToDto(), Spring));

        var groups = spring.SpreadOut(spring.Army, (30, 30));

        Assert.Equal(5, groups.Count);
        Assert.Equal(ids, groups.SelectMany(g => g.Group).Select(u => u.Id).ToHashSet());
        Assert.All(groups.SelectMany((a, i) => groups.Skip(i + 1), (a, b) => (a.Spot, b.Spot)),
            pair => Assert.True(Math.Max(Math.Abs(pair.Item1.X - pair.Item2.X), Math.Abs(pair.Item1.Y - pair.Item2.Y)) >= 2));

        var classic = new BotView(new BotContext(sim.GetPlayerView(0), sim.Map.ToDto(), GameRules.ToDto()));
        var one = Assert.Single(classic.SpreadOut(classic.Army, (30, 30)));
        Assert.Equal((30, 30), one.Spot);
    }

    [Fact]
    public void The_sitter_plants_farms_once_its_patches_run_low()
    {
        var sim = FullMatchTests.Play("sitter", "sitter", seed: 5, maxTicks: 3000, rules: GameRules.SpringDraft);

        Assert.Contains(sim.BuildingsOf(0), b => b.Type == BuildingType.Farm && b.Completed);
        Assert.True(sim.GetResult()!.Players[0].Score.Economy > 0);
    }

    [Fact]
    public void Block_bot_says_what_these_rules_lack_instead_of_failing()
    {
        var bot = new BlockBot("blocks", new BlockProgramDto
        {
            Rules =
            [
                BlockBotTests.Rule(new() { Kind = "always" },
                    new BlockActionDto { Kind = "build", Building = BuildingType.Farm },
                    new BlockActionDto { Kind = "research", Upgrade = UpgradeType.RapidFire },
                    new BlockActionDto { Kind = "trainCounter" }),
            ],
        });
        var sim = BlockBotTests.NewSim(seed: 3);
        BlockBotTests.Play(sim, [bot, new SitterBot()], until: tick => tick >= 5);

        var status = bot.Status(Guid.Empty, sim.Status, 0, BlockWords.Classic);
        Assert.Null(status.Error);
        Assert.Equal("waiting", status.Rules[0].State);
        Assert.Equal("Ready, but there are no Farms in these rules.", status.Rules[0].Why);
    }

    [Fact]
    public void Block_bot_trains_the_counter_to_the_army_it_has_seen()
    {
        var bot = new BlockBot("blocks", new BlockProgramDto
        {
            Rules =
            [
                BlockBotTests.Rule(BlockBotTests.Count("Barracks", "<", 1), new BlockActionDto { Kind = "build", Building = BuildingType.Barracks }),
                BlockBotTests.Rule(new() { Kind = "always" }, new BlockActionDto { Kind = "trainCounter" }),
            ],
        });
        var sim = TestGames.New(seed: 3, rules: GameRules.SpringDraft);
        sim.SetResources(0, 2000);
        var watch = sim.SpawnUnit(1, UnitType.Soldier, 9, 10);
        string? said = null;
        BlockBotTests.Play(sim, [bot, new SitterBot()], until: _ => said is not null, everyTick: _ =>
        {
            sim.SetHp(watch, 100);   // stays in sight, and alive
            said = bot.Status(Guid.Empty, sim.Status, 0, BlockWords.Classic).Rules.ElementAtOrDefault(1) is { State: "firing" } r ? r.Why : null;
        });

        Assert.True(said is not null, $"tick {sim.Tick} {sim.Status}: " + string.Join(" | ", bot.Status(Guid.Empty, sim.Status, 0, BlockWords.Classic).Rules.Select(r => r.State + ": " + r.Why)));
        Assert.Equal("Firing: training an archer to beat their soldiers", said);
    }
}
