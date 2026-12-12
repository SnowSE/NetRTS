using System.Buffers.Binary;
using System.IO.Compression;
using System.Text.Json;
using NetRts.Bots;
using NetRts.Protocol;

namespace NetRts.Server.Matches;

/// <summary>
/// One message of the spectator stream as its bytes, made once and written to every watcher: the
/// server-sent event, and the same bytes deflated on their own (see <see cref="SpectatorStreamWriter"/>).
/// </summary>
public sealed class SpectatorFrame
{
    private readonly Lazy<(byte[] Deflated, uint Crc)> _packed;

    private SpectatorFrame(byte[] @event)
    {
        Event = @event;
        _packed = new(() => (Deflate(Event), Crc32.Of(Event)));
    }

    /// <summary>The comment line an idle stream sends so proxies keep the connection open.</summary>
    public static SpectatorFrame KeepAlive { get; } = new(": keep-alive\n\n"u8.ToArray());

    public int Tick { get; private init; }
    public int TickIntervalMs { get; private init; }
    public bool Paused { get; private init; }
    public MatchStatus Status { get; private init; }

    /// <summary>How many players are out: with <see cref="Status"/>, what a surrender between ticks changes.</summary>
    public int Eliminated { get; private init; }

    /// <summary>The event as it goes on the wire: "data: {json}" and a blank line, UTF-8.</summary>
    public byte[] Event { get; }

    /// <summary>
    /// <see cref="Event"/> as deflate blocks that end on a byte boundary, look back at nothing before
    /// them and don't close the stream, so frames compressed apart can follow one another in any
    /// watcher's gzip stream.
    /// </summary>
    public byte[] Deflated => _packed.Value.Deflated;

    /// <summary>CRC-32 of <see cref="Event"/>, for the gzip trailer.</summary>
    public uint Crc => _packed.Value.Crc;

    public static SpectatorFrame Of(SpectatorStateDto view)
    {
        var json = JsonSerializer.SerializeToUtf8Bytes(view, NetRtsClient.JsonOptions);
        var bytes = new byte[json.Length + 8];
        "data: "u8.CopyTo(bytes);
        json.CopyTo(bytes, 6);
        "\n\n"u8.CopyTo(bytes.AsSpan(json.Length + 6));
        return new SpectatorFrame(bytes)
        {
            Tick = view.Tick,
            TickIntervalMs = view.TickIntervalMs,
            Paused = view.Paused,
            Status = view.Status,
            Eliminated = view.Players.Count(p => p.Eliminated),
        };
    }

    private static byte[] Deflate(byte[] bytes)
    {
        using var packed = new MemoryStream(bytes.Length / 8 + 64);
        using var deflate = new DeflateStream(packed, CompressionLevel.Optimal, leaveOpen: true);
        deflate.Write(bytes);
        deflate.Flush();           // a sync flush: everything out, byte-aligned, the stream left open
        return packed.ToArray();   // taken before Dispose writes the closing block
    }
}

/// <summary>
/// The frames a match's spectator streams are writing now. Watchers of one tick ask for the same thing
/// (everything since the tick before), so the first to ask builds it and the rest share it.
/// </summary>
public sealed class SpectatorFrameCache
{
    private readonly Dictionary<(int? Since, bool Fog), SpectatorFrame> _frames = [];
    private (int Tick, int IntervalMs, bool Paused, MatchStatus Status, int Eliminated) _moment;

    /// <summary>
    /// The frame already made for a watcher who has seen up to <paramref name="since"/>, or null when
    /// nobody has asked for it at this <paramref name="moment"/> of the match. One caller at a time.
    /// </summary>
    public SpectatorFrame? Find((int Tick, int IntervalMs, bool Paused, MatchStatus Status, int Eliminated) moment, int? since, bool fog)
    {
        if (moment != _moment)
        {
            _frames.Clear();
            _moment = moment;
        }

        return _frames.GetValueOrDefault((since, fog));
    }

    /// <summary>Makes the frame from the view read at the moment <see cref="Find"/> last saw, and keeps it.</summary>
    public SpectatorFrame Add(int? since, bool fog, SpectatorStateDto view) => _frames[(since, fog)] = SpectatorFrame.Of(view);
}

/// <summary>
/// Writes spectator frames to one watcher, gzip-encoded when the watcher takes it. A frame is deflated
/// once for everybody; this adds what makes one watcher's sequence of them a gzip stream: the header,
/// and at the end the closing block and the checksum and length of everything that watcher was sent.
/// </summary>
public sealed class SpectatorStreamWriter(Stream body, bool gzip)
{
    private static readonly byte[] Header = [0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff];   // gzip, deflate, no name or time
    private static readonly byte[] LastBlock = [0x03, 0x00];                             // an empty final deflate block
    private uint _crc;
    private long _length;
    private bool _started;

