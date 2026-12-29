using NetRts.Protocol;

namespace NetRts.Engine;

public sealed class GameConfig
{
    public int MapWidth { get; init; } = 64;
    public int MapHeight { get; init; } = 64;
    public int Seed { get; init; }

    /// <summary>Tick limit; at this tick the match ends on score. 1800 = 30 minutes at 1 tick/second.</summary>
    public int MaxTicks { get; init; } = 1800;

    /// <summary>Maximum commands waiting in one player's queue.</summary>
    public int QueueCapacity { get; init; } = 500;

    /// <summary>Commands taken from the front of each player's queue per tick.</summary>
    public int CommandsPerTick { get; init; } = 100;

    /// <summary>Maximum commands accepted in a single submission.</summary>
    public int MaxCommandsPerSubmit { get; init; } = 100;

    /// <summary>How many recent events are kept per player.</summary>
    public int EventHistory { get; init; } = 200;

    /// <summary>
    /// The pick-up game's treaty: until this tick no player can damage another (units and towers hold
    /// fire). 0, the default, means no treaty.
    /// </summary>
    public int TreatyTicks { get; init; }

    /// <summary>
    /// The pick-up game's score: damage dealt to other players plus the value of what you destroyed. Banked
    /// grubs and what you own don't count, so a big start kit isn't worth points by itself.
    /// </summary>
    public bool CombatScore { get; init; }

    /// <summary>Grubs on the map, as a percentage of the usual deposits (see <see cref="MapGenerator.Generate"/>).</summary>
    public int GrubPercent { get; init; } = 100;

    /// <summary>The rules this match is played under.</summary>
    public RuleSet Rules { get; init; } = GameRules.Classic;
}

/// <summary>
/// What a player starts with instead of the usual bank (the pick-up game): grubs in the bank, and units
/// and completed buildings placed around the HQ at tick 0. The usual workers come as well.
/// </summary>
public sealed record StartKit(int Resources, IReadOnlyList<UnitType> Units, IReadOnlyList<BuildingType> Buildings);

public sealed record PlayerSeat(Guid Id, string Name, StartKit? Kit = null);

/// <summary>
/// One match. Pure and deterministic: given the same config, seats and command stream it always
/// produces the same result. Not thread safe — the host must serialize access.
/// </summary>
public sealed partial class GameSimulation
{
    private readonly List<PlayerState> _players = [];
    private readonly List<UnitEntity> _units = [];
    private readonly List<BuildingEntity> _buildings = [];
    private readonly List<DepositEntity> _deposits = [];
    private readonly List<Shell> _shells = [];
    private readonly List<TowerShot> _towerShots = [];   // this tick's: what the views can't work out on their own
    private readonly Dictionary<int, Entity> _entities = [];
    private readonly int[] _buildingAt;
    private readonly int[] _depositAt;
    private readonly bool[] _blocked;        // rock, a building or a deposit: what units can't walk through
    private readonly PathSearch _paths;
    private readonly List<GameEventDto> _spectatorEvents = [];
    private readonly List<ReplayCommandDto> _replayCommands = [];
    private readonly List<ReplaySurrenderDto> _replaySurrenders = [];
    private readonly List<ReplayBoostDto> _replayBoosts = [];
    private bool[][]? _visibility;

    /// <summary>The tick the match ends on if nobody has won by then: the config's, unless <see cref="EndAfterThisTick"/> moved it.</summary>
    public int TickLimit { get; private set; }

    /// <summary>
    /// Brings the tick limit forward to the next tick, so the match ends then as it would at its time
    /// limit: the highest score wins. For an admin ending a league round early. The replay records the
    /// new limit, so it plays out the same as a match created with it.
    /// </summary>
    public void EndAfterThisTick()
    {
        if (Status == MatchStatus.Active)
        {
            TickLimit = Math.Min(TickLimit, Tick + 1);
        }
    }
    private int _nextEntityId = 1;
    private long _nextCommandId = 1;

