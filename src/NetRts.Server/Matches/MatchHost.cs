using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using NetRts.Bots;
using NetRts.Engine;
using NetRts.Protocol;

namespace NetRts.Server.Matches;

/// <summary>TreatyTicks and CombatScore: the pick-up game's rules (see <see cref="GameConfig"/>); off for every other match.</summary>
public sealed record MatchSettings(int MapWidth, int MapHeight, int Seed, int TickIntervalMs, int MaxTicks, int TreatyTicks = 0, bool CombatScore = false, int GrubPercent = 100,
    RuleSet? Rules = null);

public enum SerumOutcome
{
    Taken,
    NotIssued,
    AlreadyTaken,
    NotRunning,
}

/// <summary>
/// A player in a match. <c>Verified</c>: a Discord-verified person has claimed this bot;
/// <c>OwnerName</c>, <c>OwnerAccountId</c>: that person's server nickname (or Discord name) and account.
/// </summary>
/// <summary>A player in a match. <paramref name="IsBlockBot"/>: the server plays it with the player's Block Bot program.</summary>
public sealed record Seat(Guid PlayerId, string Name, bool IsHouseBot, bool Verified = false, string? OwnerName = null, Guid? OwnerAccountId = null, bool IsBlockBot = false)
{
    /// <summary>Someone's own code plays this seat: not a house bot, not a program the server runs for them. Only these move ratings.</summary>
    public bool IsOwnCode => !IsHouseBot && !IsBlockBot;
}

/// <summary>
/// Owns one match: its seats while waiting, then the simulation, its tick loop and any house bots.
/// Every touch of the simulation happens under <see cref="_gate"/>, so API requests and the tick
/// loop never see half-applied state. The server-played bots think between two holds of it (see
/// <see cref="Advance"/>), so a request never waits on a bot.
/// </summary>
public sealed class MatchHost
{
    private RulesDto? _rulesDto;   // what the house bots read; made once

    /// <summary>The numbers of the rules this match is played under (GET /api/v1/matches/{id}/rules).</summary>
    public RulesDto RulesDto => _rulesDto ??= Rules.ToDto();

    /// <summary>A pause lifts itself after this long, so nobody can stall a match (or hold its slot) forever.</summary>
    public static readonly TimeSpan MaxPause = TimeSpan.FromMinutes(5);

    private readonly object _gate = new();
    private readonly object _ticking = new(); // one tick at a time; taken before _gate, never while holding it
    private readonly object _framing = new(); // one spectator frame built at a time; taken before _gate, never while holding it
    private readonly SpectatorFrameCache _spectatorFrames = new();
    private readonly List<Seat> _seats = [];
    private readonly List<IBotStrategy?> _seatBots = []; // parallel to _seats; non-null for bots the server plays (house bots, Block Bots)
    private readonly List<StartKit?> _seatKits = [];      // parallel to _seats; the pick-up game's start kits
    private readonly Dictionary<Guid, string> _serums = [];
    private readonly HashSet<Guid> _serumsTaken = [];
    private readonly ILogger _logger;
    private readonly MatchMetrics _metrics;
    private readonly CancellationTokenSource _stop = new();
    private TaskCompletionSource _tickSignal = NewSignal();
    private GameSimulation? _sim;
    private MapDto? _map;
    private ReplayFrameRecorder? _frameRecorder;
    private RecordedFrames? _frames;
    private int _tickIntervalMs;
    private DateTime? _pausedAt;
    private DateTime? _creatorSeenAt;
    private PeriodicTimer? _timer;
    private bool _autoTick;
    private DateTime _lastTickAt; // or when ticking (re)starts: the start delay's end, a pause's end

    public MatchHost(Guid id, string? name, Guid? creatorId, int maxPlayers, MatchSettings settings, bool isExhibition, DateTime createdAt, ILogger logger, MatchMetrics metrics,
        MatchCategory category = MatchCategory.Practice)
    {
        Category = category;
        Id = id;
        Name = name;
        CreatorId = creatorId;
        MaxPlayers = maxPlayers;
        Settings = settings;
        IsExhibition = isExhibition;
        CreatedAt = createdAt;
        _logger = logger;
        _metrics = metrics;
        _tickIntervalMs = settings.TickIntervalMs;
    }