    /// <summary>Whether a request's Accept-Encoding takes gzip (every browser's does).</summary>
    public static bool AcceptsGzip(HttpRequest request) =>
        request.Headers.AcceptEncoding.SelectMany(v => (v ?? "").Split(','))
            .Select(v => v.Split(';'))
            .Any(v => v[0].Trim().Equals("gzip", StringComparison.OrdinalIgnoreCase)
                && !v.Skip(1).Any(p => p.Replace(" ", "") is "q=0" or "q=0.0" or "q=0.00" or "q=0.000"));

    /// <summary>Sends one frame and flushes, so it reaches the watcher now.</summary>
    public async Task WriteAsync(SpectatorFrame frame, CancellationToken ct)
    {
        if (gzip)
        {
            await StartAsync(ct);
            await body.WriteAsync(frame.Deflated, ct);
            _crc = Crc32.Append(_crc, frame.Crc, frame.Event.Length);
            _length += frame.Event.Length;
        }
        else
        {
            await body.WriteAsync(frame.Event, ct);
        }

        await body.FlushAsync(ct);
    }

    /// <summary>Ends the stream properly once the last frame is out.</summary>
    public async Task FinishAsync(CancellationToken ct)
    {
        if (!gzip)
        {
            return;
        }

        await StartAsync(ct);
        var trailer = new byte[LastBlock.Length + 8];
        LastBlock.CopyTo(trailer, 0);
        BinaryPrimitives.WriteUInt32LittleEndian(trailer.AsSpan(LastBlock.Length), _crc);
        BinaryPrimitives.WriteUInt32LittleEndian(trailer.AsSpan(LastBlock.Length + 4), (uint)_length);
        await body.WriteAsync(trailer, ct);
        await body.FlushAsync(ct);
    }

    private async ValueTask StartAsync(CancellationToken ct)
    {
        if (!_started)
        {
            _started = true;
            await body.WriteAsync(Header, ct);
        }
    }
}

/// <summary>CRC-32 as gzip uses it, and the checksum of two runs of bytes joined, from each one's own.</summary>
public static class Crc32
{
    private const uint Polynomial = 0xedb88320;
    private static readonly uint[] Table = MakeTable();

    public static uint Of(ReadOnlySpan<byte> bytes)
    {
        var crc = ~0u;
        foreach (var b in bytes)
        {
            crc = Table[(byte)(crc ^ b)] ^ (crc >> 8);
        }

        return ~crc;
    }

    /// <summary>
    /// The CRC of A followed by B, given A's, B's and B's length (zlib's crc32_combine): A's checksum is
    /// carried past <paramref name="length"/> zero bytes by repeated squaring of the "one zero bit" matrix.
    /// </summary>
    public static uint Append(uint crc, uint next, long length)
    {
        if (length <= 0)
        {
            return crc;
        }

        Span<uint> even = stackalloc uint[32];
        Span<uint> odd = stackalloc uint[32];
        odd[0] = Polynomial;   // one zero bit
        for (var n = 1; n < 32; n++)
        {
            odd[n] = 1u << (n - 1);
        }

        Square(even, odd);   // two zero bits
        Square(odd, even);   // four
        while (true)
        {
            Square(even, odd);   // the first time round: eight zero bits, one zero byte
            if ((length & 1) != 0)
            {
                crc = Times(even, crc);
            }

            length >>= 1;
            if (length == 0)
            {
                break;
            }

            Square(odd, even);
            if ((length & 1) != 0)
            {
                crc = Times(odd, crc);
            }

            length >>= 1;
            if (length == 0)
            {
                break;
            }
        }

        return crc ^ next;
    }

    private static uint Times(ReadOnlySpan<uint> matrix, uint vector)
    {
        var sum = 0u;
        for (var n = 0; vector != 0; vector >>= 1, n++)
        {
            if ((vector & 1) != 0)
            {
                sum ^= matrix[n];
            }
        }

        return sum;
    }

    private static void Square(Span<uint> square, ReadOnlySpan<uint> matrix)
    {
        for (var n = 0; n < 32; n++)
        {
            square[n] = Times(matrix, matrix[n]);
        }
    }

    private static uint[] MakeTable()
    {
        var table = new uint[256];
        for (var n = 0u; n < 256; n++)
        {
            var c = n;
            for (var k = 0; k < 8; k++)
            {
                c = (c & 1) != 0 ? Polynomial ^ (c >> 1) : c >> 1;
            }

            table[n] = c;
        }

        return table;
    }
}
