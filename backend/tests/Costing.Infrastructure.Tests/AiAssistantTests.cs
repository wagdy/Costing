using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Costing.Application.Common;
using Costing.Domain.Access;
using Costing.Domain.Company;
using Costing.Infrastructure.Ai;
using Costing.Infrastructure.Reports;

namespace Costing.Infrastructure.Tests;

public sealed class AiAssistantTests
{
    [Fact]
    public async Task Unconfigured_api_key_returns_friendly_setup_message_without_calling_gemini()
    {
        var handler = new StubGeminiHandler(_ => throw new InvalidOperationException("Should not call Gemini when unconfigured"));
        var service = CreateService(new GeminiOptions { Enabled = true, ApiKey = "", Model = "gemini-3.5-flash-lite" }, handler);

        var response = await service.ChatAsync(new AiChatRequest("ملخص المبيعات"), CostingTabs.All, CancellationToken.None);

        Assert.False(response.Configured);
        Assert.Equal("NOT_CONFIGURED", response.ErrorCode);
        Assert.Contains("Gemini__ApiKey", response.Reply);
        Assert.Empty(response.ToolsUsed);
    }

    [Fact]
    public void Tool_permissions_strictly_gate_financials_and_tabs()
    {
        var storekeeperTabs = CostingTabSet.DefaultFor(UserRole.Storekeeper);
        var costControllerTabs = CostingTabSet.DefaultFor(UserRole.CostController);
        var managerTabs = CostingTabSet.DefaultFor(UserRole.Manager);

        var financialTool = AiToolExecutor.AllTools.Single(t => t.Name == "get_financial_summary");
        var salesTool = AiToolExecutor.AllTools.Single(t => t.Name == "get_sales_overview");
        var stockTool = AiToolExecutor.AllTools.Single(t => t.Name == "get_stock_and_low_inventory");
        var supplierPriceTool = AiToolExecutor.AllTools.Single(t => t.Name == "get_supplier_price_comparison");
        var livePosTool = AiToolExecutor.AllTools.Single(t => t.Name == "get_live_pos_sales");

        Assert.False(AiToolExecutor.HasAccess(financialTool, storekeeperTabs));
        Assert.False(AiToolExecutor.HasAccess(financialTool, costControllerTabs));
        Assert.True(AiToolExecutor.HasAccess(financialTool, managerTabs));

        Assert.False(AiToolExecutor.HasAccess(salesTool, storekeeperTabs));
        Assert.True(AiToolExecutor.HasAccess(stockTool, storekeeperTabs));
        Assert.True(AiToolExecutor.HasAccess(salesTool, costControllerTabs));

        // Supplier price comparison requires Purchases or Reports; Live POS strictly requires Reports (matching LiveSalesController).
        Assert.True(AiToolExecutor.HasAccess(supplierPriceTool, storekeeperTabs)); // Storekeeper has Purchases
        Assert.True(AiToolExecutor.HasAccess(supplierPriceTool, costControllerTabs)); // CostController has Reports
        Assert.False(AiToolExecutor.HasAccess(supplierPriceTool, CostingTabs.Sales));

        Assert.False(AiToolExecutor.HasAccess(livePosTool, storekeeperTabs));
        Assert.False(AiToolExecutor.HasAccess(livePosTool, CostingTabs.Sales));
        Assert.True(AiToolExecutor.HasAccess(livePosTool, costControllerTabs)); // CostController has Reports
        Assert.True(AiToolExecutor.HasAccess(livePosTool, managerTabs));
    }

