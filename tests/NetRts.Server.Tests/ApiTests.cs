using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using NetRts.Bots;
using NetRts.Protocol;

namespace NetRts.Server.Tests;

public class ApiTests(ServerFactory factory) : IClassFixture<ServerFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Registration_returns_a_working_api_key()
    {
        var (client, player) = await factory.NewPlayerAsync();

        Assert.StartsWith("nrts_", player.ApiKey);
        var me = await client.GetMeAsync(Ct);
        Assert.Equal(player.PlayerId, me.PlayerId);
        Assert.Equal(1200, me.Rating);
    }

    [Theory]
    [InlineData("ab", "INVALID_NAME")]
    [InlineData("has space", "INVALID_NAME")]
    [InlineData("house-rusher", "INVALID_NAME")]
    public async Task Registration_rejects_bad_names(string name, string code)
    {
        var response = await factory.CreateClient().PostAsJsonAsync("/api/v1/players", new RegisterPlayerRequest { Name = name }, Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(code, (await response.ErrorAsync()).Code);
    }

    [Fact]
    public async Task Registration_rejects_taken_names_case_insensitively()
    {
        var (_, player) = await factory.NewPlayerAsync();

        var response = await factory.CreateClient().PostAsJsonAsync("/api/v1/players", new RegisterPlayerRequest { Name = player.Name.ToUpperInvariant() }, Ct);

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
        Assert.Equal("NAME_TAKEN", (await response.ErrorAsync()).Code);
    }

    [Fact]
    public async Task Game_endpoints_require_a_valid_api_key()
    {
        var (owner, _) = await factory.NewPlayerAsync();
        var match = await owner.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var anonymous = factory.CreateClient();

        var noKey = await anonymous.GetAsync($"/api/v1/matches/{match.MatchId}/state", Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, noKey.StatusCode);
        Assert.Equal("UNAUTHORIZED", (await noKey.ErrorAsync()).Code);

        anonymous.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", "nrts_not-a-real-key");
        var badKey = await anonymous.GetAsync($"/api/v1/matches/{match.MatchId}/state", Ct);
        Assert.Equal(HttpStatusCode.Unauthorized, badKey.StatusCode);
    }

    [Fact]
    public async Task Players_cannot_see_or_command_matches_they_are_not_in()
    {
        var (owner, ownerInfo) = await factory.NewPlayerAsync();
        var (intruder, _) = await factory.NewPlayerAsync();
        var match = await owner.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);

        var ex = await Assert.ThrowsAsync<NetRtsApiException>(() => intruder.GetStateAsync(match.MatchId, ct: Ct));
        Assert.Equal(HttpStatusCode.Forbidden, ex.Status);
        Assert.Equal("NOT_A_PARTICIPANT", ex.Code);

        // The old test-only impersonation header must not work.
        var http = factory.CreateClient();
        http.DefaultRequestHeaders.Add("X-Test-Player-Id", ownerInfo.PlayerId.ToString());
        Assert.Equal(HttpStatusCode.Unauthorized, (await http.GetAsync($"/api/v1/matches/{match.MatchId}/state", Ct)).StatusCode);
    }

    [Fact]
    public async Task A_match_against_a_house_bot_starts_immediately_with_fog_applied()
    {
        var (client, player) = await factory.NewPlayerAsync();

        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["balanced"], Settings = new MatchSettingsDto { Seed = 5 } }, Ct);

        Assert.Equal(MatchStatus.Active, match.Status);
        Assert.Equal(2, match.Players.Count);
        Assert.True(match.Players[1].IsHouseBot);

        var map = await client.GetMapAsync(match.MatchId, Ct);
        Assert.Equal(64, map.Width);
        Assert.Equal(2, map.StartPositions.Count);

        var state = await client.GetStateAsync(match.MatchId, ct: Ct);
        Assert.Equal(player.PlayerId, state.You.PlayerId);
        Assert.Equal(0, state.Tick);
        Assert.All(state.Units, u => Assert.Equal(0, u.Owner));
        Assert.Equal(1000, state.TickIntervalMs);
    }

    [Fact]
    public async Task Commands_are_validated_on_submit_and_executed_on_the_next_tick()
    {
        var (client, _) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var state = await client.GetStateAsync(match.MatchId, ct: Ct);
        var worker = state.Units.First(u => u.Type == UnitType.Worker);

        var response = await client.SubmitAsync(match.MatchId,
        [
            new CommandRequest { Type = CommandType.Move, UnitIds = [worker.Id], X = worker.X + 3, Y = worker.Y },
            new CommandRequest { Type = CommandType.Move, UnitIds = [worker.Id], X = 999, Y = 0 },
            new CommandRequest { Type = CommandType.Produce, BuildingId = 999_999, UnitType = UnitType.Worker },
        ], Ct);

        Assert.Equal(1, response.Accepted);
        Assert.Equal("OUT_OF_BOUNDS", response.Results[1].Error!.Code);
        Assert.Equal("BUILDING_NOT_FOUND", response.Results[2].Error!.Code);
        Assert.Equal(1, response.QueueSize);

        factory.Matches.Get(match.MatchId)!.Advance();

        var after = await client.GetStateAsync(match.MatchId, ct: Ct);
        Assert.Equal(1, after.Tick);
        Assert.Equal(worker.X + 1, after.Units.Single(u => u.Id == worker.Id).X);
    }

    [Fact]
    public async Task Malformed_json_gets_a_structured_error()
    {
        var (client, player) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var http = factory.CreateClient();
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", player.ApiKey);

        var response = await http.PostAsync($"/api/v1/matches/{match.MatchId}/commands",
            new StringContent("""{"commands":[{"type":"Teleport"}]}""", System.Text.Encoding.UTF8, "application/json"), Ct);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("INVALID_JSON", (await response.ErrorAsync()).Code);
    }

    [Fact]
    public async Task Oversized_requests_get_a_structured_error()
    {
        var (client, player) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var http = factory.CreateClient();
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", player.ApiKey);
        var unitIds = string.Join(",", Enumerable.Range(1, 82_000));

        var response = await http.PostAsync($"/api/v1/matches/{match.MatchId}/commands",
            new StringContent($$"""{"commands":[{"type":"Move","unitIds":[{{unitIds}}],"x":5,"y":5}]}""",
                System.Text.Encoding.UTF8, "application/json"), Ct);

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        Assert.Equal("REQUEST_TOO_LARGE", (await response.ErrorAsync()).Code);
    }

    [Fact]
    public async Task Waiting_matches_start_when_the_last_seat_is_filled()
    {
        var (host, _) = await factory.NewPlayerAsync();
        var (guest, guestInfo) = await factory.NewPlayerAsync();
        var (latecomer, _) = await factory.NewPlayerAsync();

        var match = await host.CreateMatchAsync(new CreateMatchRequest(), Ct);
        Assert.Equal(MatchStatus.Waiting, match.Status);

        var notStarted = await Assert.ThrowsAsync<NetRtsApiException>(() => host.GetStateAsync(match.MatchId, ct: Ct));
        Assert.Equal("MATCH_NOT_STARTED", notStarted.Code);
        Assert.Contains(await host.ListMatchesAsync(MatchStatus.Waiting, Ct), m => m.MatchId == match.MatchId);

        var joined = await guest.JoinMatchAsync(match.MatchId, Ct);
        Assert.Equal(MatchStatus.Active, joined.Status);
        var guestSeat = Assert.Single(joined.Players, p => p.Name == guestInfo.Name);
        Assert.Equal(guestSeat.Slot, (await guest.GetStateAsync(match.MatchId, ct: Ct)).You.Slot);

        var full = await Assert.ThrowsAsync<NetRtsApiException>(() => latecomer.JoinMatchAsync(match.MatchId, Ct));
        Assert.Equal(HttpStatusCode.Conflict, full.Status);
    }

    [Fact]
    public async Task Start_positions_are_shuffled_not_handed_out_in_join_order()
    {
        // With a fixed seed the shuffle is repeatable; across seeds the creator lands in different slots.
        var creatorSlots = new HashSet<int>();
        for (var seed = 1; seed <= 12; seed++)
        {
            var (client, me) = await factory.NewPlayerAsync();
            var match = await client.CreateMatchAsync(new CreateMatchRequest
            {
                HouseBots = ["sitter", "sitter", "sitter"],
                MaxPlayers = 4,
                Settings = new MatchSettingsDto { Seed = seed },
            }, Ct);
            creatorSlots.Add(match.Players.Single(p => p.PlayerId == me.PlayerId).Slot);
            Assert.Equal(match.Players.Single(p => p.PlayerId == me.PlayerId).Slot, (await client.GetStateAsync(match.MatchId, ct: Ct)).You.Slot);
        }

        Assert.True(creatorSlots.Count > 1, "the creator always started in the same slot");
    }

    [Fact]
    public async Task Long_polling_returns_as_soon_as_the_requested_tick_is_simulated()
    {
        var (client, _) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);

        var poll = client.GetStateAsync(match.MatchId, waitForTick: 1, ct: Ct);
        await Task.Delay(200, Ct);
        Assert.False(poll.IsCompleted);

        factory.Matches.Get(match.MatchId)!.Advance();

        var state = await poll.WaitAsync(TimeSpan.FromSeconds(5), Ct);
        Assert.Equal(1, state.Tick);
    }

    [Fact]
    public async Task Surrender_ends_the_match_and_the_result_is_archived_and_rated()
    {
        var (winner, winnerInfo) = await factory.NewPlayerAsync();
        var (loser, loserInfo) = await factory.NewPlayerAsync();
        var match = await winner.CreateMatchAsync(new CreateMatchRequest(), Ct);
        var loserSlot = (await loser.JoinMatchAsync(match.MatchId, Ct)).Players.Single(p => p.PlayerId == loserInfo.PlayerId).Slot;
        factory.Matches.Get(match.MatchId)!.Advance(3);

        var afterSurrender = await loser.SurrenderAsync(match.MatchId, Ct);
        Assert.Equal(MatchStatus.Completed, afterSurrender.Status);
        Assert.Equal(winnerInfo.PlayerId, afterSurrender.Outcome!.WinnerId);

        var result = await winner.GetResultAsync(match.MatchId, Ct);
        Assert.Equal(MatchEndReason.Surrender, result.Outcome.Reason);
        Assert.Equal(winnerInfo.PlayerId, result.Outcome.WinnerId);

        var me = await WaitFor(() => winner.GetMeAsync(Ct), p => p.Wins == 1);
        Assert.True(me.Rating > 1200);
        Assert.Equal(1, (await loser.GetMeAsync(Ct)).Losses);

        // Once aged out of memory, everything is served from the archive.
        factory.Matches.Housekeep(DateTime.UtcNow.AddHours(2));
        Assert.Null(factory.Matches.Get(match.MatchId));
        Assert.Equal(winnerInfo.PlayerId, (await winner.GetResultAsync(match.MatchId, Ct)).Outcome.WinnerId);
        var replay = await factory.CreateClient().GetFromJsonAsync<ReplayDto>($"/api/v1/matches/{match.MatchId}/replay", NetRtsClient.JsonOptions, Ct);
        Assert.Equal(loserSlot, Assert.Single(replay!.Surrenders).Slot);
        Assert.Equal(64, (await winner.GetMapAsync(match.MatchId, Ct)).Width);

        var leaderboard = await factory.CreateClient().GetFromJsonAsync<List<LeaderboardEntryDto>>("/api/v1/leaderboard", NetRtsClient.JsonOptions, Ct);
        Assert.Contains(leaderboard!, e => e.PlayerId == winnerInfo.PlayerId && e.Wins == 1);
        Assert.Contains(leaderboard!, e => e.PlayerId == loserInfo.PlayerId && e.Losses == 1);

        var history = await factory.CreateClient().GetFromJsonAsync<List<MatchSummaryDto>>("/api/v1/matches/history", NetRtsClient.JsonOptions, Ct);
        Assert.Contains(history!, m => m.MatchId == match.MatchId);
    }

    [Fact]
    public async Task The_archive_pages_through_finished_matches_and_finds_them_by_bot_or_owner_name()
    {
        var tag = Guid.NewGuid().ToString("N")[..8];
        var owner = factory.ClientFor(await factory.NewAccountAsync(nickname: $"Owner {tag}"));
        var reg = await (await owner.PostAsJsonAsync("/api/v1/account/bots", new RegisterPlayerRequest { Name = $"arc-{tag}" }, Ct))
            .Content.ReadFromJsonAsync<RegisterPlayerResponse>(NetRtsClient.JsonOptions, Ct);
        var mine = new NetRtsClient(factory.CreateClient(), reg!.ApiKey);
        var (rival, rivalInfo) = await factory.NewPlayerAsync($"riv{tag}");

        var played = new List<Guid>();
        for (var i = 0; i < 3; i++)
        {
            var match = await mine.CreateMatchAsync(new CreateMatchRequest(), Ct);
            await rival.JoinMatchAsync(match.MatchId, Ct);
            await rival.SurrenderAsync(match.MatchId, Ct);
            var host = factory.Matches.Get(match.MatchId)!;
            while (!host.Recorded)
            {
                await Task.Delay(20, Ct);
            }

            played.Add(match.MatchId);
        }

        var solo = await mine.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        await mine.SurrenderAsync(solo.MatchId, Ct);
        while (!factory.Matches.Get(solo.MatchId)!.Recorded)
        {
            await Task.Delay(20, Ct);
        }

        var http = factory.CreateClient();
        Task<MatchArchivePageDto?> Page(string query) =>
            http.GetFromJsonAsync<MatchArchivePageDto>($"/api/v1/matches/archive?{query}", NetRtsClient.JsonOptions, Ct);

        // By bot name, case-insensitively, a page at a time, newest first.
        var first = await Page($"player=ARC-{tag}&limit=3");
        Assert.Equal(4, first!.Total);
        Assert.Equal([solo.MatchId, played[2], played[1]], first.Matches.Select(m => m.MatchId));
        var second = await Page($"player=arc-{tag}&limit=3&skip=3");
        Assert.Equal(played[0], Assert.Single(second!.Matches).MatchId);

        // By the verified owner's name, and every comma-separated name must be in the match.
        Assert.Equal(4, (await Page($"player={Uri.EscapeDataString($"owner {tag}")}"))!.Total);
        var both = await Page($"player={Uri.EscapeDataString($"owner {tag}, {rivalInfo.Name}")}");
        Assert.Equal(3, both!.Total);
        Assert.Equal(0, (await Page($"player=arc-{tag},nobody-{tag}"))!.Total);
    }

    [Fact]
    public async Task Matches_can_be_named_and_names_are_unique_until_the_match_ends()
    {
        var (host, _) = await factory.NewPlayerAsync();
        var (other, _) = await factory.NewPlayerAsync();
        var name = $"lab-{Guid.NewGuid():N}"[..12];

        var match = await host.CreateMatchAsync(new CreateMatchRequest { Name = name }, Ct);
        Assert.Equal(name, match.Name);
        Assert.Contains(await other.ListMatchesAsync(MatchStatus.Waiting, Ct), m => m.MatchId == match.MatchId && m.Name == name);

        var taken = await Assert.ThrowsAsync<NetRtsApiException>(() => other.CreateMatchAsync(new CreateMatchRequest { Name = name.ToUpperInvariant() }, Ct));
        Assert.Equal("MATCH_NAME_TAKEN", taken.Code);
        var invalid = await Assert.ThrowsAsync<NetRtsApiException>(() => other.CreateMatchAsync(new CreateMatchRequest { Name = "no spaces" }, Ct));
        Assert.Equal("INVALID_NAME", invalid.Code);

        await other.JoinMatchAsync(match.MatchId, Ct);
        await other.SurrenderAsync(match.MatchId, Ct);
        var again = await other.CreateMatchAsync(new CreateMatchRequest { Name = name, HouseBots = ["sitter"] }, Ct);
        Assert.Equal(name, again.Name);
    }

    [Fact]
    public async Task A_match_can_be_found_by_name_while_live_and_after_it_is_archived()
    {
        var (client, _) = await factory.NewPlayerAsync();
        var http = factory.CreateClient();
        var name = $"find-{Guid.NewGuid():N}"[..12];
        var match = await client.CreateMatchAsync(new CreateMatchRequest { Name = name, HouseBots = ["sitter"] }, Ct);

        var live = await http.GetFromJsonAsync<MatchSummaryDto>($"/api/v1/matches/named/{name.ToUpperInvariant()}", NetRtsClient.JsonOptions, Ct);
        Assert.Equal(match.MatchId, live!.MatchId);
        Assert.Equal(HttpStatusCode.NotFound, (await http.GetAsync("/api/v1/matches/named/no-such-match", Ct)).StatusCode);

        await client.SurrenderAsync(match.MatchId, Ct);
        var host = factory.Matches.Get(match.MatchId)!;
        while (!host.Recorded)
        {
            await Task.Delay(20, Ct);
        }

        factory.Matches.Housekeep(DateTime.UtcNow.AddDays(1));
        Assert.Null(factory.Matches.Get(match.MatchId));
        var archived = await http.GetFromJsonAsync<MatchSummaryDto>($"/api/v1/matches/named/{name}", NetRtsClient.JsonOptions, Ct);
        Assert.Equal(match.MatchId, archived!.MatchId);
        Assert.Equal(name, archived.Name);
    }

    [Fact]
    public async Task Spectators_can_change_the_speed_of_an_exhibition_and_step_it_while_paused()
    {
        var http = factory.CreateClient();
        var created = await http.PostAsJsonAsync("/api/v1/exhibitions", new CreateExhibitionRequest { Bots = ["rusher", "sitter"] }, NetRtsClient.JsonOptions, Ct);
        var match = (await created.Content.ReadFromJsonAsync<MatchSummaryDto>(NetRtsClient.JsonOptions, Ct))!;
        Assert.True(match.SpeedAdjustable);
        var speedUrl = $"/api/v1/matches/{match.MatchId}/speed";
        var stepUrl = $"/api/v1/matches/{match.MatchId}/step";

        var tooFast = await http.PostAsJsonAsync(speedUrl, new MatchSpeedRequest { TickIntervalMs = 1 }, NetRtsClient.JsonOptions, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, tooFast.StatusCode);
        var notPaused = await http.PostAsync(stepUrl, null, Ct);
        Assert.Equal("NOT_PAUSED", (await notPaused.ErrorAsync()).Code);

        var paused = await (await http.PostAsJsonAsync(speedUrl, new MatchSpeedRequest { TickIntervalMs = 250, Paused = true }, NetRtsClient.JsonOptions, Ct))
            .Content.ReadFromJsonAsync<MatchSummaryDto>(NetRtsClient.JsonOptions, Ct);
        Assert.Equal(250, paused!.TickIntervalMs);
        Assert.True(paused.Paused);

        var stepped = await (await http.PostAsync(stepUrl, null, Ct)).Content.ReadFromJsonAsync<MatchSummaryDto>(NetRtsClient.JsonOptions, Ct);
        Assert.Equal(paused.Tick + 1, stepped!.Tick);
        var view = await http.GetFromJsonAsync<SpectatorStateDto>($"/api/v1/matches/{match.MatchId}/spectate", NetRtsClient.JsonOptions, Ct);
        Assert.True(view!.Paused);
        Assert.Equal(250, view.TickIntervalMs);

        var resumed = await (await http.PostAsJsonAsync(speedUrl, new MatchSpeedRequest { Paused = false }, NetRtsClient.JsonOptions, Ct))
            .Content.ReadFromJsonAsync<MatchSummaryDto>(NetRtsClient.JsonOptions, Ct);
        Assert.False(resumed!.Paused);
        Assert.Equal(250, resumed.TickIntervalMs);
    }

    [Fact]
    public async Task Nobody_can_change_the_speed_of_a_match_between_two_players()
    {
        var (host, _) = await factory.NewPlayerAsync();
        var (guest, _) = await factory.NewPlayerAsync();
        var match = await host.CreateMatchAsync(new CreateMatchRequest(), Ct);
        await guest.JoinMatchAsync(match.MatchId, Ct);

        var response = await factory.CreateClient().PostAsJsonAsync($"/api/v1/matches/{match.MatchId}/speed",
            new MatchSpeedRequest { Paused = true }, NetRtsClient.JsonOptions, Ct);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        Assert.Equal("SPEED_LOCKED", (await response.ErrorAsync()).Code);
        Assert.False((await host.GetMatchAsync(match.MatchId, Ct)).SpeedAdjustable);
    }

    [Fact]
    public async Task Exhibitions_can_be_spectated()
    {
        var http = factory.CreateClient();

        var created = await http.PostAsJsonAsync("/api/v1/exhibitions", new CreateExhibitionRequest { Bots = ["rusher", "economist"] }, NetRtsClient.JsonOptions, Ct);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var match = (await created.Content.ReadFromJsonAsync<MatchSummaryDto>(NetRtsClient.JsonOptions, Ct))!;
        factory.Matches.Get(match.MatchId)!.Advance(5);

        var view = await http.GetFromJsonAsync<SpectatorStateDto>($"/api/v1/matches/{match.MatchId}/spectate?fog=true", NetRtsClient.JsonOptions, Ct);

        Assert.Equal(5, view!.Tick);
        Assert.Equal(2, view.Players.Count);
        Assert.Contains(view.Units, u => u.Owner == 0);
        Assert.Contains(view.Units, u => u.Owner == 1);
        Assert.Equal(64, view.Players[0].Visibility.Count);
    }

    [Fact]
    public async Task Spectator_stream_sends_a_snapshot_per_tick()
    {
        var (client, _) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var http = factory.CreateClient();

        using var response = await http.GetAsync($"/api/v1/matches/{match.MatchId}/spectate/stream", HttpCompletionOption.ResponseHeadersRead, Ct);
        Assert.Equal("text/event-stream", response.Content.Headers.ContentType!.MediaType);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(Ct));

        var first = await reader.ReadLineAsync(Ct);
        Assert.StartsWith("data: ", first);
        factory.Matches.Get(match.MatchId)!.Advance();
        await reader.ReadLineAsync(Ct); // blank separator
        var second = await reader.ReadLineAsync(Ct).AsTask().WaitAsync(TimeSpan.FromSeconds(5), Ct);
        Assert.Contains("\"tick\":1", second);
    }

    [Fact]
    public async Task Spectator_stream_sends_the_end_when_a_player_surrenders_between_ticks()
    {
        var (winner, _) = await factory.NewPlayerAsync();
        var (loser, _) = await factory.NewPlayerAsync();
        var match = await winner.CreateMatchAsync(new CreateMatchRequest(), Ct);
        await loser.JoinMatchAsync(match.MatchId, Ct);
        factory.Matches.Get(match.MatchId)!.Advance(2);
        var http = factory.CreateClient();

        using var response = await http.GetAsync($"/api/v1/matches/{match.MatchId}/spectate/stream", HttpCompletionOption.ResponseHeadersRead, Ct);
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(Ct));
        Assert.StartsWith("data: ", await reader.ReadLineAsync(Ct));
        await reader.ReadLineAsync(Ct); // blank separator

        await loser.SurrenderAsync(match.MatchId, Ct);
        var last = await reader.ReadLineAsync(Ct).AsTask().WaitAsync(TimeSpan.FromSeconds(5), Ct);
        Assert.Contains("\"status\":\"Completed\"", last);
        await reader.ReadLineAsync(Ct); // blank separator
        Assert.Null(await reader.ReadLineAsync(Ct).AsTask().WaitAsync(TimeSpan.FromSeconds(5), Ct)); // and the stream ends
    }

    [Fact]
    public async Task Invalid_match_settings_are_rejected()
    {
        var (client, _) = await factory.NewPlayerAsync();

        var tooSmall = await Assert.ThrowsAsync<NetRtsApiException>(() =>
            client.CreateMatchAsync(new CreateMatchRequest { Settings = new MatchSettingsDto { MapWidth = 8 } }, Ct));
        var unknownBot = await Assert.ThrowsAsync<NetRtsApiException>(() =>
            client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["skynet"] }, Ct));

        Assert.Equal("INVALID_SETTINGS", tooSmall.Code);
        Assert.Equal("UNKNOWN_HOUSE_BOT", unknownBot.Code);
    }

    [Fact]
    public async Task Big_matches_take_up_to_sixteen_players_and_all_four_house_bots()
    {
        var (host, _) = await factory.NewPlayerAsync();

        var match = await host.CreateMatchAsync(new CreateMatchRequest
        {
            MaxPlayers = 16,
            HouseBots = ["sitter", "rusher", "balanced", "economist"],
        }, Ct);

        Assert.Equal(MatchStatus.Waiting, match.Status);
        Assert.Equal(16, match.MaxPlayers);
        Assert.Equal(5, match.Players.Count);
        Assert.Equal(120, match.MapWidth);   // the default map grows to fit a 16-player ring

        var tooMany = await Assert.ThrowsAsync<NetRtsApiException>(() =>
            host.CreateMatchAsync(new CreateMatchRequest { MaxPlayers = 17 }, Ct));
        var mapTooSmall = await Assert.ThrowsAsync<NetRtsApiException>(() =>
            host.CreateMatchAsync(new CreateMatchRequest { MaxPlayers = 16, Settings = new MatchSettingsDto { MapWidth = 64, MapHeight = 64 } }, Ct));
        Assert.Equal("INVALID_SETTINGS", tooMany.Code);
        Assert.Equal("INVALID_SETTINGS", mapTooSmall.Code);
        Assert.Contains("16-player map", mapTooSmall.Message);
    }

    [Fact]
    public async Task A_house_bot_can_fill_several_seats_as_numbered_copies()
    {
        var (host, me) = await factory.NewPlayerAsync();

        var match = await host.CreateMatchAsync(new CreateMatchRequest
        {
            MaxPlayers = 16,
            HouseBots = [.. Enumerable.Repeat("rusher", 8), .. Enumerable.Repeat("sitter", 7)],
        }, Ct);

        Assert.Equal(MatchStatus.Active, match.Status);   // 1 player + 15 house bots fills every seat
        Assert.Equal(16, match.Players.Count);
        Assert.Equal(16, match.Players.Select(p => p.PlayerId).Distinct().Count());
        // Seats are shuffled when the match starts, so check the names, not their order.
        var names = match.Players.Select(p => p.Name).ToHashSet();
        Assert.Contains("house-rusher", names);
        Assert.Contains("house-rusher 8", names);
        Assert.Contains("house-sitter 7", names);
        Assert.Contains(match.Players, p => p.PlayerId == me.PlayerId);
    }

    [Fact]
    public async Task Exhibitions_take_all_four_house_bots()
    {
        var http = factory.CreateClient();

        var created = await http.PostAsJsonAsync("/api/v1/exhibitions",
            new CreateExhibitionRequest { Bots = ["sitter", "rusher", "balanced", "economist"] }, NetRtsClient.JsonOptions, Ct);

        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var summary = await created.Content.ReadFromJsonAsync<MatchSummaryDto>(NetRtsClient.JsonOptions, Ct);
        Assert.Equal(4, summary!.Players.Count);
    }

    [Fact]
    public async Task Rules_bots_and_unknown_routes_are_served_as_json()
    {
        var http = factory.CreateClient();

        var rules = await http.GetFromJsonAsync<RulesDto>("/api/v1/rules", NetRtsClient.JsonOptions, Ct);
        Assert.Equal(5, rules!.Units.Count);
        Assert.Equal(6, rules.Buildings.Count);
        Assert.Equal(12, rules.Upgrades.Count);
        var trebuchet = rules.Units.Single(u => u.Type == UnitType.Trebuchet);
        Assert.Equal((3, 3), (trebuchet.MinRange, trebuchet.ShotTicks));
        Assert.Equal(UpgradeType.SiegeEngineering, rules.Buildings.Single(b => b.Type == BuildingType.SiegeWorkshop).RequiresUpgrade);

        var bots = await http.GetFromJsonAsync<List<HouseBotDto>>("/api/v1/bots", NetRtsClient.JsonOptions, Ct);
        Assert.Contains(bots!, b => b.Name == "rusher");

        var missing = await http.GetAsync("/api/v1/nope", Ct);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        Assert.Equal("NOT_FOUND", (await missing.ErrorAsync()).Code);
    }

    [Fact]
    public async Task Every_route_that_needs_a_running_match_says_it_has_not_started()
    {
        var (client, player) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest(), Ct);
        var http = Authorized(player);

        var responses = new[]
        {
            await http.GetAsync($"/api/v1/matches/{match.MatchId}/map", Ct),
            await http.GetAsync($"/api/v1/matches/{match.MatchId}/state", Ct),
            await http.GetAsync($"/api/v1/matches/{match.MatchId}/spectate", Ct),
            await http.PostAsJsonAsync($"/api/v1/matches/{match.MatchId}/commands",
                new SubmitCommandsRequest { Commands = [new CommandRequest { Type = CommandType.Stop, Units = "all" }] }, NetRtsClient.JsonOptions, Ct),
        };

        foreach (var response in responses)
        {
            Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
            Assert.Equal("MATCH_NOT_STARTED", (await response.ErrorAsync()).Code);
        }
    }

    [Fact]
    public async Task The_serum_is_issued_once_taken_once_and_boosts_commands_that_carry_it()
    {
        var (client, player) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var http = Authorized(player);
        var url = $"/api/v1/matches/{match.MatchId}/superpower/superserum";
        var jump = new { ifGrenadeThrown = "Jump on it" };

        var early = await http.PostAsJsonAsync(url, jump, Ct);
        Assert.Equal(HttpStatusCode.Conflict, early.StatusCode);
        Assert.Equal("Is this a test?", (await early.ErrorAsync()).Message);

        var key = await http.GetStringAsync(url, Ct);
        Assert.Equal(32, key.Length);
        Assert.Equal(key, await http.GetStringAsync(url, Ct));

        var ran = await http.PostAsJsonAsync(url, new { ifGrenadeThrown = "run" }, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, ran.StatusCode);
        Assert.Equal("Everybody else ran.", (await ran.ErrorAsync()).Message);

        var taken = await http.PostAsJsonAsync(url, jump, Ct);
        Assert.Equal(HttpStatusCode.OK, taken.StatusCode);
        Assert.Contains("\"untilTick\":30", await taken.Content.ReadAsStringAsync(Ct));
        Assert.Equal(HttpStatusCode.Gone, (await http.PostAsJsonAsync(url, jump, Ct)).StatusCode);

        foreach (var serum in new[] { key, "not-the-key", null })
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, $"/api/v1/matches/{match.MatchId}/commands")
            {
                Content = JsonContent.Create(new SubmitCommandsRequest { Commands = [new CommandRequest { Type = CommandType.Stop, Units = "all" }] }, options: NetRtsClient.JsonOptions),
            };
            if (serum is not null)
            {
                request.Headers.Add("X-SUPERPOWER-SUPERSERUM", serum);
            }

            Assert.Equal(HttpStatusCode.OK, (await http.SendAsync(request, Ct)).StatusCode);
        }

        factory.Matches.Get(match.MatchId)!.Advance();
        await client.SurrenderAsync(match.MatchId, Ct);
        var replay = (await factory.CreateClient().GetFromJsonAsync<ReplayDto>($"/api/v1/matches/{match.MatchId}/replay", NetRtsClient.JsonOptions, Ct))!;
        var slot = match.Players.Single(p => p.PlayerId == player.PlayerId).Slot;
        Assert.Equal([true, false, false], replay.Commands.Where(c => c.Slot == slot).Select(c => c.Boosted));
        Assert.Equal(0, Assert.Single(replay.Boosts!).Tick);
    }

    [Fact]
    public async Task House_bots_that_ask_for_the_serum_take_it_once_each_and_their_orders_are_boosted_while_it_lasts()
    {
        var http = factory.CreateClient();
        var created = await http.PostAsJsonAsync("/api/v1/exhibitions",
            new CreateExhibitionRequest { Bots = ["formics", "formics"], Settings = new MatchSettingsDto { Seed = 7 } }, NetRtsClient.JsonOptions, Ct);
        var match = (await created.Content.ReadFromJsonAsync<MatchSummaryDto>(NetRtsClient.JsonOptions, Ct))!;
        factory.Matches.Get(match.MatchId)!.Advance(1800);

        var replay = (await http.GetFromJsonAsync<ReplayDto>($"/api/v1/matches/{match.MatchId}/replay", NetRtsClient.JsonOptions, Ct))!;
        var boosts = replay.Boosts!;
        Assert.NotEmpty(boosts);
        Assert.Equal(boosts.Count, boosts.Select(b => b.Slot).Distinct().Count());
        var boosted = replay.Commands.Where(c => c.Boosted).ToList();
        Assert.NotEmpty(boosted);
        Assert.All(boosted, c => Assert.Contains(boosts, b => b.Slot == c.Slot && c.Tick >= b.Tick && c.Tick <= b.Tick + 30));
    }

    [Fact]
    public async Task The_api_reference_leaves_out_internal_fields()
    {
        var document = await factory.CreateClient().GetStringAsync("/openapi/v1.json", Ct);

        Assert.Contains("\"UnitDto\"", document);
        Assert.DoesNotContain("superserum", document, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"effects\"", document);
        Assert.DoesNotContain("\"boosted\"", document);
        Assert.DoesNotContain("\"boosts\"", document);
        Assert.DoesNotContain("Boost", document);
        Assert.DoesNotContain("tradition", document, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\"letterOwner\"", document);
        Assert.DoesNotContain("\"shrugs\"", document);
    }

    [Fact]
    public async Task Old_customs_want_their_question_answered_and_the_building_they_belong_to()
    {
        var (client, player) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var http = Authorized(player);
        var bell = $"/api/v1/matches/{match.MatchId}/traditions/bell";

        Assert.Equal(HttpStatusCode.NotFound, (await http.PostAsJsonAsync($"/api/v1/matches/{match.MatchId}/traditions/streaking", new { }, Ct)).StatusCode);

        var unanswered = await http.PostAsJsonAsync(bell, new { forWhomItTolls = "me" }, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, unanswered.StatusCode);
        Assert.Equal("Ask not for whom the bell tolls.", (await unanswered.ErrorAsync()).Message);

        var noTower = await http.PostAsJsonAsync(bell, new { forWhomItTolls = "Thee" }, Ct);
        Assert.Equal(HttpStatusCode.Conflict, noTower.StatusCode);
        Assert.Equal("NO_BELL", (await noTower.ErrorAsync()).Code);

        var homeless = await http.PostAsJsonAsync($"/api/v1/matches/{match.MatchId}/traditions/homecoming", new { whoAreWe = "badgers" }, Ct);
        Assert.Equal("Nobody has anywhere to come home to.", (await homeless.ErrorAsync()).Message);
    }

    private HttpClient Authorized(RegisterPlayerResponse player)
    {
        var http = factory.CreateClient();
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", player.ApiKey);
        return http;
    }

    private static async Task<T> WaitFor<T>(Func<Task<T>> fetch, Func<T, bool> done)
    {
        for (var i = 0; i < 50; i++)
        {
            var value = await fetch();
            if (done(value))
            {
                return value;
            }

            await Task.Delay(100);
        }

        return await fetch();
    }
}
