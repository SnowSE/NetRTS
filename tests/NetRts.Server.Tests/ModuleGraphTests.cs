using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;

namespace NetRts.Server.Tests;

/// <summary>
/// The import graph the server reads out of wwwroot, and what the page does with it: names every module its
/// scripts import up front, and carries what each module fetched on demand will need, so a first visit is a
/// few round trips and not one per level of imports.
/// </summary>
public partial class ModuleGraphTests(ServerFactory factory) : IClassFixture<ServerFactory>
{
    private const string Page = """<script type="importmap">{ "imports": { "three": "./vendor/three.js", "three/addons/": "./vendor/addons/" } }</script>""";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ModuleGraph Graph(params (string Path, string Source)[] files)
    {
        var root = Directory.CreateTempSubdirectory("netrts-modules").FullName;
        try
        {
            foreach (var (path, source) in files)
            {
                var file = Path.Combine(root, path);
                Directory.CreateDirectory(Path.GetDirectoryName(file)!);
                File.WriteAllText(file, source);
            }

            return ModuleGraph.Read(root, Page);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public void Imports_are_followed_however_they_are_written()
    {
        var graph = Graph(
            ("app.js", "import { a } from './a.js';\nimport {\n  b,\n  c,\n} from \"./deep/b.js\";\nimport './side.js';\nexport { d } from './d.js';\nexport * from './e.js';\nconst notOne = 'import x from ./f.js';\n"),
            ("a.js", "import { up } from './a.js';\nexport const a = 1;\n"),
            ("deep/b.js", "import { c } from '../c.js';\nimport { gone } from './gone.js';\nimport * as THREE from 'three';\nimport { Pass } from 'three/addons/post/Pass.js';\n"),
            ("c.js", ""), ("d.js", ""), ("e.js", ""), ("f.js", ""), ("side.js", ""),
            ("vendor/three.js", ""), ("vendor/addons/post/Pass.js", "import { Vector2 } from 'three';\n"));

        Assert.Equal(
            ["app.js", "a.js", "deep/b.js", "side.js", "d.js", "e.js", "c.js", "vendor/three.js", "vendor/addons/post/Pass.js"],
            graph.WithImports(["app.js"]));
        Assert.Empty(graph.WithImports(["no-such.js"]));
    }

    [Fact]
    public void A_module_fetched_on_demand_is_listed_with_what_it_needs_beyond_what_is_loaded()
    {
        var graph = Graph(
            ("app.js", "import { u } from './util.js';\nconst page = () => import('./page.js');\nconst same = () => import('./util.js');\n"),
            ("util.js", ""),
            ("page.js", "import { u } from './util.js';\nimport { m } from './3d/mount.js';\n"),
            ("3d/mount.js", "const load = () => Promise.all([import('./view.js'), import( \"./audio.js\" )]);\n"),
            ("3d/view.js", "import * as THREE from 'three';\nimport { m } from './mount.js';\n"),
            ("3d/audio.js", ""),
            ("vendor/three.js", ""),
            ("unused.js", "const never = () => import('./orphan.js');\n"), ("orphan.js", ""));

        var loaded = graph.WithImports(["app.js"]);
        var onDemand = graph.OnDemand(loaded);

        Assert.Equal(["3d/audio.js", "3d/view.js", "page.js"], onDemand.Keys);
        Assert.Equal(["page.js", "3d/mount.js"], onDemand["page.js"]);
        Assert.Equal(["3d/view.js", "vendor/three.js", "3d/mount.js"], onDemand["3d/view.js"]);
    }

    [Fact]
    public async Task The_page_names_what_its_scripts_import_after_the_import_map_and_before_the_scripts()
    {
        var html = await factory.CreateClient().GetStringAsync("/", Ct);
        var under = $"/v/{factory.Services.GetRequiredService<VersionedAssets>().Version}/";
        var preload = html.IndexOf($"<link rel=\"modulepreload\" href=\"{under}util.js\">", StringComparison.Ordinal);

        Assert.True(preload > html.IndexOf("<script type=\"importmap\">", StringComparison.Ordinal), "a preload ahead of the import map would be resolved without it");
        Assert.True(preload < html.IndexOf("<script type=\"module\"", StringComparison.Ordinal));
        Assert.Contains($"<link rel=\"modulepreload\" href=\"{under}lore.js\">", html);
        // The scripts themselves follow at once, and nothing fetched on demand is asked for on every page.
        Assert.DoesNotContain($"<link rel=\"modulepreload\" href=\"{under}app.js\">", html);
        Assert.DoesNotContain($"<link rel=\"modulepreload\" href=\"{under}spectate.js\">", html);
        Assert.DoesNotContain($"<link rel=\"modulepreload\" href=\"{under}vendor/", html);
    }

    [Fact]
    public async Task The_page_carries_what_each_module_fetched_on_demand_needs()
    {
        var client = factory.CreateClient();
        var html = await client.GetStringAsync("/", Ct);
        var (under, needs) = Needs(html);

        Assert.Equal($"/v/{factory.Services.GetRequiredService<VersionedAssets>().Version}/", under);
        // The match page, without the 3D view it may never open or what every page has already.
        Assert.Contains("matchfeed.js", needs["spectate.js"]);
        Assert.Contains("3d/mount.js", needs["spectate.js"]);
        Assert.DoesNotContain("3d/view.js", needs["spectate.js"]);
        Assert.DoesNotContain("util.js", needs["spectate.js"]);
        // The 3D view, down to three.js and its add-ons through the import map.
        Assert.Contains("3d/terrain.js", needs["3d/view.js"]);
        Assert.Contains("vendor/three/three.module.min.js", needs["3d/view.js"]);
        Assert.Contains(needs["3d/view.js"], path => path.StartsWith("vendor/three/addons/postprocessing/", StringComparison.Ordinal));
        Assert.Equal("blocks/index.js", needs["blocks/index.js"][0]);

        foreach (var path in needs.Values.SelectMany(n => n).Distinct())
        {
            var response = await client.GetAsync(under + path, Ct);
            Assert.True(response.IsSuccessStatusCode, $"{path}: {(int)response.StatusCode}");
            Assert.Equal(VersionedAssets.Immutable, response.Headers.CacheControl?.ToString());
        }
    }

    [Fact]
    public async Task Every_module_a_page_asks_to_preload_is_one_the_page_lists()
    {
        var (_, needs) = Needs(await factory.CreateClient().GetStringAsync("/", Ct));
        var root = Repo.Path("src", "NetRts.Server", "wwwroot");
        var asked = 0;
        foreach (var file in Directory.EnumerateFiles(root, "*.js", SearchOption.AllDirectories))
        {
            var from = new Uri("http://site/" + Path.GetRelativePath(root, file).Replace('\\', '/'));
            foreach (Match call in PreloadCall().Matches(File.ReadAllText(file)))
            {
                foreach (Match specifier in Quoted().Matches(call.Groups[1].Value))
                {
                    var path = new Uri(from, specifier.Groups[1].Value).AbsolutePath[1..];
                    Assert.True(needs.ContainsKey(path), $"{Path.GetFileName(file)} preloads {specifier.Groups[1].Value}, which the page doesn't list as fetched on demand");
                    asked++;
                }
            }
        }

        Assert.True(asked >= 3, "the match page and the 3D view ask for their modules ahead of import()");
    }

    [Fact]
    public async Task While_developing_the_page_carries_no_graph()
    {
        using var dev = factory.WithWebHostBuilder(b => b.UseEnvironment("Development"));
        var html = await dev.CreateClient().GetStringAsync("/", Ct);
        Assert.DoesNotContain("modulepreload", html);
        Assert.DoesNotContain(VersionedAssets.ModuleNeedsId, html);
    }

    private static (string Under, Dictionary<string, List<string>> Needs) Needs(string html)
    {
        var json = NeedsJson().Match(html);
        Assert.True(json.Success, "the page has no module-needs JSON");
        using var doc = JsonDocument.Parse(json.Groups[1].Value);
        var files = doc.RootElement.GetProperty("files").EnumerateArray().Select(f => f.GetString()!).ToList();
        var needs = doc.RootElement.GetProperty("needs").EnumerateObject()
            .ToDictionary(m => m.Name, m => m.Value.EnumerateArray().Select(i => files[i.GetInt32()]).ToList());
        return (doc.RootElement.GetProperty("under").GetString()!, needs);
    }

    [GeneratedRegex("""<script type="application/json" id="module-needs">(.*?)</script>""", RegexOptions.Singleline)]
    private static partial Regex NeedsJson();

    [GeneratedRegex("""preloadModules\(import\.meta\.url,([^)]*)\)""")]
    private static partial Regex PreloadCall();

    [GeneratedRegex("""['"]([^'"]+)['"]""")]
    private static partial Regex Quoted();
}