    [Fact]
    public void Supplier_price_comparison_normalizes_base_units_computes_spread_savings_and_detects_spikes()
    {
        var cheeseId = Guid.NewGuid();
        var flourId = Guid.NewGuid();
        var supA = Guid.NewGuid();
        var supB = Guid.NewGuid();

        // Cheese purchased in grams (PurchaseUnit = kg, size = 1000 g):
        // - Supplier A: 10 kg at 200/kg on Sep 1 (2000 L.E), then 5 kg at 210/kg on Sep 20 (1050 L.E) -> latest = 210
        // - Supplier B: 10 kg at 260/kg on Oct 5 (2600 L.E) -> latest = 260, spike vs prior weighted avg (3050 / 15 = 203.33) -> +27.9%
        // Flour purchased only from Supplier A at stable price (40/kg -> 40/kg)
        var lines = new List<AiToolExecutor.SupplierPurchaseLine>
        {
            new(cheeseId, "ING-01", "Mozzarella", "kg", 1000m, "Gram", supA, "Delta Dairy", new DateOnly(2026, 9, 1), new DateTime(2026, 9, 1, 10, 0, 0, DateTimeKind.Utc), 10_000m, 2_000m),
            new(cheeseId, "ING-01", "Mozzarella", "kg", 1000m, "Gram", supA, "Delta Dairy", new DateOnly(2026, 9, 20), new DateTime(2026, 9, 20, 10, 0, 0, DateTimeKind.Utc), 5_000m, 1_050m),
            new(cheeseId, "ING-01", "Mozzarella", "kg", 1000m, "Gram", supB, "Nile Foods", new DateOnly(2026, 10, 5), new DateTime(2026, 10, 5, 10, 0, 0, DateTimeKind.Utc), 10_000m, 2_600m),
            new(flourId, "ING-02", "Flour", "kg", 1000m, "Gram", supA, "Delta Dairy", new DateOnly(2026, 9, 5), new DateTime(2026, 9, 5, 10, 0, 0, DateTimeKind.Utc), 20_000m, 800m),
            new(flourId, "ING-02", "Flour", "kg", 1000m, "Gram", supA, "Delta Dairy", new DateOnly(2026, 10, 1), new DateTime(2026, 10, 1, 10, 0, 0, DateTimeKind.Utc), 20_000m, 800m),
        };

        var result = AiToolExecutor.ComputeSupplierPriceComparison(
            lines,
            new DateOnly(2026, 8, 1),
            new DateOnly(2026, 10, 13),
            "Main Branch",
            branchNote: "Locked to Main Branch",
            multiSupplierOnly: true);

        Assert.Equal("Main Branch", result["branchScope"]!.GetValue<string>());
        Assert.Equal("Locked to Main Branch", result["branchNote"]!.GetValue<string>());
        Assert.Equal(5, result["totalPostedLinesAnalyzed"]!.GetValue<int>());

        // multiSupplierOnly filters out Flour (1 supplier), leaving Mozzarella only.
        var comparisons = result["comparisons"]!.AsArray();
        Assert.Single(comparisons);
        var mozz = comparisons[0]!.AsObject();
        Assert.Equal("Mozzarella", mozz["materialName"]!.GetValue<string>());
        Assert.Equal("Delta Dairy", mozz["cheapestSupplier"]!.GetValue<string>());
        Assert.Equal(210m, mozz["cheapestLatestPrice"]!.GetValue<decimal>());
        Assert.Equal(260m, mozz["highestLatestPrice"]!.GetValue<decimal>());
        Assert.Equal(23.8m, mozz["priceSpreadPct"]!.GetValue<decimal>());
        // Savings: 10 kg bought from Nile Foods at 260 instead of 210 = 500 L.E
        Assert.Equal(500m, mozz["estimatedSavingsIfCheapest"]!.GetValue<decimal>());

        // Price spike detected for Mozzarella (+27.9%), not Flour (0%).
        var spikes = result["priceSpikes"]!.AsArray();
        Assert.Single(spikes);
        Assert.Equal("Mozzarella", spikes[0]!["materialName"]!.GetValue<string>());
        Assert.Equal("Nile Foods", spikes[0]!["supplierName"]!.GetValue<string>());
        Assert.Equal(27.9m, spikes[0]!["changePct"]!.GetValue<decimal>());
    }