    public Guid Id { get; }
    public string? Name { get; }
    public Guid? CreatorId { get; }
    public int MaxPlayers { get; }
    public MatchSettings Settings { get; }

    /// <summary>The rules this match is played under.</summary>
    public RuleSet Rules => Settings.Rules ?? GameRules.Classic;
    public bool IsExhibition { get; }
    public MatchCategory Category { get; }

    /// <summary>
    /// When the creator last read its state or sent commands here (when the match was created, until it
    /// does). A practice match whose creator stopped long ago is one nobody is playing.
    /// </summary>
    public DateTime CreatorSeenAt
    {
        get
        {
            lock (_gate)
            {
                return _creatorSeenAt ?? CreatedAt;
            }
        }
    }

    /// <summary>For a heat: the league match it belongs to. Heats start when the admin starts that match.</summary>
    public Guid? ParentMatchId { get; set; }

    /// <summary>For a heat: play in the order the seats were filled, which the league match planned.</summary>
    public bool KeepSeatOrder { get; set; }

    /// <summary>For a match hosted from the website: the account that hosted it, which may start or call it off.</summary>
    public Guid? HostAccountId { get; set; }

    /// <summary>The host's Discord name (see <see cref="HostAccountId"/>).</summary>
    public string? HostedBy { get; set; }
    public DateTime CreatedAt { get; }
    public DateTime? CompletedAt { get; private set; }
    public bool Recorded { get; set; }

    /// <summary>A pick-up game match (#/pickup): never recorded, never listed, dropped soon after it ends.</summary>
    public bool IsPickup { get; init; }

    /// <summary>The current speed; starts at <see cref="MatchSettings.TickIntervalMs"/> and can be changed while running.</summary>
    public int TickIntervalMs
    {
        get
        {
            lock (_gate)
            {
                return _tickIntervalMs;
            }
        }
    }

    public bool Paused
    {
        get
        {
            lock (_gate)
            {
                return _pausedAt is not null;
            }
        }
    }

    /// <summary>
    /// Only practice matches with at most one real player can be sped up, slowed down or paused.
    /// Season and championship matches always run at the speed they were created with.
    /// </summary>
    public bool SpeedAdjustable
    {
        get
        {
            lock (_gate)
            {
                return SpeedAdjustableLocked;
            }
        }
    }

    // Pick-up matches never: anyone can call /speed, and a paused pick-up match would stall the whole line.
    private bool SpeedAdjustableLocked => Category == MatchCategory.Practice && !IsPickup && _seats.Count(s => !s.IsHouseBot) <= 1;

    /// <summary>Changes the speed and/or pauses. Returns an error code, or null on success.</summary>
    public string? SetSpeed(int? tickIntervalMs, bool? paused, DateTime now)
    {
        lock (_gate)
        {
            if (!SpeedAdjustableLocked)
            {
                return "SPEED_LOCKED";
            }

            if (_sim is null || _sim.Status != MatchStatus.Active)
            {
                return "MATCH_NOT_ACTIVE";
            }

            if (tickIntervalMs is { } ms)
            {
                _tickIntervalMs = ms;
                if (_timer is not null)
                {
                    _timer.Period = TimeSpan.FromMilliseconds(ms);
                }
            }

            if (paused is { } pause)
            {
                if (!pause && _pausedAt is not null)
                {
                    _lastTickAt = now;
                }

                _pausedAt = pause ? _pausedAt ?? now : null;
            }
        }

        _logger.LogInformation("Match {MatchId} speed set to {TickIntervalMs} ms per tick, paused: {Paused}", Id, TickIntervalMs, Paused);
        Signal(); // let spectator streams show the change
        return null;
    }

    /// <summary>Runs one tick of a paused match. Returns an error code, or null on success.</summary>
    public string? Step()
    {
        lock (_gate)
        {
            if (!SpeedAdjustableLocked)
            {
                return "SPEED_LOCKED";
            }

            if (_pausedAt is null)
            {
                return "NOT_PAUSED";
            }
        }

        Advance();
        return null;
    }

    public MatchStatus Status
    {
        get
        {
            lock (_gate)
            {
                return _sim?.Status ?? MatchStatus.Waiting;
            }
        }
    }

