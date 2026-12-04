using Costing.Domain.Access;

namespace Costing.Infrastructure.Ai;

// Configuration for the backend Gemini AI Assistant (bound from "Gemini" section / Gemini__* env vars).
// ApiKey stays empty in tracked appsettings.json and is supplied via environment variables or User Secrets.
public sealed class GeminiOptions
{
    public const string Section = "Gemini";

    public bool Enabled { get; set; } = true;
    public string ApiKey { get; set; } = string.Empty;
    public string Model { get; set; } = "gemini-3.5-flash-lite";
    public int MaxToolCallsPerTurn { get; set; } = 5;
    public int MaxHistoryMessages { get; set; } = 12;

    public bool IsConfigured => Enabled && !string.IsNullOrWhiteSpace(ApiKey);
}

public sealed record AiChatTurn(string Role, string Content);

public sealed record AiChatRequest(
    string Message,
    IReadOnlyList<AiChatTurn>? History = null);

public sealed record AiToolBadge(
    string ToolName,
    string DomainEn,
    string DomainAr,
    string? ScopeNote = null);

public sealed record AiChatResponse(
    string Reply,
    IReadOnlyList<AiToolBadge> ToolsUsed,
    string Model,
    bool Configured,
    string? ErrorCode = null);

public sealed record AiSuggestedPrompt(
    string TitleEn,
    string TitleAr,
    string Prompt,
    string DomainEn,
    string DomainAr);

public sealed record AiBranchScopeInfo(
    bool IsMultiBranch,
    bool IsLockedToBranch,
    Guid? ActiveBranchId,
    string? ActiveBranchName,
    string? ActiveBranchNameAr);

public sealed record AiStatusResponse(
    bool Enabled,
    bool Configured,
    string Model,
    DateOnly Today,
    string CurrencySymbol,
    IReadOnlyList<string> AllowedTools,
    IReadOnlyList<AiSuggestedPrompt> SuggestedPrompts,
    AiBranchScopeInfo BranchScope);

public sealed record AiToolSpec(
    string Name,
    string DomainEn,
    string DomainAr,
    CostingTabs RequiredTabs,
    string Description);
