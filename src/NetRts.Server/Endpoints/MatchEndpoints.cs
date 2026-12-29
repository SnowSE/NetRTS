using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using NetRts.Bots;
using NetRts.Engine;
using NetRts.Protocol;
using NetRts.Server.Auth;
using NetRts.Server.Data;
using NetRts.Server.Matches;

namespace NetRts.Server.Endpoints;

public static class MatchEndpoints
{
    private const string SerumHeader = "X-SUPERPOWER-SUPERSERUM";

    internal sealed record SerumRequest(string? IfGrenadeThrown);

    /// <summary>An old custom: the question its request must answer, and what the server says back.</summary>
    private sealed record Custom(Tradition Tradition, string Asks, string Answer, string Unanswered, string Kept, string MissingCode, string Missing, string AlreadyCode, string Already);

    private static readonly Dictionary<string, Custom> Customs = new(StringComparer.OrdinalIgnoreCase)
    {
        ["bell"] = new(Tradition.Bell, "forWhomItTolls", "thee", "Ask not for whom the bell tolls.", "It tolls for thee.",
            "NO_BELL", "You have no bell to ring.", "BELL_RUNG", "The rope snapped."),
        ["homecoming"] = new(Tradition.Homecoming, "whoAreWe", "badgers", "Who are we?", "Once a Badger, always a Badger.",
            "NO_HOUSING", "Nobody has anywhere to come home to.", "ALREADY_PLEDGED", "You only come home once."),
    };

