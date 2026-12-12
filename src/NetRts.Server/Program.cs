using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using NetRts.Bots;
using NetRts.Server;
using NetRts.Server.Achievements;
using NetRts.Server.Auth;
using NetRts.Server.Data;
using NetRts.Server.Endpoints;
using NetRts.Server.Health;
using NetRts.Server.Matches;
using NetRts.Server.Recaps;

var builder = WebApplication.CreateBuilder(args);
builder.AddServiceDefaults();

var options = builder.Configuration.GetSection(NetRtsOptions.Section).Get<NetRtsOptions>() ?? new NetRtsOptions();
builder.Services.Configure<NetRtsOptions>(builder.Configuration.GetSection(NetRtsOptions.Section));

// PostgreSQL when a "netrtsdb" connection string is supplied (Aspire locally, Azure, docker compose), SQLite otherwise.
// The Azure client uses the password when the connection string has one (local container) and
// Microsoft Entra ID via the app's managed identity when it doesn't (Azure Database for PostgreSQL).
if (!string.IsNullOrWhiteSpace(builder.Configuration.GetConnectionString("netrtsdb")))
{
    // Its own health check is off: /health has one database check for both databases (Health/).
    builder.AddAzureNpgsqlDbContext<PostgresNetRtsDb>("netrtsdb", settings => settings.DisableHealthChecks = true);
    builder.Services.AddScoped<NetRtsDb>(sp => sp.GetRequiredService<PostgresNetRtsDb>());
}
else
{
    builder.Services.AddDbContext<SqliteNetRtsDb>(db =>
        db.UseSqlite(builder.Configuration.GetConnectionString("sqlite") ?? "Data Source=netrts.db"));
    builder.Services.AddScoped<NetRtsDb>(sp => sp.GetRequiredService<SqliteNetRtsDb>());
}

builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<ApiKeyCache>();
builder.Services.AddSingleton<HouseBotDirectory>();
builder.Services.AddSingleton<MatchMetrics>();
builder.Services.AddSingleton<NetRts.Server.Stats.MatchStatsCache>();
builder.Services.AddSingleton<NetRts.Server.Stats.ServerStatsService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<NetRts.Server.Stats.ServerStatsService>());
// The webhook's token is in its URL, which the client's request logs (and their scope, on every log
// line inside it) would send to Application Insights.
builder.Services.AddHttpClient<IDiscordWebhook, DiscordWebhook>().RemoveAllLoggers();
builder.Services.AddHttpClient(nameof(NetRts.Server.Stats.ServerStatsService), c => c.Timeout = TimeSpan.FromSeconds(60)).RemoveAllLoggers();
builder.Services.AddSingleton<MatchAnnouncer>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<MatchAnnouncer>());
builder.Services.Configure<RecapOptions>(builder.Configuration.GetSection(RecapOptions.Section));
builder.Services.AddSingleton<LadderSnapshots>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<LadderSnapshots>());
builder.Services.AddScoped<RecapBrief>();
builder.Services.AddSingleton<RecapVideos>();
builder.Services.AddHostedService<RecapLibrary>();
builder.Services.AddSingleton<RecapAnnouncer>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<RecapAnnouncer>());
// Recap videos live in blob storage: Azurite under Aspire, an Azure storage account in production
// (ConnectionStrings__recaps = https://<account>.blob.core.windows.net/, signed in with the app's identity).
if (!string.IsNullOrWhiteSpace(builder.Configuration.GetConnectionString("recaps")))
{
    builder.AddAzureBlobServiceClient("recaps");
}

builder.Services.AddSingleton<AchievementService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<AchievementService>());
builder.Services.AddSingleton<MatchRecorder>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<MatchRecorder>());
builder.Services.AddSingleton<MatchManager>();
builder.Services.AddSingleton<LeagueMatchManager>();
builder.Services.AddSingleton<LeagueFinalizer>();
builder.Services.AddSingleton<ReplayFrameStore>();
builder.Services.AddSingleton<Presence>();
builder.Services.AddHostedService<MatchHousekeeper>();
builder.Services.AddSingleton(sp => new NetRts.Server.Pickup.PickupHill(sp.GetRequiredService<MatchManager>(), sp.GetRequiredService<ILogger<NetRts.Server.Pickup.PickupHill>>(), metrics: sp.GetRequiredService<MatchMetrics>()));
builder.Services.AddHostedService<NetRts.Server.Pickup.PickupHillLoop>();
builder.Services.AddNetRtsHealthChecks();

// Bots authenticate with API keys (the default scheme); people sign in to the website with Discord.
var discord = builder.Configuration.GetSection(DiscordOptions.Section).Get<DiscordOptions>() ?? new DiscordOptions();
builder.Services.Configure<DiscordOptions>(builder.Configuration.GetSection(DiscordOptions.Section));
var auth = builder.Services.AddAuthentication(ApiKeys.Scheme)
    .AddScheme<AuthenticationSchemeOptions, ApiKeyAuthenticationHandler>(ApiKeys.Scheme, null);
