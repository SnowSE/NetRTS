using NetRts.Protocol;

namespace NetRts.Engine.Tests;

public class CombatAndVictoryTests
{
    [Fact]
    public void Units_chase_and_attack_a_target_until_it_dies()
    {
        var sim = TestGames.New();
        var soldier = sim.SpawnUnit(0, UnitType.Soldier, 10, 10);
        var victim = sim.SpawnUnit(1, UnitType.Worker, 13, 10);

        sim.SubmitOne(0, TestGames.AttackTarget(victim, soldier)).AssertAccepted();
        sim.Run(15);

        Assert.Null(sim.Find(victim));
        var view = sim.GetPlayerView(0, sinceTick: 0);
        Assert.Contains(view.Events, e => e.Kind == "UnitKilled" && e.EntityId == victim);
        Assert.Equal(GameRules.Units[UnitType.Worker].Cost, view.Players[0].Score.Destruction);
        Assert.Equal(UnitActivity.Idle, view.Units.Single(u => u.Id == soldier).Activity);
    }

    [Fact]
    public void Damage_is_reduced_by_armor_and_increased_by_weapon_upgrades()
    {
        var sim = TestGames.New();
        var attacker = sim.SpawnUnit(0, UnitType.Soldier, 10, 10);
        var target = sim.SpawnUnit(1, UnitType.Soldier, 11, 10);
        sim.SetHp(target, 1000);
        sim.SetHp(attacker, 1000);

        sim.SubmitOne(0, TestGames.AttackTarget(target, attacker)).AssertAccepted();
        sim.Step();
        Assert.Equal(1000 - (9 - 1), sim.Find(target)!.Value.Hp);

        sim.GrantUpgrade(0, UpgradeType.Weapons1);
        sim.GrantUpgrade(1, UpgradeType.Armor1);
        sim.Step();
        Assert.Equal(1000 - 8 - (9 + 2 - 2), sim.Find(target)!.Value.Hp);
    }

    [Fact]
    public void Attacks_in_the_same_tick_land_simultaneously()
    {
        var sim = TestGames.New();
        var a = sim.SpawnUnit(0, UnitType.Soldier, 10, 10);
        var b = sim.SpawnUnit(1, UnitType.Soldier, 11, 10);
        sim.SetHp(a, 5);
        sim.SetHp(b, 5);

        sim.SubmitOne(0, TestGames.AttackTarget(b, a)).AssertAccepted();
        sim.SubmitOne(1, TestGames.AttackTarget(a, b)).AssertAccepted();
        sim.Step();

        Assert.Null(sim.Find(a));
        Assert.Null(sim.Find(b));
    }

    [Fact]
    public void Idle_soldiers_defend_themselves_but_idle_workers_do_not()
    {
        var sim = TestGames.New();
        var soldier = sim.SpawnUnit(0, UnitType.Soldier, 12, 12);
        var worker = sim.SpawnUnit(0, UnitType.Worker, 14, 14);
        var intruder = sim.SpawnUnit(1, UnitType.Scout, 13, 12);
        var bystander = sim.SpawnUnit(1, UnitType.Scout, 15, 14);

        sim.Step();

        Assert.True(sim.Find(intruder)!.Value.Hp < GameRules.Units[UnitType.Scout].MaxHp);
        Assert.Equal(GameRules.Units[UnitType.Scout].MaxHp, sim.Find(bystander)!.Value.Hp);
        Assert.NotNull(sim.Find(worker));
        Assert.NotNull(sim.Find(soldier));
    }

    [Fact]
    public void Attack_move_engages_enemies_seen_along_the_way()
    {
        var sim = TestGames.New();
        var soldier = sim.SpawnUnit(0, UnitType.Soldier, 9, 12);
        var enemy = sim.SpawnUnit(1, UnitType.Worker, 13, 14);

        sim.SubmitOne(0, new CommandRequest { Type = CommandType.Attack, UnitIds = [soldier], X = 16, Y = 12 }).AssertAccepted();
        sim.Run(20);

        Assert.Null(sim.Find(enemy));
    }

