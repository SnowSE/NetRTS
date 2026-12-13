using System.Text.Json;
using System.Text.RegularExpressions;

namespace NetRts.Server;

/// <summary>
/// Which of the site's JavaScript modules import which, read from the files as they stand (nothing is
/// bundled, so nothing else writes this down). A browser only learns what a module imports once it has the
/// module, so a page that is forty files, each naming the next, is fetched in one round trip after another.
/// With this the page can name everything it will need up front and it all comes down side by side.
/// <para>
/// Paths are the files' places in wwwroot, with forward slashes ("3d/view.js"). An import of something that
/// isn't a file there is left out.
/// </para>
/// </summary>
public sealed partial class ModuleGraph
{
    private readonly SortedDictionary<string, (string[] Imports, string[] OnDemand)> _modules = new(StringComparer.Ordinal);

    /// <summary>Reads every .js file under root. pageHtml is the page whose import map names the bare imports ("three").</summary>
    public static ModuleGraph Read(string root, string pageHtml)
    {
        var graph = new ModuleGraph();
        if (!Directory.Exists(root))
        {
            return graph;
        }

        var bare = BareImports(pageHtml);
        var sources = Directory.EnumerateFiles(root, "*.js", SearchOption.AllDirectories)
            .ToDictionary(f => Path.GetRelativePath(root, f).Replace('\\', '/'), File.ReadAllText, StringComparer.Ordinal);
        foreach (var (path, source) in sources)
        {
            string[] Named(Regex imports) => imports.Matches(source)
                .Select(m => Resolve(m.Groups[1].Value, path, bare))
                .Where(p => p is not null && sources.ContainsKey(p))
                .Select(p => p!)
                .Distinct(StringComparer.Ordinal)
                .ToArray();
            graph._modules[path] = (Named(Import()), Named(ImportOnDemand()));
        }

        return graph;
    }

    /// <summary>The modules and everything they import, directly or through another module: each once, nearest first.</summary>
    public IReadOnlyList<string> WithImports(IEnumerable<string> modules)
    {
        var found = new List<string>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var next = new Queue<string>(modules);
        while (next.TryDequeue(out var path))
        {
            if (!_modules.TryGetValue(path, out var module) || !seen.Add(path))
            {
                continue;
            }

            found.Add(path);
            foreach (var import in module.Imports)
            {
                next.Enqueue(import);
            }
        }

        return found;
    }

    /// <summary>
    /// Every module fetched on demand (import('…')) by the loaded modules or by one fetched on demand in its
    /// turn, each with what it imports, less what is loaded already.
    /// </summary>
    public IReadOnlyDictionary<string, IReadOnlyList<string>> OnDemand(IReadOnlyCollection<string> loaded)
    {
        var have = loaded.ToHashSet(StringComparer.Ordinal);
        var found = new SortedDictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal);
        var next = new Queue<string>(loaded);
        while (next.TryDequeue(out var path))
        {
            foreach (var wanted in _modules.TryGetValue(path, out var module) ? module.OnDemand : [])
            {
                if (have.Contains(wanted) || found.ContainsKey(wanted))
                {
                    continue;
                }

                var needs = WithImports([wanted]).Where(p => !have.Contains(p)).ToList();
                found[wanted] = needs;
                foreach (var need in needs)
                {
                    next.Enqueue(need);
                }
            }
        }

        return found;
    }

    private static string? Resolve(string specifier, string from, IReadOnlyDictionary<string, string> bare)
    {
        if (specifier.StartsWith("./", StringComparison.Ordinal) || specifier.StartsWith("../", StringComparison.Ordinal))
        {
            var parts = new List<string>(from.Split('/')[..^1]);
            foreach (var part in specifier.Split('/'))
            {
                if (part == "..")
                {
                    if (parts.Count == 0)
                    {
                        return null;
                    }

                    parts.RemoveAt(parts.Count - 1);
                }
                else if (part != ".")
                {
                    parts.Add(part);
                }
            }

            return string.Join('/', parts);
        }

        if (specifier.StartsWith('/'))
        {
            return specifier[1..];
        }

        // A bare import: the import map names it outright ("three") or by its folder ("three/addons/").
        if (bare.TryGetValue(specifier, out var exact))
        {
            return exact;
        }

        var folder = bare.Keys.Where(k => k.EndsWith('/') && specifier.StartsWith(k, StringComparison.Ordinal)).MaxBy(k => k.Length);
        return folder is null ? null : bare[folder] + specifier[folder.Length..];
    }

    private static Dictionary<string, string> BareImports(string pageHtml)
    {
        var bare = new Dictionary<string, string>(StringComparer.Ordinal);
        var map = ImportMap().Match(pageHtml);
        if (!map.Success)
        {
            return bare;
        }

        try
        {
            using var json = JsonDocument.Parse(map.Groups[1].Value);
            if (json.RootElement.TryGetProperty("imports", out var imports) && imports.ValueKind == JsonValueKind.Object)
            {
                foreach (var import in imports.EnumerateObject())
                {
                    if (import.Value.GetString() is { } target && target.StartsWith("./", StringComparison.Ordinal))
                    {
                        bare[import.Name] = target[2..];
                    }
                }
            }
        }
        catch (JsonException)
        {
            // A page with a broken import map loads nothing bare anyway.
        }

        return bare;
    }

    /// <summary>import … from '…', import '…' and export … from '…', at the start of a line (over several lines too).</summary>
    [GeneratedRegex("""^[ \t]*(?:import\s*(?:[\w$*{}\s,]+?\s*from\s*)?|export\s*(?:\*|\{[^}]*\})[\w\s]*?from\s*)['"]([^'"]+)['"]""", RegexOptions.Multiline)]
    private static partial Regex Import();

    [GeneratedRegex("""\bimport\(\s*['"]([^'"]+)['"]\s*\)""")]
    private static partial Regex ImportOnDemand();

    [GeneratedRegex("""<script type="importmap">(.*?)</script>""", RegexOptions.Singleline)]
    private static partial Regex ImportMap();
}