    [Fact]
    public void Live_pos_sales_payload_formats_freshness_payments_channels_discounts_peak_hour_and_top_items()
    {
        var day = new DateOnly(2026, 10, 13);
        var asOf = new DateTime(2026, 10, 13, 18, 30, 0, DateTimeKind.Utc);
        var pos = new PosLiveDay(
            day, asOf, true, 1, 3, 620m,
            new PosLiveSales(10_500m, 500m, 250m, 2, 10_000m, 0m, 1_400m, 11_400m, 45, 72, 253.33m, 0m, 14m),
            new PosLivePayments(6_400m, 4_200m, 800m, 0m, 0m, [], 0m, 0m),
            new PosLiveChannels(new(25, 7_000m, 61.4m), new(12, 2_600m, 22.8m), new(8, 1_800m, 15.8m), new(0, 0m, 0m)),
            [new PosLiveItem(Guid.NewGuid(), 101, "PZ-01", "Margherita", "مارجريتا", "Large", "Pizza", 18, 2_700m, 2_520m, 25.2m)],
            [new PosLiveCategory("Pizza", 18, 2_520m, 25.2m)],
            [new PosLiveHour(14, 10, 2_400m, 2_736m), new PosLiveHour(20, 18, 4_600m, 5_244m)],
            new PosLiveCash([], 0m, 0m, 300m, 1_000m, 6_400m, 7_100m),
            new PosLiveComparison(new(day.AddDays(-1), 10_000m, 8_800m, 40, 250m), new(day.AddDays(-7), 11_000m, 9_600m, 44, 250m), 14.0m, 3.6m, 13.6m, 12.5m),
            null,
            null,
            [new PosLiveDiscount(Guid.NewGuid(), "VIP 10%", "خصم VIP", "Rule", 5, 500m)]);

        var kpis = new LiveKpis(
            11_400m, 10_000m, 45, 253.33m, 3, 620m, 1_400m, 14m, 0m, 0m, 300m, 300m, 6_100m, 7_100m,
            2_800m, 7_200m, 28.0m, 30m, 100m, 14.0m, 3.6m, 13.6m);
        var items = new List<LiveItemCost>
        {
            new("PZ-01", "Margherita", "مارجريتا", "Large", "Pizza", 18, 2_520m, 25.2m, true, 680m, 1_840m, 27.0m),
        };
        var dashboard = new LiveSalesDashboard(
            LiveSalesStatus.Live, day, day, true, asOf, asOf, null, "Main Branch", kpis, null, pos, items, [], [], []);

        var scopeNode = new JsonObject { ["branchName"] = "Main Branch", ["isMultiBranch"] = false };
        var formatted = AiToolExecutor.FormatLivePosSalesPayload(dashboard, scopeNode, includeHourly: true, includeTopItems: true, new StubCalendar());

        Assert.Equal("Live", formatted["status"]!.GetValue<string>());
        Assert.Equal("2026-10-13 18:30:00", formatted["lastSyncedAt"]!.GetValue<string>());
        Assert.Equal(10_000m, formatted["summary"]!["netSales"]!.GetValue<decimal>());
        Assert.Equal(5, formatted["summary"]!["discountCount"]!.GetValue<int>());
        Assert.Equal(2, formatted["summary"]!["voidCount"]!.GetValue<int>());
        Assert.Equal("20:00", formatted["peakHour"]!["hour"]!.GetValue<string>());
        Assert.Equal(3, formatted["paymentBreakdown"]!.AsArray().Count);
        Assert.Equal(3, formatted["orderTypeBreakdown"]!.AsArray().Count);
        Assert.Single(formatted["discountBreakdown"]!.AsArray());
        Assert.Single(formatted["topItems"]!.AsArray());
        Assert.Equal(13.6m, formatted["comparison"]!["netSalesVsYesterdayPct"]!.GetValue<decimal>());
    }

