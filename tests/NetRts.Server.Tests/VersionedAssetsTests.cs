using System.Net;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;

namespace NetRts.Server.Tests;

/// <summary>
/// The site's files under /v/{version}/: a browser may keep them for good, but only at the address that
/// carries the server's current version, so a redeploy never leaves anyone on stale JavaScript.
/// </summary>
public partial class VersionedAssetsTests(ServerFactory factory) : IClassFixture<ServerFactory>
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private string Version => factory.Services.GetRequiredService<VersionedAssets>().Version;

    [Fact]
    public async Task The_page_is_always_revalidated_and_names_its_files_under_the_current_version()
    {
        var client = factory.CreateClient();
        var response = await client.GetAsync("/", Ct);
        var html = await response.Content.ReadAsStringAsync(Ct);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html; charset=utf-8", response.Content.Headers.ContentType?.ToString());
        Assert.Equal(VersionedAssets.Revalidate, response.Headers.CacheControl?.ToString());
        Assert.Matches("^[0-9a-f]{16}$", Version);
        var under = $"/v/{Version}/";
        Assert.Contains($"<script type=\"module\" src=\"{under}app.js\">", html);
        Assert.Contains($"<link rel=\"stylesheet\" href=\"{under}styles.css\">", html);
        Assert.Contains($"\"three\": \"{under}vendor/three/three.module.min.js\"", html);
        // Nothing the page loads as a stylesheet or module is left at a plain address.
        Assert.DoesNotMatch("<link rel=\"stylesheet\" href=\"(?!/v/)", html);
        Assert.DoesNotMatch("<script type=\"module\" src=\"(?!/v/)", html);
        Assert.DoesNotContain("\"./", ImportMap().Match(html).Value);

        // /index.html is the same page, and a visitor who has it is told so without getting it again.
        Assert.Equal(html, await client.GetStringAsync("/index.html", Ct));
        var again = new HttpRequestMessage(HttpMethod.Get, "/");
        again.Headers.IfNoneMatch.Add(response.Headers.ETag!);
        Assert.Equal(HttpStatusCode.NotModified, (await client.SendAsync(again, Ct)).StatusCode);
    }

    [Fact]
    public async Task Every_file_the_page_names_is_there_to_keep()
    {
        var client = factory.CreateClient();
        var html = await client.GetStringAsync("/", Ct);
        var named = PageAddress().Matches(html).Select(m => m.Groups[1].Value).Where(a => !a.EndsWith('/')).Distinct().ToList();
        Assert.True(named.Count >= 5, $"only found {string.Join(", ", named)}");

        foreach (var address in named)
        {
            var response = await client.GetAsync(address, Ct);
            Assert.True(response.IsSuccessStatusCode, $"{address}: {(int)response.StatusCode}");
            Assert.Equal(VersionedAssets.Immutable, response.Headers.CacheControl?.ToString());
        }
    }

    [Fact]
    public async Task A_file_is_kept_only_at_the_current_versions_address()
    {
        var client = factory.CreateClient();
        var plain = await client.GetAsync("/util.js", Ct);
        var current = await client.GetAsync($"/v/{Version}/util.js", Ct);
        var other = await client.GetAsync("/v/0123456789abcdef/util.js", Ct);   // a tab from before a deploy
        var nested = await client.GetAsync($"/v/{Version}/blocks/index.js", Ct);

        Assert.Equal(VersionedAssets.Revalidate, plain.Headers.CacheControl?.ToString());
        Assert.Equal(VersionedAssets.Immutable, current.Headers.CacheControl?.ToString());
        Assert.Equal(VersionedAssets.Immutable, nested.Headers.CacheControl?.ToString());
        Assert.Equal(HttpStatusCode.OK, other.StatusCode);
        Assert.Equal(VersionedAssets.Revalidate, other.Headers.CacheControl?.ToString());
        var text = await plain.Content.ReadAsStringAsync(Ct);
        Assert.Equal(text, await current.Content.ReadAsStringAsync(Ct));
        Assert.Equal(text, await other.Content.ReadAsStringAsync(Ct));
        Assert.StartsWith("text/javascript", current.Content.Headers.ContentType?.ToString());
    }

    [Fact]
    public async Task The_page_and_the_api_are_never_served_to_keep()
    {
        var client = factory.CreateClient();
        foreach (var address in new[] { $"/v/{Version}/", $"/v/{Version}/index.html", $"/v/{Version}", $"/v/{Version}/no-such-file.js", $"/v/{Version}/api/v1/bots" })
        {
            var response = await client.GetAsync(address, Ct);
            Assert.NotEqual(VersionedAssets.Immutable, response.Headers.CacheControl?.ToString());
        }

        var bots = await client.GetAsync("/api/v1/bots", Ct);
        Assert.Equal(HttpStatusCode.OK, bots.StatusCode);
    }

    [Fact]
    public async Task While_developing_the_page_names_plain_addresses()
    {
        using var dev = factory.WithWebHostBuilder(b => b.UseEnvironment("Development"));
        var html = await dev.CreateClient().GetStringAsync("/", Ct);
        Assert.Contains("<script type=\"module\" src=\"app.js\">", html);
        Assert.DoesNotContain("/v/", html);
    }

    [GeneratedRegex("""["'](/v/[0-9a-f]{16}/[^"']+)["']""")]
    private static partial Regex PageAddress();

    [GeneratedRegex("""<script type="importmap">.*?</script>""", RegexOptions.Singleline)]
    private static partial Regex ImportMap();
}