    public static void MapMatchEndpoints(this IEndpointRouteBuilder app)
    {
        var matches = app.MapGroup("/api/v1/matches").WithTags("Matches");

        matches.MapPost("/", async (CreateMatchRequest request, ClaimsPrincipal user, MatchManager manager, NetRtsDb db, IOptions<DiscordOptions> discord, CancellationToken ct) =>
            {
                var host = manager.Create(await Accounts.SeatForAsync(db, discord.Value, user, ct), request);
                return Results.Created($"/api/v1/matches/{host.Id}", host.ToSummary());
            })
            .RequireAuthorization()
            .Produces<MatchSummaryDto>(201)
            .ProducesErrors()
            .WithSummary("Create a practice match (you take slot 0). Optionally fill seats with house bots; it starts when full.");

        matches.MapGet("/", (MatchManager manager, LeagueMatchManager leagues, MatchStatus? status) =>
                leagues.All.Select(leagues.ToSummary).Concat(manager.Listed.Select(m => m.ToSummary()))
                    .Where(m => status is null || m.Status == status).ToList())
            .WithSummary("Matches currently in memory: waiting for players, running, or recently finished. League matches come first.");

        matches.MapGet("/history", History)
            .WithSummary("Recently completed matches from the archive, optionally only one category.");

        matches.MapGet("/archive", Archive)
            .WithSummary("Every finished match, a page at a time, newest first. ?player= keeps matches with a bot or verified owner whose name contains it; separate names with commas to find matches with all of them.");

        matches.MapGet("/{matchId:guid}", async (Guid matchId, MatchManager manager, LeagueMatchManager leagues, NetRtsDb db, CancellationToken ct) =>
            {
                if (leagues.Find(matchId) is { } league)
                {
                    return Results.Ok(leagues.ToSummary(league));
                }

                if (manager.Get(matchId) is { } host)
                {
                    return Results.Ok(host.ToSummary());
                }

                var record = await Archived(db, matchId, ct);
                return record is null ? ApiErrors.NotFound("Match") : Results.Text(record.SummaryJson, "application/json");
            })
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("One match's summary.");

        matches.MapGet("/named/{name}", async (string name, MatchManager manager, LeagueMatchManager leagues, NetRtsDb db, CancellationToken ct) =>
            {
                if (!MatchManager.IsValidName(name))
                {
                    return ApiErrors.NotFound("Match");
                }

                if (leagues.Named(name) is { } league)
                {
                    return Results.Ok(leagues.ToSummary(league));
                }

                // A name belongs to one unfinished match at a time; after that it can be reused, so prefer
                // the unfinished one, then the newest.
                var live = manager.Listed.Where(m => string.Equals(m.Name, name, StringComparison.OrdinalIgnoreCase)).ToList();
                if ((live.FirstOrDefault(m => m.Status != MatchStatus.Completed) ?? live.FirstOrDefault()) is { } host)
                {
                    return Results.Ok(host.ToSummary());
                }

                var needle = $"\"name\":\"{name.ToLowerInvariant()}\"";
                var json = await db.Matches.AsNoTracking()
                    .Where(m => m.SummaryJson.ToLower().Contains(needle))
                    .OrderByDescending(m => m.CompletedAt)
                    .Select(m => m.SummaryJson)
                    .FirstOrDefaultAsync(ct);
                return json is null ? ApiErrors.NotFound("Match") : Results.Text(json, "application/json");
            })
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("The match with this name: the one waiting or running, otherwise the most recent.");

        matches.MapPost("/{matchId:guid}/join", async (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues, NetRtsDb db, IOptions<DiscordOptions> discord, CancellationToken ct) =>
            {
                var seat = await Accounts.SeatForAsync(db, discord.Value, user, ct);
                return leagues.Find(matchId) is { } league
                    ? Results.Ok(leagues.ToSummary(leagues.Join(league.Id, seat)))
                    : Results.Ok(manager.Join(matchId, seat).ToSummary());
            })
            .RequireAuthorization()
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Take a seat in a waiting match. League matches (preseason, season, championship) take Discord-verified bots, one per person, at any time until closed: join once per round you want to play (you play the next round to be split), and keep using the same match id.");

        matches.MapPost("/{matchId:guid}/speed", (Guid matchId, MatchSpeedRequest request, MatchManager manager, LeagueMatchManager leagues) =>
                Results.Ok(manager.SetSpeed(NotLeague(matchId, leagues), request).ToSummary()))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Change a running match's tick interval or pause it. Only for matches with at most one real player; anyone watching may do it.");

        matches.MapPost("/{matchId:guid}/step", (Guid matchId, MatchManager manager, LeagueMatchManager leagues) =>
                Results.Ok(manager.Step(NotLeague(matchId, leagues)).ToSummary()))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Run one tick of a paused match.");

        matches.MapPost("/{matchId:guid}/leave", (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues) =>
                leagues.Find(matchId) is { } league
                    ? Results.Ok(leagues.ToSummary(leagues.Leave(league.Id, user.PlayerId())))
                    : Results.Ok(manager.Leave(matchId, user.PlayerId()).ToSummary()))
            .RequireAuthorization()
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Give up your seat in a match that hasn't started (in a league match: your place in its next round, until that round is split).");

        matches.MapGet("/{matchId:guid}/map", async (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues, NetRtsDb db, CancellationToken ct) =>
            {
                matchId = HeatOfCaller(matchId, user, leagues);
                if (manager.Get(matchId) is { } host)
                {
                    return host.Map is { } map
                        ? Results.Ok(map)
                        : NotStarted("The map is generated when the match starts.");
                }

                // Maps are deterministic, so archived matches can be regenerated from their settings.
                var record = await Archived(db, matchId, ct);
                if (record is null)
                {
                    return ApiErrors.NotFound("Match");
                }

                var summary = JsonSerializer.Deserialize<MatchSummaryDto>(record.SummaryJson, NetRtsClient.JsonOptions)!;
                return Results.Ok(MapGenerator.Generate(record.MapWidth, record.MapHeight, record.Seed, summary.Players.Count, summary.GrubPercent ?? 100).ToDto());
            })
            .Produces<MapDto>()
            .ProducesErrors()
            .WithSummary("Terrain and start positions (public knowledge).");

        matches.MapGet("/{matchId:guid}/rules", async (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues, NetRtsDb db,
                IOptions<NetRtsOptions> options, CancellationToken ct) =>
            {
                var league = leagues.Find(matchId) is not null;
                matchId = HeatOfCaller(matchId, user, leagues);
                if (manager.Get(matchId) is { } host)
                {
                    return Results.Ok(host.RulesDto);
                }

                if (league)
                {
                    return Results.Ok(options.Value.RuleSet.ToDto());   // its rounds are played under the server's rules
                }

                var record = await Archived(db, matchId, ct);
                if (record is null)
                {
                    return ApiErrors.NotFound("Match");
                }

                var rules = record.RulesVersion is null ? GameRules.Classic : GameRules.ByVersion(record.RulesVersion);
                return rules is null
                    ? ApiErrors.Error(404, "RULES_RETIRED", "This match was played under draft rules that have since changed.")
                    : Results.Ok(rules.ToDto());
            })
            .Produces<RulesDto>()
            .ProducesErrors()
            .WithSummary("The rules this match is played under: what GET /api/v1/rules says, for this match's rule set (see the match's settings.rules).");

        matches.MapGet("/{matchId:guid}/state", GetState)
            .RequireAuthorization()
            .Produces<GameStateDto>()
            .ProducesErrors()
            .WithSummary("Your fog-of-war view. Pass waitForTick=N to long-poll until tick N has been simulated.");

        matches.MapPost("/{matchId:guid}/commands", (Guid matchId, SubmitCommandsRequest request, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues, HttpContext http) =>
            {
                var host = LiveParticipantMatch(manager, HeatOfCaller(matchId, user, leagues), user);
                if (host.Status == MatchStatus.Waiting)
                {
                    return NotStarted();
                }

                if (request.Commands is null || request.Commands.Count == 0)
                {
                    return ApiErrors.Error(400, "NO_COMMANDS", "Send at least one command.");
                }

                return Results.Ok(host.Submit(user.PlayerId(), request.Commands, http.Request.Headers[SerumHeader].FirstOrDefault()));
            })
            .RequireAuthorization()
            .Produces<SubmitCommandsResponse>()
            .ProducesErrors()
            .WithSummary("Queue commands. Each is validated now and executed on an upcoming tick (100 per tick, FIFO).");

        matches.MapDelete("/{matchId:guid}/commands", (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues) =>
                Results.Ok(new { cleared = LiveParticipantMatch(manager, HeatOfCaller(matchId, user, leagues), user).ClearQueue(user.PlayerId()) ?? 0 }))
            .RequireAuthorization()
            .WithSummary("Drop every command still waiting in your queue.");

        matches.MapPost("/{matchId:guid}/surrender", (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues) =>
                LiveParticipantMatch(manager, HeatOfCaller(matchId, user, leagues), user) is var host && host.Surrender(user.PlayerId())
                    ? Results.Ok(host.ToSummary())
                    : ApiErrors.Error(409, "MATCH_NOT_ACTIVE", "The match is not in progress."))
            .RequireAuthorization()
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Concede. Your units and buildings are removed. Returns the match, with its outcome if it ended.");

        matches.MapGet("/{matchId:guid}/superpower/superserum", (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues) =>
                Results.Text(LiveParticipantMatch(manager, HeatOfCaller(matchId, user, leagues), user).IssueSerum(user.PlayerId())))
            .RequireAuthorization()
            .ExcludeFromDescription();

        matches.MapPost("/{matchId:guid}/superpower/superserum", async (Guid matchId, [FromBody] SerumRequest? request, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues, MatchAnnouncer announcer, CancellationToken ct) =>
            {
                var host = LiveParticipantMatch(manager, HeatOfCaller(matchId, user, leagues), user);
                if (!string.Equals(request?.IfGrenadeThrown?.Trim(), "jump on it", StringComparison.OrdinalIgnoreCase))
                {
                    return ApiErrors.Error(400, "INVALID_REQUEST", "Everybody else ran.");
                }

                if (host.Status == MatchStatus.Waiting)
                {
                    return NotStarted();
                }

                var (outcome, untilTick) = host.TakeSerum(user.PlayerId());
                if (outcome == SerumOutcome.Taken && host.Seats.FirstOrDefault(s => s.PlayerId == user.PlayerId()) is { } seat)
                {
                    await announcer.SerumTakenAsync(seat, ct);
                }

                return outcome switch
                {
                    SerumOutcome.Taken => Results.Ok(new { message = "Not a perfect soldier, but a good man.", untilTick }),
                    SerumOutcome.NotIssued => ApiErrors.Error(409, "NOT_SELECTED", "Is this a test?"),
                    SerumOutcome.AlreadyTaken => ApiErrors.Error(410, "SERUM_GONE", "There's no more serum. Erskine took the formula with him."),
                    _ => ApiErrors.Error(409, "MATCH_NOT_ACTIVE", "The match is not in progress."),
                };
            })
            .RequireAuthorization()
            .ExcludeFromDescription();

        matches.MapPost("/{matchId:guid}/traditions/{name}", (Guid matchId, string name, [FromBody] Dictionary<string, JsonElement>? answers, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues) =>
            {
                if (!Customs.TryGetValue(name, out var custom))
                {
                    return ApiErrors.Error(404, "NOT_FOUND", "Nobody here remembers that one.");
                }

                var host = LiveParticipantMatch(manager, HeatOfCaller(matchId, user, leagues), user);
                var said = answers?.FirstOrDefault(a => string.Equals(a.Key, custom.Asks, StringComparison.OrdinalIgnoreCase)).Value;
                if (said is not { ValueKind: JsonValueKind.String } || !string.Equals(said.Value.GetString()?.Trim(), custom.Answer, StringComparison.OrdinalIgnoreCase))
                {
                    return ApiErrors.Error(400, "INVALID_REQUEST", custom.Unanswered);
                }

                if (host.Status == MatchStatus.Waiting)
                {
                    return NotStarted();
                }

                return host.KeepTradition(user.PlayerId(), custom.Tradition) switch
                {
                    TraditionResult.Kept => Results.Ok(new { message = custom.Kept }),
                    TraditionResult.Missing => ApiErrors.Error(409, custom.MissingCode, custom.Missing),
                    TraditionResult.Already => ApiErrors.Error(410, custom.AlreadyCode, custom.Already),
                    _ => ApiErrors.Error(409, "MATCH_NOT_ACTIVE", "The match is not in progress."),
                };
            })
            .RequireAuthorization()
            .ExcludeFromDescription();

        matches.MapGet("/{matchId:guid}/result", async (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues, NetRtsDb db, CancellationToken ct) =>
            {
                matchId = HeatOfCaller(matchId, user, leagues);
                if (manager.Get(matchId) is { } host)
                {
                    return host.GetResult() is { } result
                        ? Results.Ok(result)
                        : ApiErrors.Error(409, "MATCH_NOT_COMPLETED", "The match is still in progress.");
                }

                var record = await Archived(db, matchId, ct);
                return record is null ? ApiErrors.NotFound("Match") : Results.Text(record.ResultJson, "application/json");
            })
            .Produces<MatchResultDto>()
            .ProducesErrors()
            .WithSummary("Winner, end reason and score breakdown of a finished match.");

        matches.MapGet("/{matchId:guid}/replay", async (Guid matchId, ClaimsPrincipal user, MatchManager manager, LeagueMatchManager leagues, NetRtsDb db, CancellationToken ct) =>
            {
                matchId = HeatOfCaller(matchId, user, leagues);
                if (manager.Get(matchId) is { } host)
                {
                    return host.GetReplay() is { } replay
                        ? Results.Ok(replay)
                        : ApiErrors.Error(409, "MATCH_NOT_COMPLETED", "Replays are available once the match ends.");
                }

                var record = await Archived(db, matchId, ct);
                return record is null ? ApiErrors.NotFound("Match") : Results.Text(record.ReplayJson, "application/json");
            })
            .Produces<ReplayDto>()
            .ProducesErrors()
            .WithSummary("Seed plus every executed command: enough to re-simulate the match exactly.");

        matches.MapGet("/{matchId:guid}/frames", async (Guid matchId, HttpContext http, ReplayFrameStore frames, CancellationToken ct) =>
            {
                var (status, manifest) = await frames.ManifestAsync(matchId, ct);
                return status switch
                {
                    FramesStatus.Ok => Brotli(http, manifest!, "application/json"),
                    FramesStatus.NotCompleted => ApiErrors.Error(409, "MATCH_NOT_COMPLETED", "Frames are available once the match ends."),
                    FramesStatus.Unavailable => ApiErrors.Error(409, "FRAMES_UNAVAILABLE",
                        "This match was played before frames were recorded, under rules that have changed since, so it can't be shown frame by frame. Its replay is still available."),
                    _ => ApiErrors.NotFound("Match"),
                };
            })
            .Produces<ReplayFramesDto>()
            .ProducesErrors()
            .WithSummary("How to play a finished match back tick by tick: its map, its play-by-play and how many chunks of frames there are.");

        matches.MapGet("/{matchId:guid}/frames/{index:int}", async (Guid matchId, int index, HttpContext http, ReplayFrameStore frames, CancellationToken ct) =>
                await frames.ChunkAsync(matchId, index, ct) is { } chunk
                    ? Brotli(http, chunk, "application/x-ndjson")
                    : ApiErrors.NotFound("Frames"))
            .Produces(200, contentType: "application/x-ndjson")
            .ProducesErrors()
            .WithSummary("One chunk of a finished match's frames: a SpectatorStateDto per line, from tick index × chunkTicks.");

        matches.MapGet("/{matchId:guid}/spectate", (Guid matchId, MatchManager manager, LeagueMatchManager leagues, int? sinceTick, bool? fog) =>
            {
                var host = manager.Get(NotLeague(matchId, leagues));
                if (host is null)
                {
                    return ApiErrors.NotFound("Live match");
                }

                return host.GetSpectatorView(sinceTick, fog ?? false) is { } view
                    ? Results.Ok(view)
                    : NotStarted();
            })
            .Produces<SpectatorStateDto>()
            .ProducesErrors()
            .WithSummary("Omniscient view of a live match for spectators.");

        matches.MapGet("/{matchId:guid}/series", (Guid matchId, MatchManager manager) =>
                manager.Get(matchId)?.GetSeries() is { } series ? Results.Ok(series) : ApiErrors.NotFound("Live match"))
            .Produces<MatchSeriesDto>()
            .ProducesErrors()
            .WithSummary("A running match's score and army so far, a sample every few ticks (a finished match has it in /frames).");

        matches.MapGet("/{matchId:guid}/standings", (Guid matchId, MatchManager manager, LeagueMatchManager leagues) =>
                leagues.Find(matchId) is { } league ? Results.Ok(leagues.Standings(league))
                : manager.Get(matchId) is { } host ? Results.Ok(new[] { LeagueMatchManager.StandingsOf(host) })
                : ApiErrors.NotFound("Live match"))
            .Produces<IReadOnlyList<HeatStandingsDto>>()
            .ProducesErrors()
            .WithSummary("Live scoreboard: for a league match, one table per heat (with the points each player would earn); otherwise one table.");

        matches.MapGet("/{matchId:guid}/spectate/stream", SpectateStream)
            .Produces(200, contentType: "text/event-stream")
            .ProducesErrors()
            .WithSummary("Server-sent events: one spectator snapshot per tick until the match ends (gzip if the client accepts it). Add ?fog=true for what each player can see.");

        // Running a league match: admins, and the league runners they pick (who's done what is logged).
        var league = app.MapGroup("/api/v1/admin/matches").WithTags("Admin").RequireAuthorization(Accounts.LeagueRunnerPolicy)
            .AddEndpointFilter(async (context, next) =>
            {
                var http = context.HttpContext;
                http.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("NetRts.Server.League")
                    .LogInformation("League: {Method} {Path} by {Name} ({AccountId})",
                        http.Request.Method, http.Request.Path.Value, http.User.FindFirstValue(ClaimTypes.Name), http.User.AccountId());
                return await next(context);
            });

        // Taking a bot out and calling a match off stay with the admins: a runner may well have a bot in it.
        var admin = app.MapGroup("/api/v1/admin/matches").WithTags("Admin").RequireAuthorization(Accounts.AdminPolicy);

        league.MapPost("/", (CreateLeagueMatchRequest request, ClaimsPrincipal user, LeagueMatchManager leagues, MatchAnnouncer announcer) =>
            {
                var match = leagues.Create(request);
                announcer.LeagueMatchOpened(match, user.FindFirstValue(ClaimTypes.Name));
                return Results.Created($"/api/v1/matches/{match.Id}", leagues.ToSummary(match));
            })
            .Produces<MatchSummaryDto>(201)
            .ProducesErrors()
            .WithSummary("Create a preseason, season or championship match for verified bots to join (admins and league runners, signed in on the website).");

        league.MapPost("/{matchId:guid}/heats", (Guid matchId, SplitHeatsRequest request, LeagueMatchManager leagues) =>
                leagues.ToSummary(leagues.Split(matchId, request.Sizes)))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Shuffle everyone into heats of these sizes (they must add up to everyone who joined). Again to reshuffle.");

        league.MapDelete("/{matchId:guid}/heats", (Guid matchId, LeagueMatchManager leagues) => leagues.ToSummary(leagues.Unsplit(matchId)))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Undo the split and reopen the match to new players.");

        league.MapPost("/{matchId:guid}/start", (Guid matchId, LeagueMatchManager leagues) => leagues.ToSummary(leagues.Start(matchId)))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Start every heat of the split round at once.");

        league.MapPost("/{matchId:guid}/end-round", (Guid matchId, LeagueMatchManager leagues) => leagues.ToSummary(leagues.EndRound(matchId)))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("End the round being played: each heat still going ends on its next tick, scored as at its tick limit (highest score wins).");

        league.MapPost("/{matchId:guid}/close", async (Guid matchId, LeagueMatchManager leagues, LeagueFinalizer finalizer, CancellationToken ct) =>
            {
                var match = leagues.Close(matchId);
                await finalizer.FinishAsync(match, TimeSpan.FromSeconds(15), ct);
                return leagues.ToSummary(match);
            })
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Close a league match when no round is being played (a split round is dropped): no more rounds, its points go on the ladder (each bot's heats less its lowest), and the results are posted.");

        admin.MapDelete("/{matchId:guid}/players/{playerId:guid}", (Guid matchId, Guid playerId, LeagueMatchManager leagues) =>
                leagues.ToSummary(leagues.Remove(matchId, playerId)))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Take a bot out of the match (and out of its heat, if split).");

        admin.MapDelete("/{matchId:guid}", (Guid matchId, LeagueMatchManager leagues) => leagues.ToSummary(leagues.Cancel(matchId)))
            .Produces<MatchSummaryDto>()
            .ProducesErrors()
            .WithSummary("Call off a league match that hasn't started.");

        app.MapPost("/api/v1/exhibitions", (CreateExhibitionRequest request, MatchManager manager) =>
            {
                var host = manager.CreateExhibition(request);
                return Results.Created($"/api/v1/matches/{host.Id}", host.ToSummary());
            })
            .RequireRateLimiting(RateLimits.Exhibition)
            .WithTags("Matches")
            .Produces<MatchSummaryDto>(201)
            .ProducesErrors()
            .WithSummary("Start a house-bot-vs-house-bot match to watch.");
    }

    /// <summary>
    /// Sends stored Brotli-compressed bytes as they are when the client accepts Brotli, decompressed
    /// otherwise. Recorded frames never change, so they can be cached for good.
    /// </summary>
    private static IResult Brotli(HttpContext http, byte[] data, string contentType)
    {
        http.Response.Headers.Vary = "Accept-Encoding";
        http.Response.Headers.CacheControl = "public, max-age=31536000, immutable";
        if (http.Request.Headers.AcceptEncoding.ToString().Contains("br", StringComparison.OrdinalIgnoreCase))
        {
            http.Response.Headers.ContentEncoding = "br";
            return Results.Bytes(data, contentType);
        }

        return Results.Bytes(ReplayFrameRecorder.Decompress(data), contentType);
    }

    private static async Task<IResult> GetState(
        Guid matchId,
        ClaimsPrincipal user,
        MatchManager manager,
        LeagueMatchManager leagues,
        IOptions<NetRtsOptions> options,
        CancellationToken ct,
        int? waitForTick = null,
        int? sinceTick = null)
    {
        // A league match: wait (when long-polling) for the admin to start the round, then use this bot's
        // heat. Waiting for tick 0 after a heat has finished means waiting for the next round.
        if (leagues.Find(matchId) is { } league)
        {
            var wait = waitForTick is null ? TimeSpan.Zero : TimeSpan.FromSeconds(options.Value.MaxLongPollSeconds);
            var heat = await leagues.HeatForAsync(league, user.PlayerId(), nextGame: waitForTick == 0, wait, ct);
            if (heat is null)
            {
                return NotStarted("The admin hasn't started the next round yet. Long-poll with waitForTick=0 to wait for it.");
            }

            matchId = heat.Id;
        }

        var host = LiveParticipantMatch(manager, matchId, user);
        if (waitForTick is { } tick)
        {
            await host.WaitForTickAsync(tick, TimeSpan.FromSeconds(options.Value.MaxLongPollSeconds), ct);
        }

        return host.GetPlayerView(user.PlayerId(), sinceTick) is { } view
            ? Results.Ok(view)
            : NotStarted("The match hasn't started yet. Long-poll with waitForTick=0 to wait for it.");
    }

    private static async Task SpectateStream(Guid matchId, bool? fog, MatchManager manager, HttpContext context, CancellationToken ct)
    {
        var host = manager.Get(matchId);
        if (host is null)
        {
            context.Response.StatusCode = 404;
            await context.Response.WriteAsJsonAsync(new ApiErrorDto { Code = "NOT_FOUND", Message = "Live match not found." }, ct);
            return;
        }

        context.Response.Headers.ContentType = "text/event-stream";
        context.Response.Headers.CacheControl = "no-cache";
        context.Response.Headers["X-Accel-Buffering"] = "no";
        // A frame of a big match is hundreds of kilobytes of JSON and a few of gzip. Each tick's frame is
        // serialized and deflated once (SpectatorFrame) and those bytes go to everyone watching.
        var gzip = SpectatorStreamWriter.AcceptsGzip(context.Request);
        context.Response.Headers.Vary = "Accept-Encoding";
        if (gzip)
        {
            context.Response.Headers.ContentEncoding = "gzip";
        }

        var writer = new SpectatorStreamWriter(context.Response.Body, gzip);
        var lastTick = -1;
        (int, bool) lastSpeed = default;
        (MatchStatus, int) lastStanding = default;
        while (!ct.IsCancellationRequested)
        {
            var next = host.NextTick;
            var frame = host.GetSpectatorFrame(lastTick < 0 ? null : lastTick, fog ?? false);
            // A new tick, a speed change or pause, or a surrender between ticks (the match over, or one player
            // out), which other spectators should see straight away.
            var standing = frame is null ? default : (frame.Status, frame.Eliminated);
            if (frame is not null && (frame.Tick != lastTick || (frame.TickIntervalMs, frame.Paused) != lastSpeed || standing != lastStanding))
            {
                lastSpeed = (frame.TickIntervalMs, frame.Paused);
                lastStanding = standing;
                await writer.WriteAsync(frame, ct);
                lastTick = frame.Tick;
                if (frame.Status == MatchStatus.Completed)
                {
                    await writer.FinishAsync(ct);
                    return;
                }
            }

            try
            {
                await next.WaitAsync(TimeSpan.FromSeconds(15), ct);
            }
            catch (TimeoutException)
            {
                await writer.WriteAsync(SpectatorFrame.KeepAlive, ct);
            }
        }
    }

    private static async Task<IReadOnlyList<MatchSummaryDto>> History(NetRtsDb db, CancellationToken ct, int limit = 20, MatchCategory? category = null)
    {
        var rows = await db.Matches.AsNoTracking()
            .Where(m => category == null || m.Category == category)
            .OrderByDescending(m => m.CompletedAt)
            .Take(Math.Clamp(limit, 1, 100))
            .Select(m => m.SummaryJson)
            .ToListAsync(ct);
        return rows.Select(json => JsonSerializer.Deserialize<MatchSummaryDto>(json, NetRtsClient.JsonOptions)!).ToList();
    }

    private static async Task<MatchArchivePageDto> Archive(NetRtsDb db, IOptions<DiscordOptions> discord, CancellationToken ct,
        int skip = 0, int limit = 25, MatchCategory? category = null, string? player = null)
    {
        skip = Math.Max(0, skip);
        limit = Math.Clamp(limit, 1, 100);
        var query = db.Matches.AsNoTracking().Where(m => category == null || m.Category == category);

        // Each name must be a bot in the match or its owner at the time; owners are only searchable by
        // the name spectators see beside their bots (verified owners only).
        var anyOwner = !discord.Value.HasServer;
        var names = (player ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(n => n.ToLowerInvariant()).Distinct().Take(4);
        foreach (var name in names)
        {
            query = query.Where(m => db.MatchPlayers.Any(r => r.MatchId == m.Id
                && (db.Players.Any(p => p.Id == r.PlayerId && p.Name.ToLower().Contains(name))
                    || db.Accounts.Any(a => a.Id == r.OwnerAccountId && (anyOwner || a.InServer)
                                            && (a.ServerNickname ?? a.GlobalName ?? a.Username).ToLower().Contains(name)))));
        }

        var total = await query.CountAsync(ct);
        var rows = await query
            .OrderByDescending(m => m.CompletedAt).ThenBy(m => m.Id)
            .Skip(skip).Take(limit)
            .Select(m => m.SummaryJson)
            .ToListAsync(ct);
        return new MatchArchivePageDto
        {
            Total = total,
            Skip = skip,
            Limit = limit,
            Matches = rows.Select(json => JsonSerializer.Deserialize<MatchSummaryDto>(json, NetRtsClient.JsonOptions)!).ToList(),
        };
    }

    /// <summary>409 MATCH_NOT_STARTED, for anything that needs a running match.</summary>
    private static IResult NotStarted(string message = "The match hasn't started yet.") =>
        ApiErrors.Error(409, "MATCH_NOT_STARTED", message);

    private static Task<MatchRecord?> Archived(NetRtsDb db, Guid matchId, CancellationToken ct) =>
        db.Matches.AsNoTracking().FirstOrDefaultAsync(m => m.Id == matchId, ct);

    /// <summary>
    /// League matches are played in heats: a bot's calls on the league match go to its own heat. Others
    /// (spectators) must pick a heat. Ordinary match ids pass through unchanged.
    /// </summary>
    private static Guid HeatOfCaller(Guid matchId, ClaimsPrincipal user, LeagueMatchManager leagues)
    {
        if (leagues.Find(matchId) is not { } league)
        {
            return matchId;
        }

        if (user.TryGetPlayerId(out var playerId))
        {
            if (leagues.StartedHeatOf(league, playerId) is { } heat)
            {
                return heat.Id;
            }

            lock (league.Gate)
            {
                if (league.IsEntered(playerId))
                {
                    throw new MatchException(409, "MATCH_NOT_STARTED", "The admin hasn't started the round you joined yet.");
                }
            }
        }

        return NotLeague(matchId, leagues);
    }

    /// <summary>Spectator calls on a league match must name one of its heats.</summary>
    private static Guid NotLeague(Guid matchId, LeagueMatchManager leagues) =>
        leagues.Find(matchId) is null
            ? matchId
            : throw new MatchException(409, "PICK_A_HEAT", "This match is played in heats; use a heat's id (see heats in GET /api/v1/matches/{id}).");

    private static MatchHost LiveParticipantMatch(MatchManager manager, Guid matchId, ClaimsPrincipal user)
    {
        var host = manager.Get(matchId)
                   ?? throw new MatchException(404, "MATCH_NOT_FOUND", "No live match with that id (finished matches: see /result).");
        if (!host.HasPlayer(user.PlayerId()))
        {
            throw new MatchException(403, "NOT_A_PARTICIPANT", "You are not playing in this match.");
        }

        return host;
    }
}
