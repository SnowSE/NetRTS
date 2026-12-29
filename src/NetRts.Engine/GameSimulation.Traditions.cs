using NetRts.Protocol;

namespace NetRts.Engine;

/// <summary>Customs a player can keep once a match. The rules don't list them.</summary>
public enum Tradition
{
    Bell,
    Homecoming,
}

public enum TraditionResult
{
    Kept,
    NotRunning,

    /// <summary>The player doesn't have the building it needs.</summary>
    Missing,
    Already,
}

// What the rules leave out: customs older than the rule book. None of it is in GET /rules.
public sealed partial class GameSimulation
{
    private readonly List<ReplayTraditionDto> _replayTraditions = [];
    private Point? _letter;
    private int _letterOwner = -1;

    /// <summary>
    /// Once per player per match each. <see cref="Tradition.Bell"/> (needs a finished Guard Tower): workers within
    /// <see cref="GameRules.BellRange"/> of one run for the nearest Command Center, and nothing hurts them for
    /// <see cref="GameRules.BellTicks"/> ticks. <see cref="Tradition.Homecoming"/> (needs a finished Barracks) is
    /// a pledge: when the player's last Command Center falls, soldiers come out of each Barracks and the player
    /// has <see cref="GameRules.HomecomingTicks"/> ticks to start another Command Center before they are out.
    /// </summary>
    public TraditionResult Keep(int slot, Tradition tradition)
    {
        var player = _players[slot];
        if (Status != MatchStatus.Active || player.Eliminated)
        {
            return TraditionResult.NotRunning;
        }

        var result = tradition == Tradition.Bell ? RingBell(player) : Pledge(player);
        if (result == TraditionResult.Kept)
        {
            _replayTraditions.Add(new ReplayTraditionDto(Tick, slot, tradition.ToString()));
        }

        return result;
    }

    private IEnumerable<BuildingEntity> Finished(PlayerState player, BuildingType type) =>
        _buildings.Where(b => b.Owner == player.Slot && b.Type == type && b.Completed && !b.Dead);

    private TraditionResult RingBell(PlayerState player)
    {
        if (player.BellUntilTick >= 0)
        {
            return TraditionResult.Already;
        }

        var towers = Finished(player, BuildingType.GuardTower).ToList();
        if (towers.Count == 0)
        {
            return TraditionResult.Missing;
        }

        player.BellUntilTick = Tick + GameRules.BellTicks;
        foreach (var worker in _units.Where(u => u.Owner == player.Slot && u.Type == UnitType.Worker))
        {
            if (!towers.Any(t => t.Position.Chebyshev(worker.Position) <= GameRules.BellRange))
            {
                continue;
            }

            worker.ShelterUntilTick = player.BellUntilTick;
            if (Closest(Finished(player, BuildingType.CommandCenter), worker.Position) is { } home
                && FindFreeTileNear(home.Position, worker.Stats.Occupancy) is { } door)
            {
                worker.ClearOrder();
                worker.Order = OrderKind.Move;
                worker.Destination = door;
                worker.Activity = UnitActivity.Moving;
            }
        }

        return TraditionResult.Kept;
    }

    private TraditionResult Pledge(PlayerState player)
    {
        if (player.Pledged)
        {
            return TraditionResult.Already;
        }

        if (!Finished(player, BuildingType.Barracks).Any())
        {
            return TraditionResult.Missing;
        }

        player.Pledged = true;
        return TraditionResult.Kept;
    }

    /// <summary>
    /// Whether a player with no Command Center plays on: a pledged player's Barracks send out their old soldiers
    /// the tick the last one falls, and the stand lasts while anything of theirs does, up to its time.
    /// </summary>
    private bool LastStand(PlayerState player)
    {
        if (!player.Pledged)
        {
            return false;
        }

        if (player.HomecomingUntilTick >= 0)
        {
            return Tick < player.HomecomingUntilTick
                   && (_units.Any(u => u.Owner == player.Slot) || _buildings.Any(b => b.Owner == player.Slot));
        }

        var halls = Finished(player, BuildingType.Barracks).Take(GameRules.HomecomingHalls).ToList();
        if (halls.Count == 0)
        {
            return false;
        }

        player.HomecomingUntilTick = Tick + GameRules.HomecomingTicks;
        var soldier = Rules.Units[UnitType.Soldier];
        foreach (var hall in halls)
        {
            for (var i = 0; i < GameRules.HomecomingSoldiers; i++)
            {
                if (FindFreeTileNear(hall.Position, soldier.Occupancy) is { } spot)
                {
                    AddUnit(player.Slot, UnitType.Soldier, spot).AlumniUntilTick = player.HomecomingUntilTick;
                }
            }
        }

        Announce(player, "Homecoming", $"Homecoming. The alumni are back: {GameRules.HomecomingTicks} ticks to raise a new Command Center.");
        return true;
    }

