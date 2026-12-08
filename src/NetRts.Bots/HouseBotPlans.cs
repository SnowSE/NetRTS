using NetRts.Protocol;

namespace NetRts.Bots;

/// <summary>
/// Siege rush: a barracks, then straight up the tech to two trebuchets, which roll out ringed by eight
/// soldiers and scouts as soon as they're ready. A second barracks follows to keep the escort coming.
/// </summary>
public sealed class RusherBot() : PlanBot("rusher", new BotPlan
{
    TargetWorkers = 14,
    BuildOrder =
    [
        new(BuildingType.Barracks, 1, MinWorkers: 6, SitePreference.TowardEnemy),
        new(BuildingType.TechLab, 1, MinWorkers: 7),
        new(BuildingType.SiegeWorkshop, 1, MinWorkers: 8),
        new(BuildingType.Barracks, 2, MinWorkers: 9, SitePreference.TowardEnemy),
    ],
    Upgrades = [UpgradeType.SiegeEngineering],
    ArmyMix = [UnitType.Soldier, UnitType.Soldier, UnitType.Soldier, UnitType.Scout],
    AttackThreshold = 8,
    SiegeCount = 2,
    Farms = 2,
});

/// <summary>Greedy economy, towers for safety, upgrades, farms once home runs low, then a big late push.</summary>
public sealed class EconomistBot() : PlanBot("economist", new BotPlan
{
    TargetWorkers = 18,
    BuildOrder =
    [
        new(BuildingType.ResourceDepot, 1, MinWorkers: 9, SitePreference.NearOre),
        new(BuildingType.Barracks, 1, MinWorkers: 11),
        new(BuildingType.GuardTower, 1, MinWorkers: 12, SitePreference.TowardEnemy),
        new(BuildingType.TechLab, 1, MinWorkers: 13),
        new(BuildingType.GuardTower, 2, MinWorkers: 14, SitePreference.TowardEnemy),
        new(BuildingType.Barracks, 2, MinWorkers: 16),
        new(BuildingType.ResourceDepot, 2, MinWorkers: 17),
    ],
    Upgrades = [UpgradeType.Harvesting1, UpgradeType.Weapons1, UpgradeType.Armor1, UpgradeType.Harvesting2, UpgradeType.Weapons2, UpgradeType.Armor2],
    ArmyMix = [UnitType.Soldier, UnitType.Archer, UnitType.Archer],
    AttackThreshold = 18,
    AllInTick = 1200,
    Farms = 4,
});

/// <summary>Middle of the road: steady economy, mixed army, a couple of upgrades, waves of ten.</summary>
public sealed class BalancedBot() : PlanBot("balanced", new BotPlan
{
    TargetWorkers = 13,
    BuildOrder =
    [
        new(BuildingType.Barracks, 1, MinWorkers: 8),
        new(BuildingType.ResourceDepot, 1, MinWorkers: 10, SitePreference.NearOre),
        new(BuildingType.TechLab, 1, MinWorkers: 11),
        new(BuildingType.Barracks, 2, MinWorkers: 12),
        new(BuildingType.GuardTower, 1, MinWorkers: 13, SitePreference.TowardEnemy),
    ],
    Upgrades = [UpgradeType.Weapons1, UpgradeType.Armor1, UpgradeType.Mobility1, UpgradeType.Weapons2],
    ArmyMix = [UnitType.Soldier, UnitType.Soldier, UnitType.Archer],
    AttackThreshold = 10,
    AllInTick = 1500,
    Farms = 2,
});

/// <summary>
/// A first opponent: digs with the five workers it starts with, builds one barracks, trains a soldier every
/// 20 seconds, keeps three at home and walks the rest over three at a time. Slow enough to change rules
/// against while it plays, and it fights back; the starter strategy beats it in about four minutes.
/// </summary>
public sealed class PokyBot() : PlanBot("poky", new BotPlan
{
    TargetWorkers = 5,
    BuildOrder = [new(BuildingType.Barracks, 1, MinWorkers: 5)],
    ArmyMix = [UnitType.Soldier],
    AttackThreshold = 3,
    HomeGuard = 3,
    ArmyEveryTicks = 20,
    Farms = 1,
});

/// <summary>Only mines (and, where the rules have farms, farms) and never builds an army. A target for testing a first bot.</summary>
public sealed class SitterBot() : PlanBot("sitter", new BotPlan
{
    TargetWorkers = 8,
    ArmyMix = [],
    AttackThreshold = 0,
    Farms = 2,
});