    [Fact]
    public void Guard_towers_shoot_enemy_units_in_range()
    {
        var sim = TestGames.New();
        sim.SpawnBuilding(0, BuildingType.GuardTower, 12, 12);
        var scout = sim.SpawnUnit(1, UnitType.Scout, 16, 12);

        sim.Step();

        Assert.Equal(GameRules.Units[UnitType.Scout].MaxHp - 10, sim.Find(scout)!.Value.Hp);
    }

    [Fact]
    public void Guard_towers_shoot_enemy_buildings_in_range_when_no_unit_is()
    {
        var sim = TestGames.New();
        var tower = sim.SpawnBuilding(0, BuildingType.GuardTower, 12, 12);
        var barracks = sim.SpawnBuilding(1, BuildingType.Barracks, 16, 12);

        sim.Step();

        var stats = GameRules.Buildings[BuildingType.Barracks];
        Assert.Equal(stats.MaxHp - (10 - stats.Armor), sim.Find(barracks)!.Value.Hp);
        var shot = Assert.Single(sim.GetSpectatorView().TowerShots);
        Assert.Equal((tower, barracks), (shot.TowerId, shot.TargetId));
    }

    [Fact]
    public void Fortify_adds_armor_to_completed_buildings_but_not_to_construction_sites()
    {
        var sim = TestGames.New();
        sim.SpawnBuilding(0, BuildingType.GuardTower, 12, 12);
        var barracks = sim.SpawnBuilding(1, BuildingType.Barracks, 16, 12);
        var site = sim.SpawnBuilding(1, BuildingType.Barracks, 17, 12, completed: false);
        sim.SetHp(site, 100);
        sim.GrantUpgrade(1, UpgradeType.Fortify1);
        sim.GrantUpgrade(1, UpgradeType.Fortify2);

        sim.Step();

        var stats = GameRules.Buildings[BuildingType.Barracks];
        Assert.Equal(stats.MaxHp - (10 - stats.Armor - 2), sim.Find(barracks)!.Value.Hp);

        sim.RemoveEntity(barracks);
        var before = sim.Find(site)!.Value.Hp;
        sim.Step();
        Assert.Equal(before - 10, sim.Find(site)!.Value.Hp);
    }

    [Fact]
    public void Armor3_is_a_third_point_of_unit_armor()
    {
        var sim = TestGames.New();
        sim.SpawnBuilding(0, BuildingType.GuardTower, 12, 12);
        var scout = sim.SpawnUnit(1, UnitType.Scout, 16, 12);
        sim.SetHp(scout, 1000);
        foreach (var armor in new[] { UpgradeType.Armor1, UpgradeType.Armor2, UpgradeType.Armor3 })
        {
            sim.GrantUpgrade(1, armor);
        }

        sim.Step();

        Assert.Equal(1000 - (10 - GameRules.Units[UnitType.Scout].Armor - 3), sim.Find(scout)!.Value.Hp);
        Assert.Equal(UpgradeType.Armor2, GameRules.Upgrades[UpgradeType.Armor3].Requires);
    }

    [Fact]
    public void Guard_towers_shoot_an_enemy_unit_before_a_nearer_enemy_building()
    {
        var sim = TestGames.New();
        sim.SpawnBuilding(0, BuildingType.GuardTower, 12, 12);
        var barracks = sim.SpawnBuilding(1, BuildingType.Barracks, 13, 12);
        var scout = sim.SpawnUnit(1, UnitType.Scout, 16, 12);

        sim.Step();

        Assert.Equal(GameRules.Units[UnitType.Scout].MaxHp - 10, sim.Find(scout)!.Value.Hp);
        Assert.Equal(GameRules.Buildings[BuildingType.Barracks].MaxHp, sim.Find(barracks)!.Value.Hp);
    }

