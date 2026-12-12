using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace NetRts.Server;

/// <summary>
/// The site's files at an address a browser may keep for good: /v/{version}/app.js is wwwroot/app.js, where
/// {version} is a hash of everything in wwwroot. The page (index.html, always revalidated) names its
/// stylesheets, scripts and import map under that address, and every module they import resolves beside
/// them, so a repeat visit asks for the page and nothing else, and a redeploy, which changes the version,
/// changes every address at once: nobody is left on stale JavaScript.
/// <para>
/// A file is only marked as keepable when the address carries this server's current version. Any other
/// version (a tab opened before a deploy, an instance still on the old build) gets the file with
/// "no-cache", so old content can never be pinned under a new address. The plain addresses (/app.js) still
/// work, revalidated as before.
/// </para>
/// </summary>
public sealed partial class VersionedAssets
{
    public const string Prefix = "/v/";
    public const string Immutable = "public, max-age=31536000, immutable";
    public const string Revalidate = "no-cache";

    /// <summary>Files up to this size count by content; larger ones (the voices) by their length.</summary>
    private const long HashContentUpTo = 1024 * 1024;

    private static readonly object CurrentKey = new();

    private readonly string _root;
    private readonly bool _enabled;
    private readonly bool _followEdits;
    private readonly object _gate = new();
    private string? _stamp;
    private string _version = "";
    private (string Html, string ETag) _page;

    public VersionedAssets(IWebHostEnvironment environment, IOptions<NetRtsOptions> options)
    {
        _root = environment.WebRootPath ?? Path.Combine(environment.ContentRootPath, "wwwroot");
        // While developing, the page names the plain addresses: a reload shows an edit, and a module opened
        // by its plain address in the console is the one the page is running.
        _enabled = options.Value.VersionedAssets ?? !environment.IsDevelopment();
        _followEdits = environment.IsDevelopment();
    }

    /// <summary>Whether the page names its files under <see cref="Prefix"/>.</summary>
    public bool Enabled => _enabled && Directory.Exists(_root);

    /// <summary>The hash of wwwroot as it is now (as it was at startup, outside Development).</summary>
    public string Version
    {
        get
        {
            Refresh();
            return _version;
        }
    }

    /// <summary>index.html with its stylesheets, module scripts and import map under the versioned address.</summary>
    public (string Html, string ETag) Page
    {
        get
        {
            Refresh();
            return _page;
        }
    }

    /// <summary>The Cache-Control for a static file: keepable only when it was asked for under the current version.</summary>
    public static string CacheControlFor(HttpContext context) => context.Items.ContainsKey(CurrentKey) ? Immutable : Revalidate;

    /// <summary>
    /// /v/{version}/path → /path for the static files that follow, remembering whether {version} is current.
    /// Returns false for an address that isn't one of these.
    /// </summary>
    public bool TryStrip(HttpContext context)
    {
        var path = context.Request.Path.Value ?? "";
        if (!path.StartsWith(Prefix, StringComparison.Ordinal))
        {
            return false;
        }

        var slash = path.IndexOf('/', Prefix.Length);
        // Only files: the page itself is never served from here.
        if (slash < 0 || slash == path.Length - 1 || path.EndsWith("/index.html", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        if (path.AsSpan(Prefix.Length, slash - Prefix.Length).SequenceEqual(Version))
        {
            context.Items[CurrentKey] = true;
        }

        context.Request.Path = path[slash..];
        return true;
    }

    private void Refresh()
    {
        if (_stamp is not null && !_followEdits)
        {
            return;
        }

        lock (_gate)
        {
            var files = Directory.Exists(_root)
                ? new DirectoryInfo(_root).EnumerateFiles("*", SearchOption.AllDirectories)
                    .Select(f => (File: f, Path: Path.GetRelativePath(_root, f.FullName).Replace('\\', '/')))
                    .OrderBy(f => f.Path, StringComparer.Ordinal)
                    .ToList()
                : [];
            // Cheap to compare on every request while developing: has any file been added, removed or saved?
            var stamp = string.Join('\n', files.Select(f => $"{f.Path}:{f.File.Length}:{f.File.LastWriteTimeUtc.Ticks}"));
            if (stamp == _stamp)
            {
                return;
            }

            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            foreach (var (file, path) in files)
            {
                hash.AppendData(Encoding.UTF8.GetBytes($"{path}\n{file.Length}\n"));
                if (file.Length <= HashContentUpTo)
                {
                    hash.AppendData(File.ReadAllBytes(file.FullName));
                }
            }

            _version = Convert.ToHexStringLower(hash.GetHashAndReset())[..16];
            _page = BuildPage(_version);
            _stamp = stamp;
        }
    }

    private (string Html, string ETag) BuildPage(string version)
    {
        var index = Path.Combine(_root, "index.html");
        if (!File.Exists(index))
        {
            return ("", "");
        }

        var under = $"{Prefix}{version}/";
        var html = File.ReadAllText(index);
        html = PageFile().Replace(html, m => $"{m.Groups[1].Value}{under}{m.Groups[2].Value}");
        html = ImportMap().Replace(html, m => m.Value.Replace("\"./", $"\"{under}", StringComparison.Ordinal));
        var etag = $"\"{Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(html)))[..16]}\"";
        return (html, etag);
    }

    /// <summary>A stylesheet or module script the page names beside itself (not one with a scheme or a leading slash).</summary>
    [GeneratedRegex("""(<link rel="stylesheet" href="|<script type="module" src=")(?![a-z]+:|/)([^"]+)""")]
    private static partial Regex PageFile();

    /// <summary>The import map, whose targets beside the page read "./vendor/three/…".</summary>
    [GeneratedRegex("""<script type="importmap">.*?</script>""", RegexOptions.Singleline)]
    private static partial Regex ImportMap();
}

public static class VersionedAssetsExtensions
{
    /// <summary>
    /// Before the static files: serves the page naming its files under the versioned address, and maps
    /// requests for those addresses back onto wwwroot.
    /// </summary>
    public static IApplicationBuilder UseVersionedAssets(this IApplicationBuilder app)
    {
        var assets = app.ApplicationServices.GetRequiredService<VersionedAssets>();
        return app.Use(async (context, next) =>
        {
            var request = context.Request;
            if (!HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method))
            {
                await next(context);
                return;
            }

            if (assets.Enabled && request.Path.Value is "/" or "/index.html")
            {
                var (html, etag) = assets.Page;
                if (html.Length > 0)
                {
                    var response = context.Response;
                    response.Headers.CacheControl = VersionedAssets.Revalidate;
                    response.Headers.ETag = etag;
                    if (request.Headers.IfNoneMatch.ToString() == etag)
                    {
                        response.StatusCode = StatusCodes.Status304NotModified;
                        return;
                    }

                    response.ContentType = "text/html; charset=utf-8";
                    if (HttpMethods.IsHead(request.Method))
                    {
                        response.ContentLength = Encoding.UTF8.GetByteCount(html);
                        return;
                    }

                    await response.WriteAsync(html, context.RequestAborted);
                    return;
                }
            }

            assets.TryStrip(context);
            await next(context);
        });
    }
}