    public GameSimulation(Guid matchId, GameConfig config, IReadOnlyList<PlayerSeat> seats)
    {
        ArgumentNullException.ThrowIfNull(config);
        ArgumentNullException.ThrowIfNull(seats);

        MatchId = matchId;
        Config = config;
        TickLimit = config.MaxTicks;
        Map = MapGenerator.Generate(config.MapWidth, config.MapHeight, config.Seed, seats.Count, config.GrubPercent);
        _buildingAt = new int[Map.Width * Map.Height];
        _depositAt = new int[Map.Width * Map.Height];
        _cellLoad = new int[Map.Width * Map.Height];
        _blocked = new bool[Map.Width * Map.Height];
        for (var i = 0; i < _blocked.Length; i++)
        {
            _blocked[i] = Map.IsRock(i % Map.Width, i / Map.Width);
        }

        _paths = new PathSearch(Map.Width, Map.Height, _blocked);

        foreach (var spawn in Map.Deposits)
        {
            var deposit = new DepositEntity(_nextEntityId++, spawn.Position, spawn.Amount);
            _deposits.Add(deposit);
            _entities[deposit.Id] = deposit;
            SetDepositAt(spawn.Position, deposit.Id);
        }

        for (var slot = 0; slot < seats.Count; slot++)
        {
            _players.Add(new PlayerState(seats[slot].Id, slot, seats[slot].Name, config.Rules));
            var start = Map.StartPositions[slot];
            AddBuilding(slot, BuildingType.CommandCenter, start, completed: true);
            for (var i = 0; i < Rules.StartingWorkers; i++)
            {
                var spot = FindFreeTileNear(start, Rules.Units[UnitType.Worker].Occupancy) ?? start;
                AddUnit(slot, UnitType.Worker, spot);
            }

            if (seats[slot].Kit is { } kit)
            {
                GiveKit(slot, start, kit);
            }
        }
    }

    /// <summary>A start kit's bank, buildings (completed, spaced out around the HQ) and units.</summary>
    private void GiveKit(int slot, Point start, StartKit kit)
    {
        _players[slot].Resources = kit.Resources;
        foreach (var type in kit.Buildings)
        {
            if (KitSite(start) is { } site)
            {
                AddBuilding(slot, type, site, completed: true);
            }
        }

        foreach (var type in kit.Units)
        {
            AddUnit(slot, type, FindFreeTileNear(start, Rules.Units[type].Occupancy) ?? start);
        }
    }

    /// <summary>
    /// A tile two or more steps from the HQ with nothing built, dug or standing next to it, so paths stay open;
    /// the nearest ring first and, within a ring, toward the middle of the map, so every corner gets the same layout.
    /// </summary>
    private Point? KitSite(Point start)
    {
        var cx = Map.Width / 2;
        var cy = Map.Height / 2;
        var candidates = RingTiles(start, 7)
            .OrderBy(p => Math.Max(Math.Abs(p.X - start.X), Math.Abs(p.Y - start.Y)))
            .ThenBy(p => Math.Abs(p.X - cx) + Math.Abs(p.Y - cy))
            .ThenBy(p => p.Y).ThenBy(p => p.X);
        foreach (var p in candidates)
        {
            if (Math.Max(Math.Abs(p.X - start.X), Math.Abs(p.Y - start.Y)) < 2 || !Passable(p) || _units.Any(u => u.Position == p))
            {
                continue;
            }

            var crowded = false;
            for (var dy = -1; dy <= 1 && !crowded; dy++)
            {
                for (var dx = -1; dx <= 1 && !crowded; dx++)
                {
                    var x = p.X + dx;
                    var y = p.Y + dy;
                    crowded = Map.InBounds(x, y) && (_buildingAt[(y * Map.Width) + x] != 0 || _depositAt[(y * Map.Width) + x] != 0);
                }
            }

            if (!crowded)
            {
                return p;
            }
        }

        return null;
    }