    [Fact]
    public async Task Tool_calling_loop_sends_key_in_header_preserves_thought_signature_and_skips_thought_text()
    {
        var capturedRequests = new List<(HttpRequestMessage Request, JsonObject Body)>();
        var round = 0;

        var handler = new StubGeminiHandler(req =>
        {
            var raw = req.Content!.ReadAsStringAsync().GetAwaiter().GetResult();
            var body = JsonNode.Parse(raw)!.AsObject();
            capturedRequests.Add((req, body));
            round++;

            if (round == 1)
            {
                // Round 1: Gemini 2.5 returns a functionCall carrying a thoughtSignature.
                return JsonResponse(HttpStatusCode.OK, """
                {
                  "candidates": [{
                    "content": {
                      "role": "model",
                      "parts": [{
                        "thoughtSignature": "sig-xyz-25",
                        "functionCall": {
                          "name": "get_sales_overview",
                          "args": { "from": "2026-10-07", "to": "2026-10-13" }
                        }
                      }]
                    }
                  }]
                }
                """);
            }

            // Round 2: Gemini 2.5 returns an internal thought part + final visible Arabic reply.
            return JsonResponse(HttpStatusCode.OK, """
            {
              "candidates": [{
                "content": {
                  "role": "model",
                  "parts": [
                    { "thought": true, "text": "Internal reasoning that must not leak." },
                    { "text": "إجمالي مبيعات الفترة هو L.E 12,500.00 بنسبة تكلفة طعام 28.4%." }
                  ]
                }
              }]
            }
            """);
        });

        var runner = new StubToolRunner();
        var service = CreateService(new GeminiOptions { Enabled = true, ApiKey = "test-secret-key", Model = "gemini-3.5-flash-lite" }, handler, runner);

        var response = await service.ChatAsync(new AiChatRequest("ملخص مبيعات آخر ٧ أيام"), CostingTabs.All, CancellationToken.None);

        Assert.True(response.Configured);
        Assert.Null(response.ErrorCode);
        Assert.Equal("إجمالي مبيعات الفترة هو L.E 12,500.00 بنسبة تكلفة طعام 28.4%.", response.Reply);
        Assert.DoesNotContain("Internal reasoning", response.Reply);
        Assert.Single(response.ToolsUsed);
        Assert.Equal("get_sales_overview", response.ToolsUsed[0].ToolName);

        Assert.Equal(2, capturedRequests.Count);
        // Security: API key must travel in x-goog-api-key header, NEVER in URL query string.
        Assert.DoesNotContain("test-secret-key", capturedRequests[0].Request.RequestUri!.ToString());
        Assert.Equal("test-secret-key", capturedRequests[0].Request.Headers.GetValues("x-goog-api-key").Single());

        // Low temperature for reliable numerical reporting.
        Assert.Equal(0.2, capturedRequests[0].Body["generationConfig"]!["temperature"]!.GetValue<double>(), 3);

        // Refinement #1: Round 2 echoes model's parts VERBATIM including thoughtSignature before functionResponse.
        var round2Contents = capturedRequests[1].Body["contents"]!.AsArray();
        var echoedModelTurn = round2Contents[1]!.AsObject();
        Assert.Equal("model", echoedModelTurn["role"]!.GetValue<string>());
        Assert.Equal("sig-xyz-25", echoedModelTurn["parts"]![0]!["thoughtSignature"]!.GetValue<string>());

        var fnRespTurn = round2Contents[2]!.AsObject();
        Assert.Equal("user", fnRespTurn["role"]!.GetValue<string>());
        Assert.Equal("get_sales_overview", fnRespTurn["parts"]![0]!["functionResponse"]!["name"]!.GetValue<string>());
    }