builder.Services.AddNetRtsAccounts(auth, discord);
builder.Services.AddNetRtsRateLimits(options);
builder.Services.AddCors(cors => cors.AddDefaultPolicy(policy => policy.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod()));
builder.Services.AddNetRtsOpenApi();
builder.Services.Configure<RouteHandlerOptions>(o => o.ThrowOnBadRequest = true);
builder.WebHost.ConfigureKestrel(kestrel => kestrel.Limits.MaxRequestBodySize = ApiErrors.MaxRequestBodyBytes);
// Brotli or gzip for the site's JavaScript, CSS, JSON and HTML: three.js alone shrinks from 690 KB
// to under 200 KB, which is most of what the 3D view waits for on a slow connection.
builder.Services.AddResponseCompression(o =>
{
    o.EnableForHttps = true;
    o.Providers.Add<BrotliCompressionProvider>();
    o.Providers.Add<GzipCompressionProvider>();
    o.MimeTypes = ResponseCompressionDefaults.MimeTypes.Concat(["text/javascript", "image/svg+xml"]);
});
builder.Services.Configure<BrotliCompressionProviderOptions>(o => o.Level = System.IO.Compression.CompressionLevel.Optimal);
builder.Services.AddSingleton<VersionedAssets>();

var app = builder.Build();

// Fail at startup, not at the first match, if NetRts:Rules names a rule set that doesn't exist.
_ = app.Services.GetRequiredService<IOptions<NetRtsOptions>>().Value.RuleSet;

await InitializeDatabaseAsync(app.Services);

app.UseApiErrors();
app.UseResponseCompression();
// The page, naming its scripts and stylesheets under /v/{version}/ (kept by the browser for good), and
// those addresses mapped back onto wwwroot. Before the static files, which serve them.
app.UseVersionedAssets();
app.UseDefaultFiles();
var contentTypes = new FileExtensionContentTypeProvider();
// The Colab notebook (#/colab): its source, which the page splits into blocks, and the notebook itself.
contentTypes.Mappings[".py"] = "text/plain; charset=utf-8";
contentTypes.Mappings[".ipynb"] = "application/x-ipynb+json";
// The API page's request files (#/api) for VS Code, Visual Studio and Rider.
contentTypes.Mappings[".http"] = "text/plain; charset=utf-8";
app.UseStaticFiles(new StaticFileOptions
{
    ContentTypeProvider = contentTypes,
    // Always revalidate so a redeploy never leaves spectators on stale JavaScript, except a file asked for
    // under the current version's address, which a redeploy replaces with a new address.
    OnPrepareResponse = ctx => ctx.Context.Response.Headers.CacheControl = VersionedAssets.CacheControlFor(ctx.Context),
});
app.UseCors();
app.UseAuthentication();
app.UseRateLimiter();
app.UseAuthorization();

app.MapNetRtsApiReference();
app.MapDefaultEndpoints();
app.MapPlayerEndpoints();
app.MapMatchEndpoints();
app.MapBlockEndpoints();
NetRts.Server.Pickup.PickupEndpoints.MapPickupEndpoints(app);
app.MapAccountEndpoints();
app.MapAccountStrategyEndpoints();
app.MapAchievementEndpoints();
app.MapPeopleEndpoints();
app.MapRecapEndpoints();
NetRts.Server.Stats.StatsEndpoints.MapStatsEndpoints(app);
app.MapFallback("/api/{**path}", () => ApiErrors.Error(404, "NOT_FOUND", "No such API endpoint. See /scalar."));

await app.RunAsync();

static async Task InitializeDatabaseAsync(IServiceProvider services)
{
    await using var scope = services.CreateAsyncScope();
    var db = scope.ServiceProvider.GetRequiredService<NetRtsDb>();
    var logger = scope.ServiceProvider.GetRequiredService<ILogger<NetRtsDb>>();
    var applied = await DatabaseMigrator.MigrateAsync(db, logger);
    await SkillBackfill.RunAsync(db, logger);
    if (applied.Any(m => m.EndsWith("_" + ScorePointsBackfill.Migration, StringComparison.Ordinal)))
    {
        await ScorePointsBackfill.RunAsync(db, logger);
    }

    if (applied.Any(m => m.EndsWith("_" + RankChanges.Migration, StringComparison.Ordinal)))
    {
        await RankChanges.BackfillAsync(db, scope.ServiceProvider.GetRequiredService<IOptions<DiscordOptions>>(), logger);
    }

    var directory = services.GetRequiredService<HouseBotDirectory>();
    foreach (var bot in HouseBots.All)
    {
        var name = HouseBotDirectory.PlayerName(bot.Name);
        var record = await db.Players.FirstOrDefaultAsync(p => p.Name == name);
        if (record is null)
        {
            record = new PlayerRecord
            {
                Id = Guid.NewGuid(),
                Name = name,
                IsHouseBot = true,
                ApiKeyHash = ApiKeys.Hash(ApiKeys.Generate()), // unusable: nobody ever sees this key
                CreatedAt = DateTime.UtcNow,
            };
            db.Players.Add(record);
        }

        directory.Register(bot.Name, record.Id);
    }

    await db.SaveChangesAsync();
}

/// <summary>Exposed for WebApplicationFactory in tests.</summary>
public partial class Program;