    /// <summary>Whether the treaty still holds this tick (no damage between players).</summary>
    private bool InTreaty => Tick <= Config.TreatyTicks;

    public Guid MatchId { get; }
    public GameConfig Config { get; }

    /// <summary>The rules this match is played under (<see cref="GameConfig.Rules"/>).</summary>
    public RuleSet Rules => Config.Rules;
    public GameMap Map { get; }
    public int Tick { get; private set; }
    public MatchStatus Status { get; private set; } = MatchStatus.Active;
    public MatchOutcomeDto? Outcome { get; private set; }
    public int PlayerCount => _players.Count;

    public int SlotOf(Guid playerId) => _players.FindIndex(p => p.Id == playerId);

    public bool IsEliminated(int slot) => _players[slot].Eliminated;

    /// <summary>How many players are out of the match.</summary>
    public int EliminatedCount => _players.Count(p => p.Eliminated);

    public int QueueSize(int slot) => _players[slot].CommandQueue.Count;

    /// <summary>Validates and queues commands for execution on upcoming ticks.</summary>
    public SubmitCommandsResponse Submit(int slot, IReadOnlyList<CommandRequest> commands, bool boosted = false)
    {
        ArgumentNullException.ThrowIfNull(commands);
        var player = _players[slot];
        var results = new List<CommandResult>(commands.Count);

        CommandError? blanket = Status != MatchStatus.Active
            ? new("MATCH_NOT_ACTIVE", "The match is not in progress.")
            : player.Eliminated
                ? new("PLAYER_ELIMINATED", "You have been eliminated.")
                : commands.Count > Config.MaxCommandsPerSubmit
                    ? new("TOO_MANY_COMMANDS", $"At most {Config.MaxCommandsPerSubmit} commands per request.")
                    : null;

        var visibility = blanket is null ? VisibilityFor(slot) : null;
        for (var i = 0; i < commands.Count; i++)
        {
            var error = blanket;
            if (error is null && player.CommandQueue.Count >= Config.QueueCapacity)
            {
                error = new("QUEUE_FULL", $"Your command queue is full ({Config.QueueCapacity}).");
            }

            if (error is null)
            {
                (_, error) = Validate(player, commands[i], strict: true, visibility!);
            }

            if (error is not null)
            {
                player.CommandsRejected++;
                results.Add(new CommandResult { Index = i, Accepted = false, Error = error });
                continue;
            }

            var id = Enqueue(slot, commands[i], boosted);
            results.Add(new CommandResult { Index = i, Accepted = true, CommandId = id });
        }

        return new SubmitCommandsResponse
        {
            Accepted = results.Count(r => r.Accepted),
            Rejected = results.Count(r => !r.Accepted),
            Results = results,
            QueueSize = player.CommandQueue.Count,
            QueueCapacity = Config.QueueCapacity,
        };
    }

    /// <summary>Drops every command still waiting in the player's queue. Returns how many were dropped.</summary>
    public int ClearQueue(int slot)
    {
        var queue = _players[slot].CommandQueue;
        var count = queue.Count;
        if (count > 0)
        {
            // They never ran, so a replay mustn't run them either.
            var dropped = queue.Select(q => q.Recorded).ToHashSet(ReferenceEqualityComparer.Instance);
            _replayCommands.RemoveAll(dropped.Contains);
            queue.Clear();
        }

        return count;
    }

    /// <summary>
    /// Once per player per match: soldiers they command with <c>boosted</c> during the next
    /// <see cref="GameRules.SerumTicks"/> ticks fight and move at <see cref="GameRules.SerumFactor"/>x.
    /// Returns the last tick it lasts, or null if the match isn't running, the player is out, or it was already taken.
    /// </summary>
    public int? Boost(int slot)
    {
        var player = _players[slot];
        if (Status != MatchStatus.Active || player.Eliminated || player.SerumUntilTick >= 0)
        {
            return null;
        }

        player.SerumUntilTick = Tick + Rules.SerumTicks;
        _replayBoosts.Add(new ReplayBoostDto(Tick, slot));
        return player.SerumUntilTick;
    }