    [Fact]
    public async Task Max_tool_rounds_stops_calling_tools_and_synthesizes_final_answer_with_mode_none()
    {
        var modes = new List<string>();
        var call = 0;

        var handler = new StubGeminiHandler(req =>
        {
            var raw = req.Content!.ReadAsStringAsync().GetAwaiter().GetResult();
            var body = JsonNode.Parse(raw)!.AsObject();
            modes.Add(body["toolConfig"]!["functionCallingConfig"]!["mode"]!.GetValue<string>());
            call++;

            if (call <= 2)
            {
                return JsonResponse(HttpStatusCode.OK, """
                {
                  "candidates": [{
                    "content": {
                      "role": "model",
                      "parts": [{ "functionCall": { "name": "get_sales_overview", "args": { "from": "2026-10-07", "to": "2026-10-13" } } }]
                    }
                  }]
                }
                """);
            }

            return JsonResponse(HttpStatusCode.OK, """
            {
              "candidates": [{
                "content": { "role": "model", "parts": [{ "text": "Final synthesized answer." }] }
              }]
            }
            """);
        });

        var service = CreateService(
            new GeminiOptions { Enabled = true, ApiKey = "k", Model = "gemini-3.5-flash-lite", MaxToolCallsPerTurn = 2 },
            handler,
            new StubToolRunner());

        var response = await service.ChatAsync(new AiChatRequest("Tell me everything"), CostingTabs.All, CancellationToken.None);

        Assert.Equal("Final synthesized answer.", response.Reply);
        Assert.Equal(["AUTO", "AUTO", "NONE"], modes);
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized, "INVALID_API_KEY")]
    [InlineData(HttpStatusCode.Forbidden, "INVALID_API_KEY")]
    [InlineData(HttpStatusCode.BadRequest, "MODEL_OR_REQUEST_ERROR")]
    [InlineData(HttpStatusCode.TooManyRequests, "QUOTA_EXCEEDED")]
    [InlineData(HttpStatusCode.ServiceUnavailable, "UPSTREAM_UNAVAILABLE")]
    public async Task Upstream_http_errors_map_to_friendly_bilingual_messages_without_leaking_raw_body(HttpStatusCode status, string expectedCode)
    {
        var handler = new StubGeminiHandler(_ => JsonResponse(status, """{ "error": { "message": "SENSITIVE_INTERNAL_TRACE_12345" } }"""));
        var service = CreateService(new GeminiOptions { Enabled = true, ApiKey = "k", Model = "gemini-3.5-flash-lite" }, handler, new StubToolRunner());

        var response = await service.ChatAsync(new AiChatRequest("How are sales?"), CostingTabs.All, CancellationToken.None);

        Assert.Equal(expectedCode, response.ErrorCode);
        Assert.DoesNotContain("SENSITIVE_INTERNAL_TRACE_12345", response.Reply);
        Assert.True(response.Reply.Length > 20);
    }

    [Fact]
    public async Task Http_400_with_api_key_invalid_reason_maps_to_invalid_api_key_without_leaking_raw_body()
    {
        var handler = new StubGeminiHandler(_ => JsonResponse(HttpStatusCode.BadRequest, """
        {
          "error": {
            "code": 400,
            "message": "API key not valid. Please pass a valid API key. SECRET_DETAIL",
            "status": "INVALID_ARGUMENT",
            "details": [{ "reason": "API_KEY_INVALID" }]
          }
        }
        """));
        var service = CreateService(new GeminiOptions { Enabled = true, ApiKey = "bad-key", Model = "gemini-3.5-flash-lite" }, handler, new StubToolRunner());

        var response = await service.ChatAsync(new AiChatRequest("How are sales?"), CostingTabs.All, CancellationToken.None);

        Assert.Equal("INVALID_API_KEY", response.ErrorCode);
        Assert.DoesNotContain("SECRET_DETAIL", response.Reply);
        Assert.Contains("Gemini__ApiKey", response.Reply);
    }

    private static GeminiAssistantService CreateService(GeminiOptions options, HttpMessageHandler handler, IGeminiToolRunner? runner = null)
    {
        var factory = new StubHttpClientFactory(new HttpClient(handler));
        return new GeminiAssistantService(
            factory,
            Options.Create(options),
            runner ?? new StubToolRunner(),
            new StubCalendar(),
            new StubProfile(),
            NullLogger<GeminiAssistantService>.Instance);
    }

    private static HttpResponseMessage JsonResponse(HttpStatusCode code, string json) =>
        new(code) { Content = new StringContent(json, Encoding.UTF8, "application/json") };

    private sealed class StubGeminiHandler(Func<HttpRequestMessage, HttpResponseMessage> respond) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(respond(request));
    }

    private sealed class StubHttpClientFactory(HttpClient client) : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => client;
    }

    private sealed class StubCalendar : IBusinessCalendar
    {
        public DateOnly BusinessDateOf(DateTime utc) => new(2026, 10, 13);
        public DateOnly LocalDateOf(DateTime utc) => new(2026, 10, 13);
        public DateTime ToLocal(DateTime utc) => utc;
        public DateTime ToUtc(DateTime local) => local;
        public (DateTime FromUtc, DateTime ToUtc) Bounds(DateOnly day) =>
            (day.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc), day.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc));
    }

    private sealed class StubProfile : ICompanyProfile
    {
        public CompanyProfile Current { get; private set; } = new(
            "Test Bistro", new MoneyFormat("L.E", CurrencyPosition.Before), Country.Egypt, "Africa/Cairo", 4, false, null, SystemOperatingMode.SingleBranch_OpenSpace);
        public void Set(CompanyProfile profile) => Current = profile;
    }

    private sealed class StubToolRunner : IGeminiToolRunner
    {
        public IReadOnlyList<AiToolSpec> GetAllowedSpecs(CostingTabs userTabs) =>
            AiToolExecutor.AllTools.Where(t => AiToolExecutor.HasAccess(t, userTabs)).ToList();

        public JsonArray BuildFunctionDeclarations(CostingTabs userTabs)
        {
            var arr = new JsonArray();
            foreach (var s in GetAllowedSpecs(userTabs))
                arr.Add(new JsonObject { ["name"] = s.Name, ["description"] = s.Description });
            return arr;
        }

        public IReadOnlyList<AiSuggestedPrompt> GetSuggestedPrompts(CostingTabs userTabs) => [];

        public Task<AiBranchScopeInfo> GetBranchScopeInfoAsync(CancellationToken cancellationToken) =>
            Task.FromResult(new AiBranchScopeInfo(false, false, null, "Main", null));

        public Task<AiToolExecutionResult> ExecuteAsync(string toolName, JsonObject args, CostingTabs userTabs, CancellationToken cancellationToken) =>
            Task.FromResult(new AiToolExecutionResult(
                new JsonObject { ["totalSales"] = 12500m, ["foodCostPercent"] = 28.4m },
                new AiToolBadge(toolName, "Sales", "المبيعات", "07 Oct – 13 Oct")));
    }
}