    /// <summary>
    /// How long since the tick loop last ran this match, while it should be running it (started with
    /// auto-tick, still active, not paused); else null. A crashed tick loop leaves a match here, frozen.
    /// </summary>
    public TimeSpan? SinceLastTick(DateTime now)
    {
        lock (_gate)
        {
            return _autoTick && _sim?.Status == MatchStatus.Active && _pausedAt is null ? now - _lastTickAt : null;
        }
    }

    /// <summary>Raised (outside the lock) once, when the match finishes.</summary>
    public event Action<MatchHost>? Completed;

    public IReadOnlyList<Seat> Seats
    {
        get
        {
            lock (_gate)
            {
                return _seats.ToList();
            }
        }
    }

    public bool HasPlayer(Guid playerId)
    {
        lock (_gate)
        {
            return _seats.Any(s => s.PlayerId == playerId);
        }
    }

    /// <summary>Takes a seat. <paramref name="bot"/>, when given, plays it on the server (a house bot or a Block Bot). Returns an error code, or null on success.</summary>
    public string? TryJoin(Seat seat, IBotStrategy? bot = null, StartKit? kit = null)
    {
        lock (_gate)
        {
            if (_sim is not null)
            {
                return "MATCH_ALREADY_STARTED";
            }

            if (_seats.Any(s => s.PlayerId == seat.PlayerId))
            {
                return "ALREADY_JOINED";
            }

            if (_seats.Count >= MaxPlayers)
            {
                return "MATCH_FULL";
            }

            _seats.Add(seat);
            _seatBots.Add(bot);
            _seatKits.Add(kit);
            return null;
        }
    }

    public bool TryLeave(Guid playerId)
    {
        lock (_gate)
        {
            if (_sim is not null)
            {
                return false;
            }

            var index = _seats.FindIndex(s => s.PlayerId == playerId);
            if (index < 0)
            {
                return false;
            }

            _seats.RemoveAt(index);
            _seatBots.RemoveAt(index);
            _seatKits.RemoveAt(index);
            return true;
        }
    }

    public bool IsFull
    {
        get
        {
            lock (_gate)
            {
                return _seats.Count >= MaxPlayers;
            }
        }
    }

    /// <summary>Creates the simulation. With <paramref name="autoTick"/> a background loop then advances it on schedule.</summary>
    public void Start(bool autoTick, TimeSpan startDelay)
    {
        lock (_gate)
        {
            if (_sim is not null)
            {
                return;
            }

            // Where you start (your slot) shouldn't depend on when you joined. Shuffled with the match
            // seed, so a match created with a fixed seed still plays out the same way. Heats are
            // already seated by their league match.
            if (!KeepSeatOrder)
            {
                var order = Enumerable.Range(0, _seats.Count).ToArray();
                new Random(Settings.Seed).Shuffle(order);
                var shuffledSeats = order.Select(i => _seats[i]).ToList();
                var shuffledBots = order.Select(i => _seatBots[i]).ToList();
                var shuffledKits = order.Select(i => _seatKits[i]).ToList();
                _seats.Clear();
                _seats.AddRange(shuffledSeats);
                _seatBots.Clear();
                _seatBots.AddRange(shuffledBots);
                _seatKits.Clear();
                _seatKits.AddRange(shuffledKits);
            }

            _sim = new GameSimulation(Id,
                new GameConfig
                {
                    MapWidth = Settings.MapWidth,
                    MapHeight = Settings.MapHeight,
                    Seed = Settings.Seed,
                    MaxTicks = Settings.MaxTicks,
                    TreatyTicks = Settings.TreatyTicks,
                    CombatScore = Settings.CombatScore,
                    GrubPercent = Settings.GrubPercent,
                    Rules = Rules,
                },
                _seats.Select((s, i) => new PlayerSeat(s.PlayerId, s.Name, _seatKits[i])).ToList());
            _map = _sim.Map.ToDto();
            _frameRecorder = IsPickup ? null : new ReplayFrameRecorder();
            RecordFrame();
            _autoTick = autoTick;
            _lastTickAt = DateTime.UtcNow + startDelay;
        }

        var seats = Seats;
        _logger.LogInformation("Match {MatchId} started: {Players}", Id, string.Join(" vs ", seats.Select(s => s.Name)));
        _metrics.MatchStarted(IsExhibition, seats.Count);
        Signal();

        if (autoTick)
        {
            _ = Task.Run(() => RunAsync(startDelay, _stop.Token));
        }
    }