    public void Surrender(int slot)
    {
        if (Status != MatchStatus.Active || _players[slot].Eliminated)
        {
            return;
        }

        _replaySurrenders.Add(new ReplaySurrenderDto(Tick, slot));
        Eliminate(_players[slot], "surrendered");
        CheckForEnd(MatchEndReason.Surrender);
        _visibility = null;
    }

    /// <summary>
    /// Bump when a change to the simulation would make an old replay play out differently, even if no
    /// number in <see cref="GameRules"/> changed. Part of <see cref="GameRules.Version"/>.
    /// </summary>
    public const int Revision = 3;

    /// <summary>Re-simulates a recorded match from its replay.</summary>
    /// <param name="replay">The match to re-simulate.</param>
    /// <param name="names">Player names by slot (default P0, P1, ...).</param>
    /// <param name="onTick">Called with the simulation at tick 0, after every tick, and again whenever a surrender changes a tick.</param>
    /// <param name="rules">The rules the match was played under (default classic).</param>
    public static GameSimulation FromReplay(ReplayDto replay, IReadOnlyList<string>? names = null, Action<GameSimulation>? onTick = null, RuleSet? rules = null)
    {
        ArgumentNullException.ThrowIfNull(replay);
        var config = new GameConfig
        {
            MapWidth = replay.MapWidth,
            MapHeight = replay.MapHeight,
            Seed = replay.Seed,
            MaxTicks = replay.MaxTicks,
            GrubPercent = replay.GrubPercent ?? 100,
            QueueCapacity = int.MaxValue,
            Rules = rules ?? GameRules.Classic,
        };
        var sim = new GameSimulation(replay.MatchId, config,
            replay.Players.Select((id, i) => new PlayerSeat(id, names is not null && i < names.Count ? names[i] : $"P{i}")).ToList());
        onTick?.Invoke(sim);

        var commandsByTick = replay.Commands.ToLookup(c => c.Tick);
        var surrendersByTick = replay.Surrenders.ToLookup(s => s.Tick);
        var boostsByTick = (replay.Boosts ?? []).ToLookup(b => b.Tick);
        var traditionsByTick = (replay.Traditions ?? []).ToLookup(t => t.Tick);
        while (sim.Status == MatchStatus.Active)
        {
            foreach (var c in commandsByTick[sim.Tick])
            {
                sim.Enqueue(c.Slot, c.Command, c.Boosted);
            }

            foreach (var b in boostsByTick[sim.Tick])
            {
                sim.Boost(b.Slot);
            }

            foreach (var t in traditionsByTick[sim.Tick])
            {
                sim.Keep(t.Slot, Enum.Parse<Tradition>(t.Kind));
            }

            var surrenders = surrendersByTick[sim.Tick].ToList();
            foreach (var s in surrenders)
            {
                sim.Surrender(s.Slot);
            }

            if (surrenders.Count > 0)
            {
                onTick?.Invoke(sim);
                if (sim.Status != MatchStatus.Active)
                {
                    break;
                }
            }

            sim.Step();
            onTick?.Invoke(sim);
        }

        return sim;
    }

    public ReplayDto GetReplay() => new()
    {
        MatchId = MatchId,
        MapWidth = Config.MapWidth,
        MapHeight = Config.MapHeight,
        Seed = Config.Seed,
        GrubPercent = Config.GrubPercent == 100 ? null : Config.GrubPercent,
        MaxTicks = TickLimit,
        Players = _players.Select(p => p.Id).ToList(),
        Commands = _replayCommands.ToList(),
        Surrenders = _replaySurrenders.ToList(),
        Boosts = _replayBoosts.Count > 0 ? _replayBoosts.ToList() : null,
        Traditions = _replayTraditions.Count > 0 ? _replayTraditions.ToList() : null,
        Outcome = Outcome,
    };