    [Fact]
    public void Each_tower_shot_is_in_the_views_even_one_that_killed_its_target()
    {
        var sim = TestGames.New();
        var tower = sim.SpawnBuilding(0, BuildingType.GuardTower, 12, 12);
        var scout = sim.SpawnUnit(1, UnitType.Scout, 16, 12);
        sim.SetHp(scout, 5);   // the shot kills it: gone from the units, still in the shots

        sim.Step();

        Assert.Null(sim.Find(scout));
        var shot = Assert.Single(sim.GetSpectatorView().TowerShots);
        Assert.Equal((tower, 0, 12, 12, scout, 16, 12), (shot.TowerId, shot.Owner, shot.FromX, shot.FromY, shot.TargetId, shot.X, shot.Y));
        Assert.Equal(shot, Assert.Single(sim.GetPlayerView(0).TowerShots));   // the tower's owner
        Assert.DoesNotContain(sim.GetSpectatorView().Units, u => u.Id == scout);

        // Only this tick's: nothing in range now, so no shots.
        sim.Step();
        Assert.Empty(sim.GetSpectatorView().TowerShots);
    }

    [Fact]
    public void Destroying_the_last_command_center_eliminates_the_player_and_ends_the_match()
    {
        var sim = TestGames.New();
        var enemyCc = sim.CommandCenterId(1);
        var squad = Enumerable.Range(0, 3).Select(i => sim.SpawnUnit(0, UnitType.Soldier, 55, 53 + i)).ToArray();
        sim.SetHp(enemyCc, 30);

        sim.SubmitOne(0, TestGames.AttackTarget(enemyCc, squad)).AssertAccepted();
        sim.Run(10);

        Assert.Equal(MatchStatus.Completed, sim.Status);
        Assert.Equal(MatchEndReason.Elimination, sim.Outcome!.Reason);
        Assert.Equal(TestGames.P1, sim.Outcome.WinnerId);
        var result = sim.GetResult()!;
        Assert.True(result.Players.Single(p => p.Slot == 0).Winner);
        Assert.Equal(1, result.Players.Single(p => p.Slot == 0).BuildingsDestroyed);
        Assert.Contains(sim.GetPlayerView(1, sinceTick: 0).Events, e => e.Kind == "PlayerEliminated");
    }

    [Fact]
    public void At_the_time_limit_the_higher_score_wins()
    {
        var sim = TestGames.New(maxTicks: 5);
        sim.SpawnUnit(0, UnitType.Soldier, 12, 12); // more surviving value

        sim.Run(5);

        Assert.Equal(MatchStatus.Completed, sim.Status);
        Assert.Equal(MatchEndReason.TimeLimit, sim.Outcome!.Reason);
        Assert.Equal(TestGames.P1, sim.Outcome.WinnerId);
        Assert.Equal(5, sim.Outcome.Ticks);
    }

    [Fact]
    public void Equal_scores_at_the_time_limit_are_a_draw()
    {
        var sim = TestGames.New(maxTicks: 3);

        sim.Run(10);

        Assert.Equal(MatchEndReason.TimeLimit, sim.Outcome!.Reason);
        Assert.Null(sim.Outcome.WinnerId);
        Assert.Equal(3, sim.Tick);
    }

    [Fact]
    public void Commands_are_rejected_once_the_match_is_over()
    {
        var sim = TestGames.New(maxTicks: 1);
        sim.Step();
        var worker = sim.UnitIds(0).First();

        Assert.Equal("MATCH_NOT_ACTIVE", sim.SubmitOne(0, TestGames.Move(10, 10, worker)).AssertRejected());
    }

    [Fact]
    public void Surrender_hands_the_win_to_the_opponent()
    {
        var sim = TestGames.New();

        sim.Surrender(1);

        Assert.Equal(MatchEndReason.Surrender, sim.Outcome!.Reason);
        Assert.Equal(TestGames.P1, sim.Outcome.WinnerId);
    }

    [Fact]
    public void Four_player_matches_continue_until_one_player_remains()
    {
        var seats = Enumerable.Range(1, 4).Select(i => new PlayerSeat(Guid.NewGuid(), $"p{i}")).ToList();
        var sim = new GameSimulation(Guid.NewGuid(), new GameConfig { Seed = 3 }, seats);

        sim.Surrender(1);
        Assert.Equal(MatchStatus.Active, sim.Status);
        Assert.Empty(sim.UnitIds(1));
        sim.Surrender(2);
        sim.Surrender(3);

        Assert.Equal(seats[0].Id, sim.Outcome!.WinnerId);
    }

