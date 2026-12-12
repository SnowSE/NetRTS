using System.IO.Compression;
using System.Text;
using Microsoft.AspNetCore.Http;
using NetRts.Bots;
using NetRts.Protocol;
using NetRts.Server.Matches;

namespace NetRts.Server.Tests;

/// <summary>The spectator stream's bytes: each tick's frame made once, and gzip for those who take it.</summary>
public class SpectatorStreamTests(ServerFactory factory) : IClassFixture<ServerFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task A_gzip_watcher_reads_the_same_frames_and_a_stream_that_ends_properly()
    {
        var (winner, _) = await factory.NewPlayerAsync();
        var (loser, _) = await factory.NewPlayerAsync();
        var match = await winner.CreateMatchAsync(new CreateMatchRequest(), Ct);
        await loser.JoinMatchAsync(match.MatchId, Ct);
        var host = factory.Matches.Get(match.MatchId)!;
        var http = factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, $"/api/v1/matches/{match.MatchId}/spectate/stream");
        request.Headers.AcceptEncoding.ParseAdd("gzip, deflate, br");

        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, Ct);

        Assert.Equal("text/event-stream", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal(["gzip"], response.Content.Headers.ContentEncoding);
        using var reader = new StreamReader(new GZipStream(await response.Content.ReadAsStreamAsync(Ct), CompressionMode.Decompress));
        Assert.StartsWith("data: ", await reader.ReadLineAsync(Ct));
        Assert.Equal("", await reader.ReadLineAsync(Ct));

        // Each tick arrives as it happens, not when some buffer fills.
        host.Advance();
        Assert.Contains("\"tick\":1", await NextLineAsync(reader));
        Assert.Equal("", await reader.ReadLineAsync(Ct));
        host.Advance();
        Assert.Contains("\"tick\":2", await NextLineAsync(reader));
        Assert.Equal("", await reader.ReadLineAsync(Ct));

        await loser.SurrenderAsync(match.MatchId, Ct);
        Assert.Contains("\"status\":\"Completed\"", await NextLineAsync(reader));
        Assert.Equal("", await reader.ReadLineAsync(Ct));
        Assert.Null(await NextLineAsync(reader));   // the gzip trailer checked out, or this would have thrown
    }

    [Fact]
    public async Task Watchers_of_a_tick_share_one_frame()
    {
        var (client, _) = await factory.NewPlayerAsync();
        var match = await client.CreateMatchAsync(new CreateMatchRequest { HouseBots = ["sitter"] }, Ct);
        var host = factory.Matches.Get(match.MatchId)!;
        host.Advance(3);

        var first = host.GetSpectatorFrame(2, includeVisibility: false)!;

        Assert.Same(first, host.GetSpectatorFrame(2, includeVisibility: false));
        Assert.NotSame(first, host.GetSpectatorFrame(null, includeVisibility: false));   // a newcomer gets the recent events too
        var fogged = host.GetSpectatorFrame(2, includeVisibility: true)!;
        Assert.True(fogged.Event.Length > first.Event.Length);
        Assert.Same(fogged, host.GetSpectatorFrame(2, includeVisibility: true));
        Assert.Same(first, host.GetSpectatorFrame(2, includeVisibility: false));

        host.Advance();
        var next = host.GetSpectatorFrame(3, includeVisibility: false)!;
        Assert.Equal(4, next.Tick);
        Assert.NotSame(first, next);

        // A pause between ticks is a new frame of the same tick.
        Assert.Null(host.SetSpeed(null, paused: true, DateTime.UtcNow));
        var paused = host.GetSpectatorFrame(3, includeVisibility: false)!;
        Assert.True(paused.Paused);
        Assert.NotSame(next, paused);
    }

    [Fact]
    public async Task Frames_deflated_apart_make_one_gzip_stream()
    {
        var frames = new[] { 0, 1, 2 }.Select(tick => SpectatorFrame.Of(new SpectatorStateDto
        {
            Tick = tick,
            Players = [new SpectatorPlayerDto { Name = $"badger-{tick}", Score = new ScoreDto(), Visibility = [new string('0', 400), new string('1', 400)] }],
        })).ToList();
        using var wire = new MemoryStream();
        var writer = new SpectatorStreamWriter(wire, gzip: true);

        // Not in order, and one twice, as two watchers who joined at different ticks would be sent them.
        foreach (var frame in new[] { frames[1], SpectatorFrame.KeepAlive, frames[2], frames[2], frames[0] })
        {
            await writer.WriteAsync(frame, Ct);
        }

        await writer.FinishAsync(Ct);

        var expected = Encoding.UTF8.GetString([.. frames[1].Event, .. SpectatorFrame.KeepAlive.Event, .. frames[2].Event, .. frames[2].Event, .. frames[0].Event]);
        Assert.Equal(expected, Gunzip(wire.ToArray()));
        Assert.True(wire.Length < expected.Length / 2);

        // The trailer is really checked: a wrong checksum is refused.
        var bad = wire.ToArray();
        bad[^5] ^= 0xff;
        Assert.Throws<InvalidDataException>(() => Gunzip(bad));
    }

    [Fact]
    public void A_joined_checksum_is_the_checksum_of_the_joined_bytes()
    {
        Assert.Equal(0xCBF43926u, Crc32.Of("123456789"u8));
        var random = new Random(7);
        foreach (var (a, b) in new[] { (0, 5), (5, 0), (1, 1), (300, 7), (4096, 70_000), (123_457, 380_001) })
        {
            var bytes = new byte[a + b];
            random.NextBytes(bytes);
            Assert.Equal(Crc32.Of(bytes), Crc32.Append(Crc32.Of(bytes.AsSpan(0, a)), Crc32.Of(bytes.AsSpan(a)), b));
        }
    }

    [Theory]
    [InlineData("gzip, deflate, br, zstd", true)]
    [InlineData("br;q=1.0, GZIP;q=0.8", true)]
    [InlineData("identity", false)]
    [InlineData("gzip;q=0, br", false)]
    [InlineData("", false)]
    public void Gzip_is_used_only_when_the_watcher_takes_it(string acceptEncoding, bool expected)
    {
        var context = new DefaultHttpContext();
        context.Request.Headers.AcceptEncoding = acceptEncoding;

        Assert.Equal(expected, SpectatorStreamWriter.AcceptsGzip(context.Request));
    }

    private static Task<string?> NextLineAsync(StreamReader reader) =>
        reader.ReadLineAsync(Ct).AsTask().WaitAsync(TimeSpan.FromSeconds(5), Ct);

    private static string Gunzip(byte[] bytes)
    {
        using var reader = new StreamReader(new GZipStream(new MemoryStream(bytes), CompressionMode.Decompress));
        return reader.ReadToEnd();
    }
}
