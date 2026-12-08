using NetRts.Protocol;

namespace NetRts.Bots;

/// <summary>
/// Convenience queries over one tick's <see cref="GameStateDto"/>. It's one of three pieces every bot here
/// shares: this view (what's true now), <see cref="BotMemory"/> (what the bot remembers between ticks) and
/// <see cref="BotTurn"/> (this tick's budget and commands, with actions like TryTrain and TryBuild).
/// </summary>
public sealed class BotView
{
    private readonly HashSet<(int X, int Y)> _blocked;

    public BotView(BotContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        State = context.State;
        Map = context.Map;
        Rules = context.Rules;

        var me = State.You.Slot;
        MyUnits = State.Units.Where(u => u.Owner == me).ToList();
        MyBuildings = State.Buildings.Where(b => b.Owner == me).ToList();
        EnemyUnits = State.Units.Where(u => u.Owner != me).ToList();
        EnemyBuildings = State.Buildings.Where(b => b.Owner != me).ToList();
        Workers = MyUnits.Where(u => u.Type == UnitType.Worker).ToList();
        Army = MyUnits.Where(u => u.Type != UnitType.Worker).ToList();
        Siege = Army.Where(u => u.Type == UnitType.Trebuchet).ToList();
        Escorts = Army.Where(u => u.Type != UnitType.Trebuchet).ToList();
        CommandCenter = MyBuildings.Where(b => b.Type == BuildingType.CommandCenter)
            .OrderByDescending(b => b.Completed).ThenBy(b => b.Id).FirstOrDefault();

        _blocked = State.Buildings.Select(b => (b.X, b.Y))
            .Concat(State.Resources.Select(r => (r.X, r.Y)))
            .ToHashSet();
    }

    public GameStateDto State { get; }
    public MapDto Map { get; }
    public RulesDto Rules { get; }
    public IReadOnlyList<UnitDto> MyUnits { get; }
    public IReadOnlyList<BuildingDto> MyBuildings { get; }
    public IReadOnlyList<UnitDto> EnemyUnits { get; }
    public IReadOnlyList<BuildingDto> EnemyBuildings { get; }
    public IReadOnlyList<UnitDto> Workers { get; }
    public IReadOnlyList<UnitDto> Army { get; }

    /// <summary>Our trebuchets.</summary>
    public IReadOnlyList<UnitDto> Siege { get; }

    /// <summary>Our army apart from the trebuchets: what escorts them.</summary>
    public IReadOnlyList<UnitDto> Escorts { get; }
    public BuildingDto? CommandCenter { get; }

    /// <summary>Distance in moves: diagonal steps count as one, so it's the larger of the two gaps.</summary>
    public static int Dist(int x1, int y1, int x2, int y2) => Math.Max(Math.Abs(x1 - x2), Math.Abs(y1 - y2));

    /// <summary>This tile, or the nearest one on the map.</summary>
    public (int X, int Y) OnMap(int x, int y) => (Math.Clamp(x, 0, Map.Width - 1), Math.Clamp(y, 0, Map.Height - 1));

    // Against splashing towers an attack goes in as five groups, two tiles apart, rather than one crowd.
    private static readonly (int X, int Y)[] Spread = [(0, 0), (2, 0), (-2, 0), (0, 2), (0, -2)];

    /// <summary>
    /// Fighters heading for a spot, in groups with where each goes. Where the rules splash tower shots, they go as
    /// five groups (by id, so a re-order doesn't shuffle them) to spots two tiles apart around it, so one shot can't
    /// catch the lot; otherwise as one group to the spot. Empty for no fighters.
    /// </summary>
    public IReadOnlyList<(IReadOnlyList<UnitDto> Group, (int X, int Y) Spot)> SpreadOut(IReadOnlyList<UnitDto> fighters, (int X, int Y) spot)
    {
        ArgumentNullException.ThrowIfNull(fighters);
        if (fighters.Count == 0)
        {
            return [];
        }

        if (Rules.TowerSplashPercent <= 0)
        {
            return [(fighters, spot)];
        }

        return fighters.GroupBy(u => u.Id % Spread.Length).OrderBy(g => g.Key)
            .Select(g => ((IReadOnlyList<UnitDto>)[.. g], OnMap(spot.X + Spread[g.Key].X, spot.Y + Spread[g.Key].Y)))
            .ToList();
    }

    public int UnitCost(UnitType type) => Rules.Units.First(u => u.Type == type).Cost;

    /// <summary>What <paramref name="type"/> costs us now: each Command Center we own makes the next one dearer.</summary>
    public int BuildingCost(BuildingType type)
    {
        var cost = Rules.Buildings.First(b => b.Type == type).Cost;
        return type == BuildingType.CommandCenter
            ? RulesDto.CommandCenterCost(cost, Rules.ExtraCommandCenterCostPercent, MyBuildings.Count(b => b.Type == BuildingType.CommandCenter))
            : cost;
    }

    /// <summary>
    /// The enemy unit to deal with first: within <paramref name="radius"/> of one of our buildings, nearest
    /// the Command Center (ties: the first listed, and the server lists units by id). Null when the base is safe.
    /// </summary>
    public UnitDto? Threat(int radius) =>
        EnemyUnits
            .Where(e => MyBuildings.Any(b => Dist(b.X, b.Y, e.X, e.Y) <= radius))
            .OrderBy(e => Dist(CommandCenter!.X, CommandCenter.Y, e.X, e.Y))
            .FirstOrDefault();

