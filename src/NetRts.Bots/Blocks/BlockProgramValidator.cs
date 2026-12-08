using NetRts.Protocol;

namespace NetRts.Bots.Blocks;

/// <summary>
/// Checks a Block Bot program before the server runs it. A program is data, never code: it can only
/// use the conditions and actions listed here, and it has size limits, so a bad one can't slow a match.
/// </summary>
public static class BlockProgramValidator
{
    public const int MaxRules = 40;
    public const int MaxActionsPerRule = 12;
    public const int MaxDepth = 6;
    public const int MaxSwitches = 8;
    public const int MaxNameLength = 40;
    public const int MaxNumber = 100_000;
    public const int MaxSwitchNameLength = 24;
    public const int MaxMixUnits = 8;
    public const int MaxEverySeconds = 3600;

    /// <summary>The most house bots a free-for-all takes: the biggest map (16 players) less you.</summary>
    public const int MaxOpponents = 15;

    public static readonly IReadOnlyList<string> Ops = ["<", "<=", ">", ">=", "="];
    public static readonly IReadOnlyList<string> ConditionKinds = ["always", "enemyNearBase", "seeEnemy", "enemies", "underAttack", "hqHealth", "count", "grubsLeft", "minute", "switch", "and", "or", "not"];
    public static readonly IReadOnlyList<string> ActionKinds = ["train", "trainMix", "trainCounter", "build", "research", "attack", "defend", "retreat", "scout", "expand", "setSwitch"];

    /// <summary>What an enemies condition counts (of the enemies you can see).</summary>
    public static readonly IReadOnlyList<string> EnemyCountable = ["fighters", "workers", "buildings", .. Enum.GetNames<UnitType>().Where(t => t != nameof(UnitType.Worker)), .. Enum.GetNames<BuildingType>()];

    /// <summary>What an underAttack condition watches (of yours).</summary>
    public static readonly IReadOnlyList<string> Attackable = ["units", "workers", "fighters", .. Enum.GetNames<UnitType>().Where(t => t != nameof(UnitType.Worker)), "buildings", .. Enum.GetNames<BuildingType>()];
    public static readonly IReadOnlyList<string> Targets = ["enemyBase", "nearestEnemy"];
    public static readonly IReadOnlyList<string> ScoutTargets = ["enemyBase", "explore"];
    public static readonly IReadOnlyList<BuildingType> ExpandBuildings = [BuildingType.ResourceDepot, BuildingType.CommandCenter];

    /// <summary>
    /// Everything a program may say, for editors to build their pickers from (GET /api/v1/blocks/vocabulary), so
    /// the lists and limits live here and nowhere else.
    /// </summary>
    public static BlockVocabularyDto Vocabulary { get; } = new()
    {
        ConditionKinds = ConditionKinds,
        ActionKinds = ActionKinds,
        Ops = Ops,
        Targets = Targets,
        ScoutTargets = ScoutTargets,
        Sites = Enum.GetNames<SitePreference>(),
        Who = ["fighters", .. Enum.GetValues<UnitType>().Where(t => t != UnitType.Worker).Select(t => t.ToString())],
        Countable = ["grubs", "workers", "fighters", .. Enum.GetNames<UnitType>(), .. Enum.GetNames<BuildingType>()],
        EnemyCountable = EnemyCountable,
        Attackable = Attackable,
        ExpandBuildings = ExpandBuildings,
        Limits = new BlockLimitsDto
        {
            MaxRules = MaxRules,
            MaxActionsPerRule = MaxActionsPerRule,
            MaxDepth = MaxDepth,
            MaxSwitches = MaxSwitches,
            MaxNameLength = MaxNameLength,
            MaxSwitchNameLength = MaxSwitchNameLength,
            MaxNumber = MaxNumber,
            MaxMixUnits = MaxMixUnits,
            MaxEverySeconds = MaxEverySeconds,
            MaxOpponents = MaxOpponents,
        },
        Defaults = new BlockDefaultsDto(),
    };

    /// <summary>Null when the program is fine, else a message saying what's wrong (for the editor to show).</summary>
    public static string? Validate(BlockProgramDto? program)
    {
        if (program is null)
        {
            return "Send a program.";
        }

        if ((program.Name ?? "").Length > MaxNameLength)
        {
            return $"Strategy names are at most {MaxNameLength} characters.";
        }

        var switches = program.Switches ?? [];
        if (switches.Count > MaxSwitches)
        {
            return $"At most {MaxSwitches} switches.";
        }

        if (switches.Any(s => string.IsNullOrWhiteSpace(s) || s.Length > MaxSwitchNameLength))
        {
            return $"Switch names are 1-{MaxSwitchNameLength} characters.";
        }

        if (switches.Distinct(StringComparer.OrdinalIgnoreCase).Count() != switches.Count)
        {
            return "Two switches have the same name.";
        }

        var rules = program.Rules ?? [];
        if (rules.Count > MaxRules)
        {
            return $"At most {MaxRules} rules.";
        }

        for (var i = 0; i < rules.Count; i++)
        {
            var rule = rules[i];
            if (rule is null)
            {
                return $"Rule {i + 1} is empty.";
            }

            if (Condition(rule.When, switches, 1) is { } bad)
            {
                return $"Rule {i + 1}: {bad}";
            }

            if (rule.Once && rule.EverySeconds is not null)
            {
                return $"Rule {i + 1}: a rule runs only once, or at most every so many seconds, not both.";
            }

            if (rule.EverySeconds is { } every && (every < 1 || every > MaxEverySeconds))
            {
                return $"Rule {i + 1}: a rule can wait 1 to {MaxEverySeconds} seconds between runs.";
            }

            var actions = rule.Do ?? [];
            if (actions.Count > MaxActionsPerRule)
            {
                return $"Rule {i + 1}: at most {MaxActionsPerRule} actions.";
            }

            foreach (var action in actions)
            {
                if (Action(action, switches) is { } badAction)
                {
                    return $"Rule {i + 1}: {badAction}";
                }
            }
        }

        return null;
    }