    [Fact]
    public void Boosted_soldiers_hit_twice_as_hard_for_thirty_ticks()
    {
        var sim = TestGames.New();
        var (soldier, target) = Duel(sim, UnitType.Soldier);

        Assert.Equal(GameRules.SerumTicks, sim.Boost(0));
        sim.Submit(0, [TestGames.AttackTarget(target, soldier)], boosted: true).AssertAccepted();
        sim.Run(GameRules.SerumTicks);
        Assert.Equal(1000 - GameRules.SerumTicks * (9 * 2 - 1), sim.Find(target)!.Value.Hp);

        sim.Step();
        Assert.Equal(1000 - GameRules.SerumTicks * (9 * 2 - 1) - (9 - 1), sim.Find(target)!.Value.Hp);
        Assert.Contains(sim.GetPlayerView(1, sinceTick: 0).Events, e => e.Kind == "SuperSoldiersEnded" && e.Tick == GameRules.SerumTicks);
    }

    [Fact]
    public void Boosted_soldiers_move_twice_as_fast()
    {
        var sim = TestGames.New();
        var soldier = sim.SpawnUnit(0, UnitType.Soldier, 9, 12);
        var plain = sim.SpawnUnit(0, UnitType.Soldier, 9, 14);

        sim.Boost(0);
        sim.Submit(0, [TestGames.Move(16, 12, soldier)], boosted: true).AssertAccepted();
        sim.SubmitOne(0, TestGames.Move(16, 14, plain)).AssertAccepted();
        sim.Run(2);

        Assert.Equal(13, sim.Find(soldier)!.Value.X);
        Assert.Equal(11, sim.Find(plain)!.Value.X);
    }

    [Theory]
    [InlineData(false, UnitType.Soldier)]
    [InlineData(true, UnitType.Archer)]
    public void Only_soldiers_in_boosted_commands_are_boosted(bool boosted, UnitType type)
    {
        var sim = TestGames.New();
        var (attacker, target) = Duel(sim, type);

        sim.Boost(0);
        sim.Submit(0, [TestGames.AttackTarget(target, attacker)], boosted).AssertAccepted();
        sim.Step();

        Assert.Equal(1000 - (GameRules.Units[type].Damage - 1), sim.Find(target)!.Value.Hp);
    }

    [Fact]
    public void A_plain_command_takes_the_boost_away_again()
    {
        var sim = TestGames.New();
        var (soldier, target) = Duel(sim, UnitType.Soldier);

        sim.Boost(0);
        sim.Submit(0, [TestGames.AttackTarget(target, soldier)], boosted: true).AssertAccepted();
        sim.Step();
        sim.SubmitOne(0, TestGames.AttackTarget(target, soldier)).AssertAccepted();
        sim.Step();

        Assert.Equal(1000 - (9 * 2 - 1) - (9 - 1), sim.Find(target)!.Value.Hp);
    }

    [Fact]
    public void A_boost_works_once_per_player_and_everyone_hears_about_it()
    {
        var sim = TestGames.New();
        var (soldier, _) = Duel(sim, UnitType.Soldier);

        Assert.NotNull(sim.Boost(0));
        Assert.Null(sim.Boost(0));
        Assert.NotNull(sim.Boost(1));
        sim.Submit(0, [TestGames.Move(12, 10, soldier)], boosted: true).AssertAccepted();
        sim.Step();

        Assert.Contains(sim.GetPlayerView(1, sinceTick: 0).Events, e => e.Kind == "SuperSoldiers" && e.Message == "alpha: Super soldiers activated. 30 ticks.");
        Assert.Contains(sim.GetSpectatorView(sinceTick: 0).Events, e => e.Kind == "SuperSoldiers" && e.Owner == 0);
        Assert.Equal(["serum"], sim.GetPlayerView(1).Units.Single(u => u.Id == soldier).Effects);
        Assert.All(sim.GetPlayerView(1).Units.Where(u => u.Id != soldier), u => Assert.Null(u.Effects));
    }