    public void Stop() => _stop.Cancel();

    /// <summary>Runs <paramref name="ticks"/> ticks immediately (tests and the tick loop both use this).</summary>
    /// <remarks>
    /// A tick reads what each server-played bot sees under the lock, lets the bots think without it (so
    /// API requests aren't held up by them), then takes it again to submit their orders in seat order
    /// and step. <see cref="_ticking"/> keeps a second tick from starting in between. All the views are
    /// taken before any bot submits; that sees the same as taking them one bot at a time, because
    /// submitting only queues a player's own orders, which no other player can see.
    /// </remarks>
    public void Advance(int ticks = 1)
    {
        var finished = false;
        for (var i = 0; i < ticks && !finished; i++)
        {
            lock (_ticking)
            {
                long started;
                List<BotTurn> turns;
                lock (_gate)
                {
                    if (_sim is null || _sim.Status != MatchStatus.Active)
                    {
                        return;
                    }

                    started = Stopwatch.GetTimestamp();
                    turns = ServerBotViews();
                }

                ThinkServerBots(turns);
                lock (_gate)
                {
                    if (_sim.Status != MatchStatus.Active)
                    {
                        return; // a surrender ended it while the bots were thinking
                    }

                    SubmitServerBots(turns);
                    _sim.Step();
                    RecordFrame();
                    _lastTickAt = DateTime.UtcNow;
                    _metrics.TickRan(Stopwatch.GetElapsedTime(started), _tickIntervalMs);
                    if (_sim.Status == MatchStatus.Completed)
                    {
                        CompletedAt = DateTime.UtcNow;
                        finished = true;
                    }
                }
            }

            Signal();
        }

        if (finished)
        {
            OnCompleted();
        }
    }