    private static string? Condition(BlockConditionDto? c, IReadOnlyList<string> switches, int depth)
    {
        if (c is null)
        {
            return "a condition is missing.";
        }

        if (depth > MaxDepth)
        {
            return $"conditions nest at most {MaxDepth} deep.";
        }

        switch (c.Kind)
        {
            case "always" or "enemyNearBase" or "seeEnemy":
                return null;
            case "count":
                if (c.What is null || !IsCountable(c.What))
                {
                    return $"can't count '{c.What}'.";
                }

                return Comparison(c);
            case "minute" or "grubsLeft":
                return Comparison(c);
            case "enemies":
                return c.What is null || !EnemyCountable.Contains(c.What, StringComparer.OrdinalIgnoreCase)
                    ? $"can't count enemy '{c.What}'."
                    : Comparison(c);
            case "underAttack":
                return c.What is null || !Attackable.Contains(c.What, StringComparer.OrdinalIgnoreCase)
                    ? $"can't watch '{c.What}' for attacks."
                    : null;
            case "hqHealth":
                return Comparison(c) ?? (c.Value > 100 ? "health is 0 to 100 percent." : null);
            case "switch":
                return c.Name is not null && switches.Contains(c.Name, StringComparer.OrdinalIgnoreCase)
                    ? null
                    : $"there's no switch called '{c.Name}'.";
            case "and" or "or":
                return Condition(c.A, switches, depth + 1) ?? Condition(c.B, switches, depth + 1);
            case "not":
                return Condition(c.A, switches, depth + 1);
            default:
                return $"unknown condition '{c.Kind}'.";
        }
    }

    private static string? Comparison(BlockConditionDto c) =>
        c.Op is null || !Ops.Contains(c.Op) ? $"unknown comparison '{c.Op}'."
        : c.Value is not { } v || v < 0 || v > MaxNumber ? $"numbers are 0 to {MaxNumber}."
        : null;

    public static bool IsCountable(string what) =>
        what.Equals("grubs", StringComparison.OrdinalIgnoreCase)
        || what.Equals("workers", StringComparison.OrdinalIgnoreCase)
        || what.Equals("fighters", StringComparison.OrdinalIgnoreCase)
        || Enum.TryParse<UnitType>(what, true, out _)
        || Enum.TryParse<BuildingType>(what, true, out _);

    public static bool IsWho(string? who) =>
        who is null
        || who.Equals("fighters", StringComparison.OrdinalIgnoreCase)
        || (Enum.TryParse<UnitType>(who, true, out var type) && type != UnitType.Worker);

    private static string? Action(BlockActionDto? a, IReadOnlyList<string> switches)
    {
        if (a is null)
        {
            return "an action is empty.";
        }

        return a.Kind switch
        {
            "train" => a.Unit is null ? "train what?" : null,
            "trainMix" => a.Units is not { Count: > 0 and <= MaxMixUnits } ? $"a mix has 1 to {MaxMixUnits} units." : null,
            "trainCounter" => null,
            "build" => a.Building is null ? "build what?"
                : a.Site is not null && !Enum.TryParse<SitePreference>(a.Site, true, out _) ? $"unknown place '{a.Site}'."
                : null,
            "research" => a.Upgrade is null ? "research what?" : null,
            "attack" => !IsWho(a.Who) ? $"unknown unit '{a.Who}'."
                : a.Target is not null && !Targets.Contains(a.Target) ? $"unknown target '{a.Target}'."
                : a.Percent is < 1 or > 100 ? "attack with 1 to 100 percent."
                : null,
            "setSwitch" => a.Name is null || !switches.Contains(a.Name, StringComparer.OrdinalIgnoreCase) ? $"there's no switch called '{a.Name}'."
                : a.On is null ? "turn the switch on or off?"
                : null,
            "defend" or "retreat" => !IsWho(a.Who) ? $"unknown unit '{a.Who}'." : null,
            "scout" => a.Target is not null && !ScoutTargets.Contains(a.Target) ? $"unknown place to scout '{a.Target}'." : null,
            "expand" => a.Building is null || ExpandBuildings.Contains(a.Building.Value) ? null
                : $"expand builds a {BuildingType.ResourceDepot} or a {BuildingType.CommandCenter}, not a {a.Building}.",
            _ => $"unknown action '{a.Kind}'.",
        };
    }
}