    public bool IsOpen(int x, int y) =>
        x >= 0 && y >= 0 && x < Map.Width && y < Map.Height && Map.Terrain[y][x] == '.' && !_blocked.Contains((x, y));

    public PositionDto? EnemyStart(int fromX, int fromY) =>
        State.Players.Where(p => p.Slot != State.You.Slot && !p.Eliminated)
            .OrderBy(p => Dist(p.StartPosition.X, p.StartPosition.Y, fromX, fromY)).ThenBy(p => p.Slot)
            .Select(p => p.StartPosition).FirstOrDefault();

    /// <summary>Nearest visible enemy building, else the enemy's starting base.</summary>
    public (int X, int Y)? AttackTarget()
    {
        var cc = CommandCenter!;
        var building = EnemyBuildings.OrderBy(b => Dist(b.X, b.Y, cc.X, cc.Y)).ThenBy(b => b.Id).FirstOrDefault();
        if (building is not null)
        {
            return (building.X, building.Y);
        }

        return EnemyStart(cc.X, cc.Y) is { } start ? (start.X, start.Y) : null;
    }

    /// <summary>Where the army waits: a few tiles from the Command Center toward the map center.</summary>
    public (int X, int Y) RallyPoint()
    {
        var cc = CommandCenter!;
        var (dx, dy) = TowardCenter(cc.X, cc.Y);
        for (var d = 5; d >= 2; d--)
        {
            var x = cc.X + dx * d;
            var y = cc.Y + dy * d;
            if (IsOpen(x, y))
            {
                return (x, y);
            }
        }

        return (cc.X, cc.Y);
    }

    /// <summary>The units more than three tiles from the <see cref="RallyPoint"/>: stragglers to call back.</summary>
    public IEnumerable<UnitDto> AwayFromRally(IEnumerable<UnitDto> units)
    {
        var rally = RallyPoint();
        return units.Where(u => Dist(u.X, u.Y, rally.X, rally.Y) > 3);
    }

    /// <summary>A worker to borrow for construction: not carrying much, closest to the site, and not one <paramref name="skip"/> rules out.</summary>
    public UnitDto? PickBuilder((int X, int Y) site, Func<int, bool>? skip = null) =>
        Workers
            .Where(w => w.Activity is UnitActivity.Gathering or UnitActivity.Waiting or UnitActivity.Moving or UnitActivity.Idle && w.Carrying < 6 && skip?.Invoke(w.Id) != true)
            .OrderBy(w => Dist(w.X, w.Y, site.X, site.Y)).ThenBy(w => w.Id)
            .FirstOrDefault();

    /// <summary>
    /// Picks an open tile near the base that keeps a one-tile walkway around other buildings and
    /// stays off the mining lanes.
    /// </summary>
    public (int X, int Y)? FindBuildSite(SitePreference preference, IEnumerable<(int X, int Y)> reserved)
    {
        var cc = CommandCenter!;
        var reservedSet = reserved.ToHashSet();
        var anchor = Anchor(preference, cc);

        (int X, int Y)? best = null;
        var bestScore = int.MaxValue;
        for (var y = cc.Y - 8; y <= cc.Y + 8; y++)
        {
            for (var x = cc.X - 8; x <= cc.X + 8; x++)
            {
                var ring = Dist(x, y, cc.X, cc.Y);
                if (ring < 3 || !IsOpen(x, y) || reservedSet.Contains((x, y)))
                {
                    continue;
                }

                if (State.Buildings.Any(b => Dist(b.X, b.Y, x, y) <= 1)
                    || reservedSet.Any(r => Dist(r.X, r.Y, x, y) <= 1)
                    || State.Resources.Any(r => Dist(r.X, r.Y, x, y) <= 2 && preference != SitePreference.NearOre)
                    || State.Resources.Any(r => Dist(r.X, r.Y, x, y) <= 1))
                {
                    continue;
                }

                var score = Dist(x, y, anchor.X, anchor.Y) * 10 + ring;
                if (score < bestScore)
                {
                    bestScore = score;
                    best = (x, y);
                }
            }
        }

        return best;
    }

    private (int X, int Y) Anchor(SitePreference preference, BuildingDto cc)
    {
        switch (preference)
        {
            case SitePreference.NearOre:
            {
                var ore = State.Resources.Where(r => Dist(r.X, r.Y, cc.X, cc.Y) <= 10).ToList();
                return ore.Count == 0
                    ? (cc.X, cc.Y)
                    : ((int)Math.Round(ore.Average(r => r.X)), (int)Math.Round(ore.Average(r => r.Y)));
            }

            case SitePreference.TowardEnemy when EnemyStart(cc.X, cc.Y) is { } enemy:
            {
                var dx = Math.Sign(enemy.X - cc.X);
                var dy = Math.Sign(enemy.Y - cc.Y);
                return (cc.X + dx * 5, cc.Y + dy * 5);
            }

            default:
            {
                var (dx, dy) = TowardCenter(cc.X, cc.Y);
                return (cc.X + dx * 4, cc.Y + dy * 4);
            }
        }
    }

    private (int Dx, int Dy) TowardCenter(int x, int y) =>
        (Math.Sign(Map.Width / 2 - x), Math.Sign(Map.Height / 2 - y));
}
