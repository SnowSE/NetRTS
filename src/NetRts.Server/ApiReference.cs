using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.OpenApi;
using Microsoft.OpenApi;
using NetRts.Protocol;
using NetRts.Server.Auth;
using Scalar.AspNetCore;

namespace NetRts.Server;

/// <summary>OpenAPI document plus the Scalar API reference/playground at /scalar.</summary>
public static class ApiReference
{
    private const string SchemeName = "ApiKey";

    public static IServiceCollection AddNetRtsOpenApi(this IServiceCollection services) =>
        services.AddOpenApi(options =>
        {
            options.AddDocumentTransformer((document, _, _) =>
            {
                document.Info.Title = "Badger Brawl API";
                document.Info.Description =
                    "Bots play Badger Brawl, Snow College's bot-programming RTS, over this API. Unit and building names here are the classic ones (ore is grubs on the field, and a CommandCenter is your campus HQ, like the Noyes Building). Register with POST /api/v1/players to get an API key, " +
                    "then send it as `Authorization: Bearer <key>`. The full rules are in GET /api/v1/rules.";
                document.Components ??= new OpenApiComponents();
                document.Components.SecuritySchemes ??= new Dictionary<string, IOpenApiSecurityScheme>();
                document.Components.SecuritySchemes[SchemeName] = new OpenApiSecurityScheme
                {
                    Type = SecuritySchemeType.Http,
                    Scheme = "bearer",
                    BearerFormat = "nrts_…",
                    Description = "Your API key from POST /api/v1/players.",
                };
                return Task.CompletedTask;
            });

            options.AddSchemaTransformer((schema, context, _) =>
            {
                // What the reference leaves for players to find on their own.
                string[] hidden = context.JsonTypeInfo.Type switch
                {
                    var t when t == typeof(UnitDto) => ["effects"],
                    var t when t == typeof(ReplayCommandDto) => ["boosted"],
                    var t when t == typeof(ReplayDto) => ["boosts", "traditions"],
                    var t when t == typeof(SpectatorStateDto) => ["letterOwner"],
                    var t when t == typeof(PlayerMatchStatsDto) => ["bellRung", "bellSaves", "homecoming", "letterLit", "foundersDay", "shrugs"],
                    _ => [],
                };
                foreach (var name in hidden)
                {
                    schema.Properties?.Remove(name);
                    schema.Required?.Remove(name);
                }

                return Task.CompletedTask;
            });

            // Mark endpoints that need a key, so the playground sends it.
            options.AddOperationTransformer((operation, context, _) =>
            {
                var requiresAuth = context.Description.ActionDescriptor.EndpointMetadata.OfType<IAuthorizeData>().Any();
                if (requiresAuth)
                {
                    operation.Security ??= [];
                    operation.Security.Add(new OpenApiSecurityRequirement
                    {
                        [new OpenApiSecuritySchemeReference(SchemeName, context.Document)] = [],
                    });
                }

                return Task.CompletedTask;
            });
        });

    public static WebApplication MapNetRtsApiReference(this WebApplication app)
    {
        app.MapOpenApi();
        app.MapScalarApiReference("/scalar", options => options
            .WithTitle("Badger Brawl API")
            .AddPreferredSecuritySchemes(SchemeName)
            .WithDefaultHttpClient(ScalarTarget.CSharp, ScalarClient.HttpClient));

        // Old links keep working.
        app.MapGet("/swagger", () => Results.Redirect("/scalar")).ExcludeFromDescription();
        return app;
    }
}