    /// <summary>A fingerprint of the full simulation state, for determinism checks.</summary>
    public string StateHash() =>
        string.Join('|',
            Tick,
            string.Join(',', _players.Select(p => $"{p.Resources}:{p.Destruction}:{p.Gathered}:{p.Eliminated}")),
            string.Join(',', _units.Select(u => $"{u.Id}:{u.Position.X}:{u.Position.Y}:{u.Hp}:{u.Carrying}:{(int)u.Order}")),
            string.Join(',', _buildings.Select(b => $"{b.Id}:{b.Hp}:{b.Work}:{b.Rally}")),
            string.Join(',', _deposits.Select(d => $"{d.Id}:{d.Hp}")),
            string.Join(',', _shells.Select(s => $"{s.Attacker.Id}:{s.Target.X}:{s.Target.Y}:{s.LandsTick}")));

    private long Enqueue(int slot, CommandRequest request, bool boosted = false)
    {
        var id = _nextCommandId++;
        var recorded = new ReplayCommandDto(Tick, slot, request, boosted);
        _players[slot].CommandQueue.Enqueue(new QueuedCommand(id, request, recorded));
        _players[slot].CommandsQueued++;
        _replayCommands.Add(recorded);
        return id;
    }

    private int Index(Point p) => p.Y * Map.Width + p.X;

    private bool Passable(int x, int y) => Map.InBounds(x, y) && !_blocked[y * Map.Width + x];

    /// <summary>Puts a building on a tile, or clears it (id 0).</summary>
    private void SetBuildingAt(Point p, int id)
    {
        _buildingAt[Index(p)] = id;
        Reblock(p);
    }

    /// <summary>Puts a deposit on a tile, or clears it (id 0).</summary>
    private void SetDepositAt(Point p, int id)
    {
        _depositAt[Index(p)] = id;
        Reblock(p);
    }

    private void Reblock(Point p)
    {
        var i = Index(p);
        var blocked = Map.IsRock(p) || _buildingAt[i] != 0 || _depositAt[i] != 0;
        if (blocked != _blocked[i])
        {
            _blocked[i] = blocked;
            _paths.BlockedChanged();
        }
    }

    private bool Passable(Point p) => Passable(p.X, p.Y);

    private UnitEntity AddUnit(int owner, UnitType type, Point position)
    {
        var unit = new UnitEntity(_nextEntityId++, owner, type, Rules.Units[type], position);
        _units.Add(unit);
        _entities[unit.Id] = unit;
        if (Crowding && HasRoom(position, unit))
        {
            Settle(unit);
        }

        return unit;
    }

    private BuildingEntity AddBuilding(int owner, BuildingType type, Point position, bool completed)
    {
        var building = new BuildingEntity(_nextEntityId++, owner, type, Rules.Buildings[type], position, completed);
        _buildings.Add(building);
        _entities[building.Id] = building;
        SetBuildingAt(position, building.Id);
        if (completed)
        {
            Planted(building);
        }

        return building;
    }

    /// <summary>
    /// Nearest open tile around <paramref name="center"/>, searched ring by ring in a fixed order. With a cell
    /// limit, the nearest with room for <paramref name="occupancy"/> points, or none.
    /// </summary>
    private Point? FindFreeTileNear(Point center, int occupancy = 0, int maxRadius = 8)
    {
        if (Crowding && occupancy > 0)
        {
            return RingTiles(center, maxRadius).Where(p => Passable(p) && Room(p) >= occupancy).Cast<Point?>().FirstOrDefault();
        }

        foreach (var p in RingTiles(center, maxRadius))
        {
            if (Passable(p) && !_units.Any(u => u.Position == p))
            {
                return p;
            }
        }

        // Every nearby tile has a unit on it; stacking is allowed, so settle for any open tile.
        foreach (var p in RingTiles(center, maxRadius))
        {
            if (Passable(p))
            {
                return p;
            }
        }

        return null;
    }