    [Fact]
    public void Replaying_a_match_with_a_boost_reproduces_it_exactly()
    {
        var original = FullMatchTests.Play("rusher", "balanced", seed: 25, boostAt: 180);

        var replay = GameSimulation.FromReplay(original.GetReplay());

        Assert.Equal(180, Assert.Single(original.GetReplay().Boosts!).Tick);
        Assert.Contains(original.GetReplay().Commands, c => c.Boosted);
        Assert.Equal(original.Tick, replay.Tick);
        Assert.Equal(original.StateHash(), replay.StateHash());
    }

    [Fact]
    public void The_bell_sends_nearby_workers_home_and_nothing_hurts_them()
    {
        var sim = TestGames.New();
        Assert.Equal(TraditionResult.Missing, sim.Keep(0, Tradition.Bell));
        sim.SpawnBuilding(0, BuildingType.GuardTower, 14, 14);
        var worker = sim.SpawnUnit(0, UnitType.Worker, 17, 17);
        var raider = sim.SpawnUnit(1, UnitType.Soldier, 18, 17);
        sim.SetHp(raider, 5000);

        Assert.Equal(TraditionResult.Kept, sim.Keep(0, Tradition.Bell));
        Assert.Equal(TraditionResult.Already, sim.Keep(0, Tradition.Bell));
        sim.SubmitOne(1, TestGames.AttackTarget(worker, raider)).AssertAccepted();
        sim.Step();

        Assert.Equal(["bell"], sim.GetPlayerView(0).Units.Single(u => u.Id == worker).Effects);
        Assert.Contains(sim.GetPlayerView(1, sinceTick: 0).Events, e => e.Kind == "BellRung" && e.Message.StartsWith("alpha: The bell is ringing.", StringComparison.Ordinal));
        sim.Run(GameRules.BellTicks - 1);

        var (x, y, hp) = sim.Find(worker)!.Value;
        Assert.Equal(40, hp);
        Assert.True(Math.Max(Math.Abs(x - 7), Math.Abs(y - 7)) <= 9, $"The worker should be nearly home, not at ({x},{y}).");
        sim.Run(6);
        Assert.True(sim.Find(worker) is not { Hp: 40 }, "The shelter should have ended.");
    }

    [Fact]
    public void A_pledged_player_gets_a_last_stand_when_the_command_center_falls()
    {
        var sim = TestGames.New();
        Assert.Equal(TraditionResult.Missing, sim.Keep(0, Tradition.Homecoming));
        sim.SpawnBuilding(0, BuildingType.Barracks, 12, 12);
        Assert.Equal(TraditionResult.Kept, sim.Keep(0, Tradition.Homecoming));
        Assert.Equal(TraditionResult.Already, sim.Keep(0, Tradition.Homecoming));

        sim.SetHp(sim.CommandCenterId(0), 0);
        sim.Step();

        Assert.False(sim.IsEliminated(0));
        Assert.Equal(GameRules.HomecomingSoldiers, sim.UnitIds(0, UnitType.Soldier).Count());
        Assert.All(sim.GetSpectatorView().Units.Where(u => u.Type == UnitType.Soldier), u => Assert.Equal(["alumni"], u.Effects));
        Assert.Contains(sim.GetSpectatorView(sinceTick: 0).Events, e => e.Kind == "Homecoming" && e.Owner == 0);

        sim.Run(GameRules.HomecomingTicks - 1);
        Assert.False(sim.IsEliminated(0));
        sim.Step();
        Assert.True(sim.IsEliminated(0));
        Assert.Equal(TestGames.P2, sim.Outcome!.WinnerId);
    }

    [Fact]
    public void A_last_stand_that_raises_a_new_command_center_plays_on()
    {
        var sim = TestGames.New();
        sim.SpawnBuilding(0, BuildingType.Barracks, 12, 12);
        sim.Keep(0, Tradition.Homecoming);
        sim.SetHp(sim.CommandCenterId(0), 0);
        sim.Step();

        sim.SpawnBuilding(0, BuildingType.CommandCenter, 12, 15, completed: false);
        sim.Run(GameRules.HomecomingTicks + 5);

        Assert.False(sim.IsEliminated(0));
        Assert.Equal(MatchStatus.Active, sim.Status);
    }