    /// <summary>A hit that does nothing: the bell's shelter, or a unit that has been nearly dead too long to mind.</summary>
    private bool TurnsAside(Entity target)
    {
        if (target is not UnitEntity unit)
        {
            return false;
        }

        var owner = _players[unit.Owner];
        if (Tick <= unit.ShelterUntilTick)
        {
            owner.BellSaves++;
            return true;
        }

        if (unit.GritTick < 0 && unit.LowTicks >= GameRules.GritTicks)
        {
            unit.GritTick = Tick;
            owner.Shrugs++;
            AddEvent(owner, "DontCare", $"{unit.Type} {unit.Id} don't care.", unit.Id);
        }

        return unit.GritTick == Tick;
    }

    /// <summary>The end of every tick: the bell's news, Founders' Day, the letter on the hill, and who is past caring.</summary>
    private void KeepTraditions()
    {
        foreach (var player in _players)
        {
            if (player.BellUntilTick - GameRules.BellTicks + 1 == Tick)
            {
                Announce(player, "BellRung", $"The bell is ringing. Workers take cover for {GameRules.BellTicks} ticks.");
            }
        }

        if (Tick == GameRules.FoundersTick)
        {
            foreach (var player in _players.Where(p => !p.Eliminated))
            {
                var banked = Math.Min(GameRules.FoundersGift, Math.Max(0, StorageCapacity(player.Slot) - player.Resources));
                player.Resources += banked;
                player.FoundersDay = true;
                AddEvent(player, "FoundersDay", $"Founders' Day. {banked} ore, with the college's compliments.", spectator: false);
            }

            _spectatorEvents.Add(new GameEventDto { Tick = Tick, Kind = "FoundersDay", Message = $"Founders' Day: tick {GameRules.FoundersTick}, and everyone still standing gets a gift." });
        }

        // The letter wears the color of whoever last stood a unit at the foot of its hill with nothing else to do.
        var foot = _letter ??= FootOfTheHill();
        if (!_units.Any(u => u.Position == foot && u.Owner == _letterOwner)
            && _units.FirstOrDefault(u => u.Position == foot && u.Order == OrderKind.Idle) is { } visitor)
        {
            _letterOwner = visitor.Owner;
            _players[visitor.Owner].LetterLit = true;
            Announce(_players[visitor.Owner], "LetterLit", "Lit the S on the hill.");
        }

        foreach (var unit in _units)
        {
            unit.LowTicks = unit.Hp * 100 <= unit.MaxHp * GameRules.GritPercent ? unit.LowTicks + 1 : 0;
        }
    }

    /// <summary>The open tile nearest the middle of the east edge: the hill with the letter is past it.</summary>
    private Point FootOfTheHill()
    {
        var edge = new Point(Map.Width - 1, Map.Height / 2);
        return Map.IsRock(edge) ? RingTiles(edge, Math.Max(Map.Width, Map.Height)).First(p => Map.InBounds(p.X, p.Y) && !Map.IsRock(p)) : edge;
    }

    private List<string>? EffectsOf(UnitEntity unit)
    {
        List<string>? effects = null;
        void Add(bool on, string name)
        {
            if (on)
            {
                (effects ??= []).Add(name);
            }
        }

        Add(Factor(unit) > 1, "serum");
        Add(Tick <= unit.ShelterUntilTick, "bell");
        Add(Tick <= unit.AlumniUntilTick, "alumni");
        Add(unit.GritTick < 0 && unit.LowTicks >= GameRules.GritTicks, "grit");
        return effects;
    }
}
