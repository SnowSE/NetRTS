using NetRts.Protocol;

namespace NetRts.Engine;

internal enum OrderKind
{
    Idle,
    Move,
    AttackMove,
    AttackTarget,
    Gather,
    Build,
}

internal sealed class PlayerState(Guid id, int slot, string name, RuleSet rules)
{
    public Guid Id { get; } = id;
    public int Slot { get; } = slot;
    public string Name { get; } = name;
    public int Resources { get; set; } = rules.StartingResources;
    public bool Eliminated { get; set; }
    public HashSet<UpgradeType> Upgrades { get; } = [];
    public Queue<QueuedCommand> CommandQueue { get; } = new();

    /// <summary>Ore banked per tick for the last 60 ticks, indexed by tick % 60.</summary>
    public int[] IncomeWindow { get; } = new int[60];

    /// <summary>Enemy buildings as they looked when this player last saw them, by id.</summary>
    public SortedDictionary<int, RememberedBuildingDto> Remembered { get; } = [];
    public List<GameEventDto> Events { get; } = [];

    public int Destruction { get; set; }

    /// <summary>Damage done to other players' units and buildings (the pick-up game's combat score).</summary>
    public int DamageDealt { get; set; }
    public int Gathered { get; set; }
    public int UnitsProduced { get; set; }
    public int UnitsLost { get; set; }
    public int UnitsKilled { get; set; }
    public int BuildingsLost { get; set; }
    public int BuildingsDestroyed { get; set; }

    /// <summary>-1 until taken; then the last tick it lasts.</summary>
    public int SerumUntilTick { get; set; } = -1;

    /// <summary>-1 until rung; then the last tick its shelter lasts.</summary>
    public int BellUntilTick { get; set; } = -1;
    public bool Pledged { get; set; }

    /// <summary>-1 until the last Command Center falls on a pledged player; then the last tick of their stand.</summary>
    public int HomecomingUntilTick { get; set; } = -1;

    // Match statistics, reported in PlayerResultDto.Stats. They never affect play.
    public SortedDictionary<UnitType, int> UnitsTrained { get; } = [];
    public SortedDictionary<BuildingType, int> BuildingsCompleted { get; } = [];
    public SortedSet<int> RalliedBuildings { get; } = [];
    public int? FirstBarracksTick { get; set; }
    public int? FirstCombatUnitTick { get; set; }
    public int? EnemyCommandCenterSeenTick { get; set; }
    public int DepositsExhausted { get; set; }
    public int CommandCentersDestroyed { get; set; }
    public int PeakWorkers { get; set; }
    public int PeakResources { get; set; } = rules.StartingResources;
    public int OreWasted { get; set; }

    /// <summary>Grubs banked from destroying enemy buildings (<see cref="RuleSet.SpoilsPercent"/>).</summary>
    public int Spoils { get; set; }
    public int TowerKills { get; set; }
    public int SerumKills { get; set; }
    public int BellSaves { get; set; }
    public bool LetterLit { get; set; }
    public bool FoundersDay { get; set; }
    public int Shrugs { get; set; }
    public int CommandsQueued { get; set; }
    public int CommandsRejected { get; set; }
    public int CommandsFailed { get; set; }
    public int LongestWorkerIdleTicks { get; set; }
    public int LowestScoreSharePercent { get; set; } = 100;

    public int Tier(params UpgradeType[] tiers) => tiers.Count(Upgrades.Contains);

    public int WeaponsBonus => Tier(UpgradeType.Weapons1, UpgradeType.Weapons2) * rules.WeaponsBonusPerTier;
    public int ArmorBonus => Tier(UpgradeType.Armor1, UpgradeType.Armor2, UpgradeType.Armor3) * rules.ArmorBonusPerTier;
    public int FortifyBonus => Tier(UpgradeType.Fortify1, UpgradeType.Fortify2) * rules.FortifyBonusPerTier;
    public int MobilityBonus => Tier(UpgradeType.Mobility1, UpgradeType.Mobility2) * rules.MobilityBonusPerTier;
    public int HarvestingBonus => Tier(UpgradeType.Harvesting1, UpgradeType.Harvesting2) * rules.HarvestingBonusPerTier;
}

/// <summary>A command waiting in a player's queue.</summary>
/// <param name="Id">The id the bot was given, for failure events.</param>
/// <param name="Request">The command as submitted.</param>
/// <param name="Recorded">Its entry in the replay, dropped from it again if the queue is cleared.</param>
internal sealed record QueuedCommand(long Id, CommandRequest Request, ReplayCommandDto Recorded)
{
    public bool Boosted => Recorded.Boosted;
}

internal abstract class Entity(int id, int owner, Point position)
{
    public int Id { get; } = id;

    /// <summary>Owning player slot; -1 for neutral (resource deposits).</summary>
    public int Owner { get; } = owner;

    public Point Position { get; set; } = position;
    public int Hp { get; set; }
    public abstract int MaxHp { get; }
    public bool Dead => Hp <= 0;
}

internal sealed class UnitEntity : Entity
{
    public UnitEntity(int id, int owner, UnitType type, UnitStats stats, Point position)
        : base(id, owner, position)
    {
        Type = type;
        Stats = stats;
        Hp = Stats.MaxHp;
    }

