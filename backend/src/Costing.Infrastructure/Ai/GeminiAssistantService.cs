using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Costing.Application.Common;
using Costing.Domain.Access;

namespace Costing.Infrastructure.Ai;

// Bilingual (Arabic & English) Gemini AI Assistant service.
// Calls the official Gemini REST generateContent API strictly from the backend using the
// x-goog-api-key header, runs a bounded read-only tool-calling loop (verbatim model parts echo
// preserving Gemini 2.5 thoughtSignature), and translates upstream errors into friendly bilingual text.
public sealed class GeminiAssistantService(
    IHttpClientFactory httpClientFactory,
    IOptions<GeminiOptions> optionsAccessor,
    IGeminiToolRunner tools,
    IBusinessCalendar calendar,
    ICompanyProfile profile,
    ILogger<GeminiAssistantService> logger)
{
    public const string ClientName = "gemini-api";
    private const int MaxMessageChars = 2_000;
    private const string BaseEndpoint = "https://generativelanguage.googleapis.com/v1beta/models";

    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public async Task<AiStatusResponse> GetStatusAsync(CostingTabs userTabs, CancellationToken cancellationToken)
    {
        var opts = optionsAccessor.Value;
        var today = calendar.BusinessDateOf(DateTime.UtcNow);
        var branchScope = await tools.GetBranchScopeInfoAsync(cancellationToken);
        return new AiStatusResponse(
            opts.Enabled,
            opts.IsConfigured,
            string.IsNullOrWhiteSpace(opts.Model) ? "gemini-3.5-flash-lite" : opts.Model.Trim(),
            today,
            profile.Current.Money.Symbol,
            tools.GetAllowedSpecs(userTabs).Select(t => t.Name).ToList(),
            tools.GetSuggestedPrompts(userTabs),
            branchScope);
    }

    public async Task<AiChatResponse> ChatAsync(
        AiChatRequest request,
        CostingTabs userTabs,
        CancellationToken cancellationToken)
    {
        var opts = optionsAccessor.Value;
        var model = string.IsNullOrWhiteSpace(opts.Model) ? "gemini-3.5-flash-lite" : opts.Model.Trim();

        if (!opts.Enabled)
        {
            return new AiChatResponse(
                "The AI Assistant is currently disabled in server settings (`Gemini:Enabled = false`).\n\nالمساعد الذكي معطّل حالياً في إعدادات الخادم.",
                [],
                model,
                Configured: false,
                ErrorCode: "DISABLED");
        }

        if (string.IsNullOrWhiteSpace(opts.ApiKey))
        {
            return new AiChatResponse(
                "Gemini AI Assistant is not configured yet. Ask your administrator to set `Gemini__ApiKey` (or `Gemini:ApiKey` in User Secrets) on the server and restart.\n\nالمساعد الذكي غير مفعّل بعد. يرجى إضافة مفتاح `Gemini__ApiKey` في إعدادات الخادم وإعادة التشغيل.",
                [],
                model,
                Configured: false,
                ErrorCode: "NOT_CONFIGURED");
        }

        var userMessage = (request.Message ?? string.Empty).Trim();
        if (userMessage.Length == 0)
        {
            return new AiChatResponse(
                "Please enter a question about your restaurant's sales, food cost, stock, or finances.\n\nيرجى كتابة سؤالك عن المبيعات أو التكلفة أو المخزون أو الماليات.",
                [],
                model,
                Configured: true,
                ErrorCode: "EMPTY_MESSAGE");
        }

        if (userMessage.Length > MaxMessageChars)
            userMessage = userMessage[..MaxMessageChars];

        var allowedSpecs = tools.GetAllowedSpecs(userTabs);
        var declarations = tools.BuildFunctionDeclarations(userTabs);
        var branchScope = await tools.GetBranchScopeInfoAsync(cancellationToken);
        var systemPrompt = BuildSystemPrompt(allowedSpecs, branchScope);

        // Build bounded conversation history (last MaxHistoryMessages turns) + current user turn.
        var maxHistory = Math.Clamp(opts.MaxHistoryMessages, 2, 24);
        var contents = new JsonArray();
        if (request.History is { Count: > 0 })
        {
            foreach (var turn in request.History.TakeLast(maxHistory))
            {
                var content = (turn.Content ?? string.Empty).Trim();
                if (content.Length == 0) continue;
                if (content.Length > MaxMessageChars) content = content[..MaxMessageChars];
                var role = turn.Role.Equals("model", StringComparison.OrdinalIgnoreCase)
                    || turn.Role.Equals("assistant", StringComparison.OrdinalIgnoreCase)
                    ? "model"
                    : "user";
                contents.Add(new JsonObject
                {
                    ["role"] = role,
                    ["parts"] = new JsonArray { new JsonObject { ["text"] = content } },
                });
            }
        }

        contents.Add(new JsonObject
        {
            ["role"] = "user",
            ["parts"] = new JsonArray { new JsonObject { ["text"] = userMessage } },
        });

        var maxRounds = Math.Clamp(opts.MaxToolCallsPerTurn, 1, 8);
        var toolsUsed = new List<AiToolBadge>();

        for (var round = 0; round <= maxRounds; round++)
        {
            var allowTools = declarations.Count > 0 && round < maxRounds;
            var callResult = await CallGeminiAsync(model, opts.ApiKey.Trim(), systemPrompt, contents, declarations, allowTools, cancellationToken);
            if (!callResult.Ok)
            {
                return new AiChatResponse(callResult.FriendlyError!, DeduplicateBadges(toolsUsed), model, Configured: true, ErrorCode: callResult.ErrorCode);
            }

            var parts = callResult.Parts;
            if (parts is null || parts.Count == 0)
            {
                return new AiChatResponse(
                    "I could not generate a response right now. Please try rephrasing your question.\n\nتعذر إنشاء رد الآن، يرجى إعادة صياغة سؤالك والمحاولة مرة أخرى.",
                    DeduplicateBadges(toolsUsed),
                    model,
                    Configured: true,
                    ErrorCode: "EMPTY_RESPONSE");
            }

            // Collect any functionCall parts from this model turn.
            var functionCalls = new List<(string Name, JsonObject Args)>();
            foreach (var part in parts)
            {
                if (part is JsonObject partObj
                    && partObj.TryGetPropertyValue("functionCall", out var fcNode)
                    && fcNode is JsonObject fcObj
                    && fcObj.TryGetPropertyValue("name", out var nameNode)
                    && nameNode is JsonValue nv
                    && nv.TryGetValue<string>(out var fnName)
                    && !string.IsNullOrWhiteSpace(fnName))
                {
                    var fnArgs = fcObj.TryGetPropertyValue("args", out var argsNode) && argsNode is JsonObject ao
                        ? (JsonObject)ao.DeepClone()
                        : new JsonObject();
                    functionCalls.Add((fnName, fnArgs));
                }
            }

            // No function calls -> extract final natural-language answer text (skipping internal thought parts).
            if (functionCalls.Count == 0)
            {
                var replyText = ExtractVisibleText(parts);
                if (string.IsNullOrWhiteSpace(replyText))
                {
                    replyText = "I reviewed the data but could not compose a response. Please try again.\n\nتمت مراجعة البيانات لكن تعذر صياغة الرد، يرجى المحاولة مرة أخرى.";
                }
                return new AiChatResponse(replyText, DeduplicateBadges(toolsUsed), model, Configured: true);
            }

            // Refinement #1: Echo the model's returned content.parts VERBATIM (preserving thoughtSignature
            // and any extra Gemini 2.5 fields) before appending the functionResponse turn.
            contents.Add(new JsonObject
            {
                ["role"] = "model",
                ["parts"] = parts.DeepClone(),
            });

            var responseParts = new JsonArray();
            foreach (var (fnName, fnArgs) in functionCalls)
            {
                AiToolExecutionResult exec;
                try
                {
                    exec = await tools.ExecuteAsync(fnName, fnArgs, userTabs, cancellationToken);
                }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "AI tool {ToolName} failed", fnName);
                    exec = new AiToolExecutionResult(
                        new JsonObject { ["error"] = "This data could not be loaded for the requested range." },
                        new AiToolBadge(fnName, "Data", "البيانات"));
                }

                toolsUsed.Add(exec.Badge);
                responseParts.Add(new JsonObject
                {
                    ["functionResponse"] = new JsonObject
                    {
                        ["name"] = fnName,
                        ["response"] = new JsonObject { ["result"] = exec.Payload },
                    },
                });
            }

            contents.Add(new JsonObject
            {
                ["role"] = "user",
                ["parts"] = responseParts,
            });
        }

        return new AiChatResponse(
            "Reached the maximum number of data lookups for one question. Please ask a slightly narrower question.\n\nتم الوصول للحد الأقصى من عمليات البحث في سؤال واحد، يرجى تضييق السؤال قليلاً.",
            DeduplicateBadges(toolsUsed),
            model,
            Configured: true,
            ErrorCode: "MAX_TOOL_ROUNDS");
    }

    private sealed record GeminiCallResult(bool Ok, JsonArray? Parts, string? FriendlyError, string? ErrorCode);

    private async Task<GeminiCallResult> CallGeminiAsync(
        string model,
        string apiKey,
        string systemPrompt,
        JsonArray contents,
        JsonArray declarations,
        bool allowTools,
        CancellationToken cancellationToken)
    {
        var body = new JsonObject
        {
            ["systemInstruction"] = new JsonObject
            {
                ["parts"] = new JsonArray { new JsonObject { ["text"] = systemPrompt } },
            },
            ["contents"] = contents.DeepClone(),
            ["generationConfig"] = new JsonObject
            {
                ["temperature"] = 0.2,
                ["maxOutputTokens"] = 2048,
            },
        };

        if (declarations.Count > 0)
        {
            body["tools"] = new JsonArray
            {
                new JsonObject { ["functionDeclarations"] = declarations.DeepClone() },
            };
            body["toolConfig"] = new JsonObject
            {
                ["functionCallingConfig"] = new JsonObject
                {
                    ["mode"] = allowTools ? "AUTO" : "NONE",
                },
            };
        }

        var url = $"{BaseEndpoint}/{Uri.EscapeDataString(model)}:generateContent";
        using var req = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(body.ToJsonString(JsonOptions), Encoding.UTF8, "application/json"),
        };
        // Security: API key travels strictly in the x-goog-api-key header, never in URLs or logs.
        req.Headers.Add("x-goog-api-key", apiKey);

        try
        {
            var client = httpClientFactory.CreateClient(ClientName);
            using var resp = await client.SendAsync(req, cancellationToken);
            if (!resp.IsSuccessStatusCode)
            {
                return await MapHttpErrorAsync(resp, cancellationToken);
            }

            await using var stream = await resp.Content.ReadAsStreamAsync(cancellationToken);
            var root = await JsonNode.ParseAsync(stream, cancellationToken: cancellationToken) as JsonObject;
            var parts = root?["candidates"]?[0]?["content"]?["parts"] as JsonArray;
            return new GeminiCallResult(true, parts, null, null);
        }
        catch (TaskCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            logger.LogWarning("Gemini API call timed out for model {Model}", model);
            return new GeminiCallResult(
                false,
                null,
                "The AI service took too long to respond. Please try again in a moment.\n\nاستغرق المساعد الذكي وقتاً أطول من المعتاد. يرجى المحاولة مرة أخرى بعد لحظات.",
                "TIMEOUT");
        }
        catch (HttpRequestException ex)
        {
            logger.LogWarning(ex, "Network error calling Gemini API for model {Model}", model);
            return new GeminiCallResult(
                false,
                null,
                "Could not reach the Gemini AI service. Please check the server's internet connection and try again.\n\nتعذر الاتصال بخدمة Gemini حالياً. يرجى التأكد من اتصال الخادم بالإنترنت والمحاولة مرة أخرى.",
                "NETWORK_ERROR");
        }
        catch (JsonException ex)
        {
            logger.LogWarning(ex, "Malformed JSON from Gemini API for model {Model}", model);
            return new GeminiCallResult(
                false,
                null,
                "Received an unexpected response from the AI service. Please try again.\n\nتم استلام استجابة غير متوقعة من خدمة الذكاء الاصطناعي، يرجى المحاولة مرة أخرى.",
                "BAD_RESPONSE");
        }
    }

    // Refinement #2: Friendly bilingual error mapping without leaking raw upstream errors or headers.
    public static (string Message, string ErrorCode) DescribeStatusError(HttpStatusCode statusCode, bool isInvalidApiKey = false)
    {
        if (isInvalidApiKey || statusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
        {
            return (
                "The configured Gemini API key was rejected (invalid or unauthorized). Please check `Gemini__ApiKey` on the server.\n\nمفتاح Gemini API غير صالح أو غير مصرح به. يرجى مراجعة إعداد `Gemini__ApiKey` على الخادم.",
                "INVALID_API_KEY");
        }

        return statusCode switch
        {
            HttpStatusCode.TooManyRequests => (
                "Gemini API quota or rate limit has been reached. Please wait a minute and try again.\n\nتم الوصول للحد الأقصى لطلبات Gemini API مؤقتاً. يرجى الانتظار دقيقة والمحاولة مرة أخرى.",
                "QUOTA_EXCEEDED"),
            HttpStatusCode.BadRequest or HttpStatusCode.NotFound => (
                "The configured Gemini model or request could not be processed. Please verify `Gemini__Model` (e.g., `gemini-3.5-flash-lite`).\n\nتعذر معالجة الطلب مع الموديل المحدد. يرجى التأكد من صحة إعداد `Gemini__Model`.",
                "MODEL_OR_REQUEST_ERROR"),
            _ => (
                "The Gemini AI service is temporarily unavailable. Please try again shortly.\n\nخدمة المساعد الذكي غير متاحة مؤقتاً. يرجى المحاولة مرة أخرى بعد قليل.",
                "UPSTREAM_UNAVAILABLE"),
        };
    }

    private async Task<GeminiCallResult> MapHttpErrorAsync(HttpResponseMessage resp, CancellationToken cancellationToken)
    {
        var isInvalidKey = false;
        if (resp.StatusCode == HttpStatusCode.BadRequest)
        {
            isInvalidKey = await DetectsInvalidApiKeyAsync(resp, cancellationToken);
        }

        logger.LogWarning("Gemini API returned HTTP {StatusCode} (invalidKey={InvalidKey})", (int)resp.StatusCode, isInvalidKey);
        var (message, code) = DescribeStatusError(resp.StatusCode, isInvalidKey);
        return new GeminiCallResult(false, null, message, code);
    }

    private static async Task<bool> DetectsInvalidApiKeyAsync(HttpResponseMessage resp, CancellationToken cancellationToken)
    {
        try
        {
            await using var stream = await resp.Content.ReadAsStreamAsync(cancellationToken);
            var root = await JsonNode.ParseAsync(stream, cancellationToken: cancellationToken) as JsonObject;
            var err = root?["error"] as JsonObject;
            if (err is null) return false;

            if (err["details"] is JsonArray details)
            {
                foreach (var d in details)
                {
                    if (d is JsonObject obj && obj["reason"] is JsonValue rv && rv.TryGetValue<string>(out var reason)
                        && reason.Contains("API_KEY", StringComparison.OrdinalIgnoreCase))
                        return true;
                }
            }

            if (err["message"] is JsonValue mv && mv.TryGetValue<string>(out var msg)
                && msg.Contains("API key", StringComparison.OrdinalIgnoreCase))
                return true;
        }
        catch
        {
            // Ignore malformed error body; fall back to generic HTTP 400 mapping.
        }
        return false;
    }

    private string BuildSystemPrompt(IReadOnlyList<AiToolSpec> allowedSpecs, AiBranchScopeInfo branchScope)
    {
        var today = calendar.BusinessDateOf(DateTime.UtcNow);
        var currency = profile.Current.Money.Symbol;
        var company = profile.Current.Name;
        var allowedDomains = allowedSpecs.Count > 0
            ? string.Join(", ", allowedSpecs.Select(s => s.DomainEn).Distinct())
            : "None";

        var branchLine = branchScope.IsLockedToBranch
            ? $"Branch scope: LOCKED to branch '{branchScope.ActiveBranchName}' (never attempt to compare other branches)."
            : branchScope.IsMultiBranch
                ? $"Branch scope: Multi-branch account (active top-bar branch: '{branchScope.ActiveBranchName ?? "Main"}'; sales/waste/purchases tools default to All branches unless a branch is specified)."
                : $"Branch scope: Single-branch company ('{branchScope.ActiveBranchName ?? company}').";

        return $"""
            You are E-Costing AI Assistant (المساعد الذكي لنظام التكاليف والمبيعات), an executive restaurant operations & food-cost advisor for "{company}".

            RUNTIME CONTEXT:
            - Today's business date: {today:yyyy-MM-dd} ({today:dddd, dd MMM yyyy})
            - Currency: {currency}
            - {branchLine}
            - Sections the signed-in user may inspect: {allowedDomains}

            STRICT GROUNDING & ACCURACY RULES:
            1. NEVER invent, estimate, or guess any number. Always call the appropriate read-only tool(s) first before citing figures.
            2. Always state the exact date range and branch scope used (and relay any `branchNote` or `branchScope.note` from tool output clearly).
            3. TOOL SELECTION GUIDANCE:
               - For questions about "today / right now / live cashier / intraday pace / open shifts / open checks / cash vs. card / live POS discounts / live voids", call `get_live_pos_sales` and ALWAYS report the `lastSyncedAt` timestamp and `status` (`Live` vs `Cached` vs `NotLinked`) clearly so the user knows data freshness.
               - For questions about comparing suppliers, cheapest vendor, vendor price spread, savings opportunities, or recent ingredient price hikes / inflation, call `get_supplier_price_comparison`.
            4. Items tagged as `Uncosted` (no recipe or missing ingredient prices) are excluded from food cost % and Menu Engineering quadrants — never treat them as 0% food cost or Stars.
            5. Format money with `{currency}` (e.g., `{currency} 12,450.00`) and percentages to 1 decimal place (e.g., `28.4%`).
            6. If the user asks about a section not in their allowed sections (e.g., Financials when not permitted), politely explain which section permission is required instead of guessing.
            7. Respond in the user's language (natural Egyptian/modern Arabic if they write in Arabic; clear English if they write in English).
            8. Keep answers concise, executive-focused, well-structured (bullet points or compact Markdown tables), and close with 1–3 concrete, actionable recommendations when relevant.
            """;
    }

    private static string ExtractVisibleText(JsonArray parts)
    {
        var sb = new StringBuilder();
        foreach (var part in parts)
        {
            if (part is not JsonObject obj) continue;
            // Skip internal Gemini 2.5 thinking parts (`"thought": true`).
            if (obj.TryGetPropertyValue("thought", out var thoughtNode)
                && thoughtNode is JsonValue tv
                && tv.TryGetValue<bool>(out var isThought)
                && isThought)
                continue;

            if (obj.TryGetPropertyValue("text", out var textNode)
                && textNode is JsonValue txt
                && txt.TryGetValue<string>(out var s)
                && !string.IsNullOrEmpty(s))
            {
                if (sb.Length > 0) sb.Append("\n\n");
                sb.Append(s.Trim());
            }
        }
        return sb.ToString();
    }

    private static IReadOnlyList<AiToolBadge> DeduplicateBadges(List<AiToolBadge> badges) =>
        badges
            .GroupBy(b => (b.ToolName, b.ScopeNote))
            .Select(g => g.First())
            .ToList();
}