    /// <summary>The tiles at Chebyshev distance 1, then 2, ... up to <paramref name="maxRadius"/>, row by row within each ring.</summary>
    private static IEnumerable<Point> RingTiles(Point center, int maxRadius)
    {
        for (var r = 1; r <= maxRadius; r++)
        {
            for (var dy = -r; dy <= r; dy++)
            {
                for (var dx = -r; dx <= r; dx++)
                {
                    if (Math.Max(Math.Abs(dx), Math.Abs(dy)) == r)
                    {
                        yield return new Point(center.X + dx, center.Y + dy);
                    }
                }
            }
        }
    }

    private int StorageCapacity(int slot) =>
        _buildings.Where(b => b.Owner == slot && b.Completed).Sum(b => b.Stats.StorageBonus);

    private ScoreDto ScoreOf(PlayerState p) => Config.CombatScore
        ? new() { Destruction = p.Destruction + p.DamageDealt }
        : new()
    {
        Destruction = p.Destruction,
        Economy = p.Gathered,
        Survival = _units.Where(u => u.Owner == p.Slot).Sum(u => u.Stats.Cost)
                   + _buildings.Where(b => b.Owner == p.Slot && b.Completed).Sum(b => b.Stats.Cost),
        Bank = Rules.ScoreNetWorth ? p.Resources : null,
    };

    private void AddEvent(PlayerState player, string kind, string message, int? entityId = null, long? commandId = null, bool spectator = true)
    {
        var evt = new GameEventDto { Tick = Tick, Kind = kind, Message = message, EntityId = entityId, CommandId = commandId };
        if (kind == "CommandFailed")
        {
            player.CommandsFailed++;
        }

        player.Events.Add(evt);
        if (player.Events.Count > Config.EventHistory)
        {
            player.Events.RemoveRange(0, player.Events.Count - Config.EventHistory);
        }

        if (spectator)
        {
            _spectatorEvents.Add(evt with { Message = $"{player.Name}: {message}", Owner = player.Slot });
            if (_spectatorEvents.Count > Config.EventHistory)
            {
                _spectatorEvents.RemoveRange(0, _spectatorEvents.Count - Config.EventHistory);
            }
        }
    }

    /// <summary>An event about <paramref name="player"/> for everyone: each player's feed (others see the name) and the spectators'.</summary>
    private void Announce(PlayerState player, string kind, string message)
    {
        foreach (var p in _players)
        {
            AddEvent(p, kind, p == player ? message : $"{player.Name}: {message}", spectator: p == player);
        }
    }

    private bool[] VisibilityFor(int slot)
    {
        if (_visibility is null)
        {
            _visibility = new bool[_players.Count][];
            for (var s = 0; s < _players.Count; s++)
            {
                _visibility[s] = ComputeVisibility(s);
            }
        }

        return _visibility[slot];
    }

    private bool[] ComputeVisibility(int slot)
    {
        var grid = new bool[Map.Width * Map.Height];

        void Reveal(Point c, int radius)
        {
            var r2 = radius * radius;
            for (var dy = -radius; dy <= radius; dy++)
            {
                var y = c.Y + dy;
                if (y < 0 || y >= Map.Height)
                {
                    continue;
                }

                for (var dx = -radius; dx <= radius; dx++)
                {
                    var x = c.X + dx;
                    if (x >= 0 && x < Map.Width && dx * dx + dy * dy <= r2)
                    {
                        grid[y * Map.Width + x] = true;
                    }
                }
            }
        }

        foreach (var u in _units.Where(u => u.Owner == slot))
        {
            Reveal(u.Position, u.Stats.Vision);
        }

        foreach (var b in _buildings.Where(b => b.Owner == slot))
        {
            Reveal(b.Position, b.Completed ? b.Stats.Vision : Rules.UnderConstructionVision);
        }

        return grid;
    }

    private bool IsVisible(bool[] visibility, Point p) => visibility[Index(p)];
}