    public UnitType Type { get; }
    public UnitStats Stats { get; }
    public override int MaxHp => Stats.MaxHp;

    public OrderKind Order { get; set; }
    public UnitActivity Activity { get; set; }
    public Point? Destination { get; set; }
    public int? TargetId { get; set; }

    /// <summary>Id of the command that gave the current order, for failure events.</summary>
    public long? OrderCommandId { get; set; }
    public BuildingType? BuildType { get; set; }

    /// <summary>Where the last mined deposit was, so workers can move on to a neighboring one.</summary>
    public Point? LastDepositPosition { get; set; }

    /// <summary>The cell beside its patch or farm a worker digs from (rules with a cell limit only).</summary>
    public Point? GatherSpot { get; set; }

    /// <summary>
    /// When this unit took its place in its cell (rules with a cell limit only): 0 while it doesn't hold one
    /// (walking, or not yet placed). Lower is earlier, so it is also the order of the line to dig.
    /// </summary>
    public long SettledSeq { get; set; }

    public int Carrying { get; set; }
    public int Cooldown { get; set; }
    public int MovePoints { get; set; }
    public int SerumUntilTick { get; set; } = -1;
    public int ShelterUntilTick { get; set; } = -1;
    public int AlumniUntilTick { get; set; } = -1;

    /// <summary>Ticks in a row this unit has been badly hurt, and the tick it stopped caring (-1: not yet).</summary>
    public int LowTicks { get; set; }
    public int GritTick { get; set; } = -1;

    /// <summary>Ticks in a row this unit has been idle (statistics only).</summary>
    public int IdleTicks { get; set; }

    public List<Point> Path { get; set; } = [];
    public Point? PathGoal { get; set; }
    public int PathRange { get; set; }

    public void ClearOrder()
    {
        Order = OrderKind.Idle;
        Activity = UnitActivity.Idle;
        Destination = null;
        TargetId = null;
        BuildType = null;
        OrderCommandId = null;
        GatherSpot = null;

        // Keep MovePoints: a unit re-ordered every tick would otherwise never bank a whole tile.
        Path = [];
        PathGoal = null;
    }

    public void ClearPath()
    {
        Path = [];
        PathGoal = null;
        MovePoints = 0;
    }
}

internal sealed class BuildingEntity : Entity
{
    public BuildingEntity(int id, int owner, BuildingType type, BuildingStats stats, Point position, bool completed)
        : base(id, owner, position)
    {
        Type = type;
        Stats = stats;
        Completed = completed;
        Work = completed ? Stats.BuildWork : 0;
        Hp = completed ? Stats.MaxHp : HpForWork(0);
    }

    public BuildingType Type { get; }
    public BuildingStats Stats { get; }
    public override int MaxHp => Stats.MaxHp;
    public bool Completed { get; private set; }
    public int Work { get; private set; }
    public int Cooldown { get; set; }

    /// <summary>Grubs left in a farm (<see cref="BuildingType.Farm"/>); 0 for other buildings.</summary>
    public int Grubs { get; set; }

    public List<ProductionItem> Production { get; } = [];

    /// <summary>Where newly trained units go.</summary>
    public Point? Rally { get; set; }
    public ResearchItem? Research { get; set; }

    public int ConstructionPercent => Completed ? 100 : Work * 100 / Stats.BuildWork;

    /// <summary>Adds construction work; returns true when this completes the building.</summary>
    public bool AddWork(int amount)
    {
        if (Completed)
        {
            return false;
        }

        var before = HpForWork(Work);
        Work = Math.Min(Stats.BuildWork, Work + amount);
        Hp += HpForWork(Work) - before;
        if (Work >= Stats.BuildWork)
        {
            Completed = true;
            return true;
        }

        return false;
    }

    // Sites start at 10% health and gain the rest as they are built; damage taken is kept.
    private int HpForWork(int work) => Stats.MaxHp / 10 + Stats.MaxHp * 9 / 10 * work / Stats.BuildWork;
}

/// <summary>A siege shot in flight: it lands on <see cref="Target"/> at the end of <see cref="LandsTick"/>.</summary>
internal sealed record Shell(UnitEntity Attacker, Point From, Point Target, int FiredTick, int LandsTick);

/// <summary>A guard tower's shot this tick: it hits at once, so the target may be gone from the same frame.</summary>
internal readonly record struct TowerShot(int TowerId, int Owner, Point From, int TargetId, Point At);

internal sealed class ProductionItem(UnitType type)
{
    public UnitType Type { get; } = type;
    public int Progress { get; set; }
}

internal sealed class ResearchItem(UpgradeType type)
{
    public UpgradeType Type { get; } = type;
    public int Progress { get; set; }
}

internal sealed class DepositEntity : Entity
{
    public DepositEntity(int id, Point position, int amount)
        : base(id, -1, position)
    {
        Hp = amount;
        Initial = amount;
    }

    public int Initial { get; }
    public int Remaining => Hp;

    /// <summary>Regrowth below one whole grub, in millionths, carried to the next tick.</summary>
    public long RegrowCarry { get; set; }
    public override int MaxHp => Initial;
}