    [Fact]
    public void Founders_day_comes_on_tick_1888()
    {
        var sim = TestGames.New(maxTicks: 2000);
        sim.Run(GameRules.FoundersTick - 1);
        var before = sim.Resources(1);
        Assert.DoesNotContain(sim.GetSpectatorView(sinceTick: 0).Events, e => e.Kind == "FoundersDay");

        sim.Step();

        Assert.Equal(before + GameRules.FoundersGift, sim.Resources(1));
        Assert.Contains(sim.GetSpectatorView(sinceTick: 0).Events, e => e.Kind == "FoundersDay" && e.Tick == 1888);
        Assert.Contains(sim.GetPlayerView(1, sinceTick: 0).Events, e => e.Kind == "FoundersDay");
    }

    [Fact]
    public void The_letter_on_the_hill_takes_the_color_of_whoever_waits_at_its_foot()
    {
        var sim = TestGames.New();
        var (x, y) = sim.HillFoot;
        sim.Step();
        Assert.Null(sim.GetSpectatorView().LetterOwner);

        var scout = sim.SpawnUnit(1, UnitType.Scout, x, y);
        sim.Step();
        Assert.Equal(1, sim.GetSpectatorView().LetterOwner);
        Assert.Contains(sim.GetPlayerView(0, sinceTick: 0).Events, e => e.Kind == "LetterLit" && e.Message == "bravo: Lit the S on the hill.");

        sim.SpawnUnit(0, UnitType.Scout, x, y);
        sim.Step();
        Assert.Equal(1, sim.GetSpectatorView().LetterOwner);

        sim.RemoveEntity(scout);
        sim.Step();
        Assert.Equal(0, sim.GetSpectatorView().LetterOwner);
    }

    [Fact]
    public void A_unit_nearly_dead_for_long_enough_shrugs_off_one_tick_of_hits()
    {
        var sim = TestGames.New();
        var hurt = sim.SpawnUnit(1, UnitType.Soldier, 11, 10);
        sim.SetHp(hurt, 20);
        sim.Run(GameRules.GritTicks - 1);
        Assert.Null(sim.GetSpectatorView().Units.Single(u => u.Id == hurt).Effects);
        sim.Step();
        Assert.Equal(["grit"], sim.GetSpectatorView().Units.Single(u => u.Id == hurt).Effects);

        var attacker = sim.SpawnUnit(0, UnitType.Soldier, 10, 10);
        sim.SetHp(attacker, 1000);
        sim.Step();

        Assert.Equal(20, sim.Find(hurt)!.Value.Hp);
        Assert.Null(sim.GetSpectatorView().Units.Single(u => u.Id == hurt).Effects);
        Assert.Contains(sim.GetPlayerView(1, sinceTick: 0).Events, e => e.Kind == "DontCare" && e.EntityId == hurt);
        sim.Step();
        Assert.Equal(20 - (9 - 1), sim.Find(hurt)!.Value.Hp);
    }

    [Fact]
    public void Replaying_a_match_with_old_customs_reproduces_it_exactly()
    {
        var kept = new HashSet<Tradition>();
        var original = FullMatchTests.Play("rusher", "balanced", seed: 25, afterTick: sim =>
        {
            foreach (var tradition in Enum.GetValues<Tradition>().Where(t => !kept.Contains(t)))
            {
                if (sim.Keep(1, tradition) == TraditionResult.Kept)
                {
                    kept.Add(tradition);
                }
            }
        });

        var replay = GameSimulation.FromReplay(original.GetReplay());

        Assert.NotEmpty(original.GetReplay().Traditions!);
        Assert.Equal(original.Tick, replay.Tick);
        Assert.Equal(original.StateHash(), replay.StateHash());
    }

    /// <summary>A slot 0 attacker next to a sturdy slot 1 soldier.</summary>
    private static (int Attacker, int Target) Duel(GameSimulation sim, UnitType type)
    {
        var attacker = sim.SpawnUnit(0, type, 10, 10);
        var target = sim.SpawnUnit(1, UnitType.Soldier, 11, 10);
        sim.SetHp(attacker, 1000);
        sim.SetHp(target, 1000);
        return (attacker, target);
    }
}