    public SubmitCommandsResponse? Submit(Guid playerId, IReadOnlyList<CommandRequest> commands, string? serum = null)
    {
        lock (_gate)
        {
            var slot = _sim?.SlotOf(playerId) ?? -1;
            SeenPlayer(playerId);
            var boosted = serum is not null && _serums.TryGetValue(playerId, out var key)
                          && CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(serum), Encoding.UTF8.GetBytes(key));
            return slot < 0 ? null : _sim!.Submit(slot, commands, boosted);
        }
    }

    /// <summary>This player's serum for this match: the same random string every time they ask.</summary>
    public string IssueSerum(Guid playerId)
    {
        lock (_gate)
        {
            if (!_serums.TryGetValue(playerId, out var key))
            {
                key = Convert.ToBase64String(RandomNumberGenerator.GetBytes(24)).Replace('+', '-').Replace('/', '_');
                _serums[playerId] = key;
            }

            return key;
        }
    }

    /// <summary>Takes the serum issued to this player. <c>UntilTick</c> is the last tick it lasts.</summary>
    public (SerumOutcome Outcome, int UntilTick) TakeSerum(Guid playerId)
    {
        lock (_gate)
        {
            if (!_serums.ContainsKey(playerId))
            {
                return (SerumOutcome.NotIssued, 0);
            }

            if (_serumsTaken.Contains(playerId))
            {
                return (SerumOutcome.AlreadyTaken, 0);
            }

            var slot = _sim?.SlotOf(playerId) ?? -1;
            if (slot < 0 || _sim!.Boost(slot) is not { } until)
            {
                return (SerumOutcome.NotRunning, 0);
            }

            _serumsTaken.Add(playerId);
            return (SerumOutcome.Taken, until);
        }
    }

    public int? ClearQueue(Guid playerId)
    {
        lock (_gate)
        {
            var slot = _sim?.SlotOf(playerId) ?? -1;
            return slot < 0 ? null : _sim!.ClearQueue(slot);
        }
    }

    /// <summary>The player is in this running match and hasn't been eliminated (or surrendered).</summary>
    public bool IsPlaying(Guid playerId)
    {
        lock (_gate)
        {
            var slot = _sim?.SlotOf(playerId) ?? -1;
            return slot >= 0 && _sim!.Status == MatchStatus.Active && !_sim.IsEliminated(slot);
        }
    }

    /// <summary>Ends a running match on its next tick, scored as at its time limit (see <see cref="GameSimulation.EndAfterThisTick"/>).</summary>
    public bool EndAfterThisTick()
    {
        lock (_gate)
        {
            if (_sim is not { Status: MatchStatus.Active })
            {
                return false;
            }

            _sim.EndAfterThisTick();
            return true;
        }
    }

    public bool Surrender(Guid playerId)
    {
        bool finished;
        lock (_gate)
        {
            var slot = _sim?.SlotOf(playerId) ?? -1;
            if (slot < 0 || _sim!.Status != MatchStatus.Active)
            {
                return false;
            }

            _sim.Surrender(slot);
            RecordFrame();
            finished = _sim.Status == MatchStatus.Completed;
            if (finished)
            {
                CompletedAt = DateTime.UtcNow;
            }
        }

        Signal();
        if (finished)
        {
            OnCompleted();
        }

        return true;
    }

    public GameStateDto? GetPlayerView(Guid playerId, int? sinceTick)
    {
        lock (_gate)
        {
            SeenPlayer(playerId);
            var slot = _sim?.SlotOf(playerId) ?? -1;
            return slot < 0 ? null : _sim!.GetPlayerView(slot, sinceTick) with { TickIntervalMs = _tickIntervalMs, Paused = _pausedAt is not null };
        }
    }

    /// <summary>The bot the server plays this player's seat with (a house bot or a Block Bot), if any.</summary>
    public IBotStrategy? BotFor(Guid playerId)
    {
        lock (_gate)
        {
            var index = _seats.FindIndex(s => s.PlayerId == playerId);
            return index < 0 ? null : _seatBots[index];
        }
    }

    /// <summary>A player's slot once the match has started, else null.</summary>
    public int? SlotOf(Guid playerId)
    {
        lock (_gate)
        {
            var slot = _sim?.SlotOf(playerId) ?? -1;
            return slot < 0 ? null : slot;
        }
    }

    /// <summary>Notes that the player is watching (a Block Bot's page polling its status), as reading state does.</summary>
    public void Touch(Guid playerId)
    {
        lock (_gate)
        {
            SeenPlayer(playerId);
        }
    }

    private void SeenPlayer(Guid playerId)
    {
        if (playerId == CreatorId)
        {
            _creatorSeenAt = DateTime.UtcNow;
        }
    }

    public SpectatorStateDto? GetSpectatorView(int? sinceTick, bool includeVisibility)
    {
        lock (_gate)
        {
            return _sim is null ? null : _sim.GetSpectatorView(sinceTick, includeVisibility) with
            {
                TickIntervalMs = _tickIntervalMs,
                Paused = _pausedAt is not null,
                SpeedAdjustable = SpeedAdjustableLocked,
            };
        }
    }

    /// <summary>
    /// The spectator stream's frame for a watcher who has seen up to <paramref name="sinceTick"/>, as
    /// bytes ready to write: watchers asking for the same thing at the same moment get the same frame.
    /// </summary>
    public SpectatorFrame? GetSpectatorFrame(int? sinceTick, bool includeVisibility)
    {
        lock (_framing)
        {
            // Read under the lock, serialized outside it: the tick loop never waits on a watcher's JSON.
            SpectatorStateDto? view;
            SpectatorFrame? frame;
            lock (_gate)
            {
                if (_sim is null)
                {
                    return null;
                }

                var moment = (_sim.Tick, _tickIntervalMs, _pausedAt is not null, _sim.Status, _sim.EliminatedCount);
                frame = _spectatorFrames.Find(moment, sinceTick, includeVisibility);
                view = frame is null ? GetSpectatorView(sinceTick, includeVisibility) : null;
            }

            return frame ?? _spectatorFrames.Add(sinceTick, includeVisibility, view!);
        }
    }

    public MapDto? Map
    {
        get
        {
            lock (_gate)
            {
                return _map;
            }
        }
    }

    public MatchResultDto? GetResult()
    {
        lock (_gate)
        {
            return _sim?.GetResult();
        }
    }

    /// <summary>Every tick as spectators saw it, once the match has ended.</summary>
    public RecordedFrames? Frames
    {
        get
        {
            lock (_gate)
            {
                return _frames;
            }
        }
    }

    public ReplayDto? GetReplay()
    {
        lock (_gate)
        {
            return _sim?.Status == MatchStatus.Completed ? _sim.GetReplay() : null;
        }
    }

    public MatchSummaryDto ToSummary()
    {
        lock (_gate)
        {
            return new MatchSummaryDto
            {
                MatchId = Id,
                Pickup = IsPickup,
                Status = _sim?.Status ?? MatchStatus.Waiting,
                MaxPlayers = MaxPlayers,
                Tick = _sim?.Tick ?? 0,
                MaxTicks = Settings.MaxTicks,
                TickIntervalMs = _tickIntervalMs,
                MapWidth = Settings.MapWidth,
                MapHeight = Settings.MapHeight,
                Seed = Settings.Seed,
                GrubPercent = Settings.GrubPercent == 100 ? null : Settings.GrubPercent,
                Rules = Rules.Name,
                CreatedAt = new DateTimeOffset(CreatedAt, TimeSpan.Zero),
                Players = _seats.Select((s, i) => new MatchPlayerDto
                {
                    PlayerId = s.PlayerId, Name = s.Name, Slot = i, IsHouseBot = s.IsHouseBot, IsBlockBot = s.IsBlockBot, Verified = s.Verified, OwnerName = s.OwnerName,
                }).ToList(),
                Outcome = _sim?.Outcome,
                Name = Name,
                Paused = _pausedAt is not null,
                SpeedAdjustable = SpeedAdjustableLocked,
                Category = Category,
                ParentMatchId = ParentMatchId,
                HostedBy = HostedBy,
            };
        }
    }

    /// <summary>Completes when the simulation reaches <paramref name="tick"/>, the match ends, or the timeout passes.</summary>
    public async Task WaitForTickAsync(int tick, TimeSpan timeout, CancellationToken ct)
    {
        using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeoutCts.CancelAfter(timeout);
        while (true)
        {
            Task signal;
            lock (_gate)
            {
                signal = _tickSignal.Task;
                if (_sim is not null && (_sim.Tick >= tick || _sim.Status == MatchStatus.Completed))
                {
                    return;
                }
            }

            try
            {
                await signal.WaitAsync(timeoutCts.Token);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    /// <summary>A task that completes on the next tick (or start/finish).</summary>
    public Task NextTick
    {
        get
        {
            lock (_gate)
            {
                return _tickSignal.Task;
            }
        }
    }

    private async Task RunAsync(TimeSpan startDelay, CancellationToken ct)
    {
        try
        {
            await Task.Delay(startDelay, ct);
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(TickIntervalMs));
            lock (_gate)
            {
                _timer = timer;
            }

            do
            {
                if (!StillPaused(DateTime.UtcNow))
                {
                    Advance();
                }
            }
            while (Status == MatchStatus.Active && await timer.WaitForNextTickAsync(ct));
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "Tick loop for match {MatchId} crashed", Id);
        }
        finally
        {
            lock (_gate)
            {
                _timer = null; // disposed with the loop; SetSpeed must not touch it
            }
        }
    }

    /// <summary>Whether the match is paused, lifting a pause that has lasted longer than <see cref="MaxPause"/>.</summary>
    private bool StillPaused(DateTime now)
    {
        lock (_gate)
        {
            if (_pausedAt is { } since && now - since > MaxPause)
            {
                _pausedAt = null;
                _lastTickAt = now;
            }

            return _pausedAt is not null;
        }
    }

    /// <summary>Score and army so far, for a viewer who joins a running match part-way; null when there is nothing kept (not started, over, or a pick-up game).</summary>
    public MatchSeriesDto? GetSeries()
    {
        lock (_gate)
        {
            return _frameRecorder?.Series();
        }
    }

    /// <summary>Adds the current tick to the recorded frames; seals them when the match is over. Call under the lock.</summary>
    private void RecordFrame()
    {
        if (_frameRecorder is null)
        {
            return;
        }

        _frameRecorder.Add(_sim!.GetSpectatorView(_sim.Tick - 1));
        if (_sim.Status == MatchStatus.Completed)
        {
            _frames = _frameRecorder.Finish(Id, _map!, Rules.Version);
            _frameRecorder = null;
        }
    }

    /// <summary>One server-played bot's part of a tick: what it sees, then what it decided (null if it failed).</summary>
    private sealed class BotTurn(int slot, IBotStrategy bot, string kind, BotContext context)
    {
        public int Slot { get; } = slot;
        public IBotStrategy Bot { get; } = bot;
        public string Kind { get; } = kind;
        public BotContext Context { get; } = context;
        public IReadOnlyList<CommandRequest>? Commands { get; set; }
    }

    /// <summary>What each server-played bot sees this tick. Call under the lock.</summary>
    private List<BotTurn> ServerBotViews()
    {
        var turns = new List<BotTurn>();
        for (var slot = 0; slot < _seatBots.Count; slot++)
        {
            if (_seatBots[slot] is not { } bot)
            {
                continue;
            }

            // Tag failures with the kind of bot, never a player's name: a Block Bot is named after its player.
            var kind = _seats[slot].IsHouseBot ? bot.Name : "block-bot";
            try
            {
                turns.Add(new BotTurn(slot, bot, kind, new BotContext(_sim!.GetPlayerView(slot), _map!, RulesDto)));
            }
            catch (Exception ex)
            {
                ServerBotFailed(kind, ex);
            }
        }

        return turns;
    }

    /// <summary>The bots decide, without the lock: each reads only its own view and its own memory.</summary>
    private void ThinkServerBots(List<BotTurn> turns)
    {
        foreach (var turn in turns)
        {
            try
            {
                turn.Commands = turn.Bot.Decide(turn.Context);
            }
            catch (Exception ex)
            {
                ServerBotFailed(turn.Kind, ex);
            }
        }
    }

    /// <summary>Queues the bots' orders in seat order. Call under the lock.</summary>
    private void SubmitServerBots(List<BotTurn> turns)
    {
        foreach (var turn in turns)
        {
            if (turn.Commands is not { } commands)
            {
                continue;
            }

            try
            {
                var boosted = ServerBotBoosted(turn.Slot, turn.Bot);
                if (commands.Count > 0)
                {
                    _sim!.Submit(turn.Slot, commands.Take(_sim.Config.MaxCommandsPerSubmit).ToList(), boosted);
                }
            }
            catch (Exception ex)
            {
                ServerBotFailed(turn.Kind, ex);
            }
        }
    }

    private void ServerBotFailed(string kind, Exception ex)
    {
        _logger.LogWarning(ex, "Server-played bot {Bot} failed in match {MatchId}", kind, Id);
        _metrics.ServerBotFailed(kind);
    }

    /// <summary>Keeps one of the old customs for this player (<see cref="GameSimulation.Keep"/>).</summary>
    public TraditionResult KeepTradition(Guid playerId, Tradition tradition)
    {
        lock (_gate)
        {
            var slot = _sim?.SlotOf(playerId) ?? -1;
            return slot < 0 ? TraditionResult.NotRunning : _sim!.Keep(slot, tradition);
        }
    }

    // The last tick of the serum for server-played bots that took it, by slot.
    private readonly Dictionary<int, int> _serverBotSerumUntil = [];

    /// <summary>A server-played bot takes the serum when it asks (once a match, like anyone); its orders are boosted while it lasts.</summary>
    private bool ServerBotBoosted(int slot, IBotStrategy bot)
    {
        if (bot is ISerumTaker { WantsSerum: true } && !_serverBotSerumUntil.ContainsKey(slot) && _sim!.Boost(slot) is { } until)
        {
            _serverBotSerumUntil[slot] = until;
        }

        return _serverBotSerumUntil.TryGetValue(slot, out var last) && _sim!.Tick <= last;
    }

    private void Signal()
    {
        TaskCompletionSource previous;
        lock (_gate)
        {
            previous = _tickSignal;
            _tickSignal = NewSignal();
        }

        previous.TrySetResult();
    }

    private void OnCompleted()
    {
        _logger.LogInformation("Match {MatchId} finished at tick {Tick}: {Outcome}", Id, _sim!.Tick, _sim.Outcome);
        _metrics.MatchCompleted(IsExhibition, _sim.Outcome);
        Completed?.Invoke(this);
    }

    private static TaskCompletionSource NewSignal() => new(TaskCreationOptions.RunContinuationsAsynchronously);
}
