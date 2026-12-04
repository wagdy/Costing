using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Costing.Application.Common;
using Costing.Application.Company;
using Costing.Domain.Access;
using Costing.Domain.Company;
using Costing.Domain.Purchases;
using Costing.Domain.RawMaterials;
using Costing.Infrastructure.Persistence;
using Costing.Infrastructure.Reports;

namespace Costing.Infrastructure.Ai;

public sealed record AiToolExecutionResult(
    JsonObject Payload,
    AiToolBadge Badge);

public interface IGeminiToolRunner
{
    IReadOnlyList<AiToolSpec> GetAllowedSpecs(CostingTabs userTabs);
    JsonArray BuildFunctionDeclarations(CostingTabs userTabs);
    IReadOnlyList<AiSuggestedPrompt> GetSuggestedPrompts(CostingTabs userTabs);
    Task<AiBranchScopeInfo> GetBranchScopeInfoAsync(CancellationToken cancellationToken);
    Task<AiToolExecutionResult> ExecuteAsync(string toolName, JsonObject args, CostingTabs userTabs, CancellationToken cancellationToken);
}

// Read-only tool registry & executor for the Gemini AI Assistant.
// Every tool re-verifies CostingTabs and AssignedBranchId (defense-in-depth), caps date windows
// (<= 366 days) and row counts, and delegates strictly to existing Costing services (zero raw SQL).
public sealed class AiToolExecutor(
    CostingDbContext db,
    IBusinessCalendar calendar,
    ICompanyProfile profile,
    IBranchRequest branchRequest,
    ICurrentBranch currentBranch,
    SalesAnalyticsService salesAnalytics,
    CostingService costingService,
    PurchaseSpendingService purchaseSpending,
    TreasuryService treasuryService,
    KpiService kpiService,
    LiveSalesService liveSales) : IGeminiToolRunner
{
    private const int MaxRangeDays = 366;
    private const int MaxToolJsonChars = 9_000;

    public static readonly IReadOnlyList<AiToolSpec> AllTools =
    [
        new(
            "get_sales_overview",
            "Sales",
            "المبيعات",
            CostingTabs.Sales | CostingTabs.Reports,
            "Get executive sales KPIs for a date range: total sales at menu prices, items sold, active days, daily average, theoretical recipe food cost and food cost %, contribution margin, voided sales count/value, uncosted items count, and % deltas vs. previous equal-length period."),
        new(
            "get_category_sales",
            "Categories",
            "الفئات",
            CostingTabs.Sales | CostingTabs.Reports,
            "Get sales breakdown by menu category for a date range: qty sold, revenue, sales mix %, recipe food cost, food cost %, contribution margin, and trend %."),
        new(
            "get_item_sales_analysis",
            "Menu Engineering",
            "هندسة المنيو",
            CostingTabs.Sales | CostingTabs.Reports,
            "Get menu item sales analysis, ABC class (A/B/C), and Menu Engineering quadrant (Star, Plowhorse, Puzzle, Dog, or Uncosted). Supports searching by EN/AR name or code, filtering by categoryId, quadrant, highFoodCostOnly, or missingRecipeOnly. Also returns top profit item, top volume item, and highest food cost alert."),
        new(
            "get_branch_sales",
            "Branches",
            "الفروع",
            CostingTabs.Sales | CostingTabs.Reports,
            "Get branch-by-branch sales comparison for a date range: revenue, branch share %, daily average, food cost %, contribution margin, top category, and top item per branch."),
        new(
            "get_recipe_and_menu_details",
            "Recipes & Menu",
            "الوصفات والمنيو",
            CostingTabs.Recipes | CostingTabs.Menu | CostingTabs.Reports,
            "Look up menu item selling prices, linked recipe cost per portion, food cost %, status (WithinTarget, AboveTarget, NoRecipe, MissingPrices), missing ingredient prices, and ingredient breakdown for matching dishes/recipes."),
        new(
            "get_stock_and_low_inventory",
            "Stock",
            "المخزون",
            CostingTabs.Materials | CostingTabs.Counts | CostingTabs.Intelligence | CostingTabs.Reports,
            "Inspect current raw material stock on hand, reorder levels, low-stock alerts (quantityOnHand <= reorderLevel), unit costs, and total stock value."),
        new(
            "get_waste_summary",
            "Waste",
            "الهالك",
            CostingTabs.Waste | CostingTabs.Reports,
            "Summarize recorded raw-material spoilage and consumable breakage over a date range: total waste cost, top wasted materials/items, quantities, and reasons."),
        new(
            "get_purchases_and_expenses",
            "Purchases",
            "المشتريات",
            CostingTabs.Purchases | CostingTabs.Reports | CostingTabs.Financials,
            "Summarize posted purchase invoices and expense vouchers over a date range: total spending, inventory vs. operating expenses split, top categories, top materials, and top suppliers."),
        new(
            "get_financial_summary",
            "Financials",
            "الماليات",
            CostingTabs.Financials,
            "Get treasury cash flow (opening balance, inflows, outflows, closing balance, tax owed) for a date range and the monthly Profit & Loss summary (revenue, COGS, gross profit, operating expenses, EBITDA, net profit)."),
        new(
            "get_supplier_price_comparison",
            "Supplier Prices",
            "أسعار الموردين",
            CostingTabs.Purchases | CostingTabs.Reports,
            "Benchmark raw material purchase prices across suppliers and detect recent purchase price increases/inflation spikes. Normalized to each material's consistent purchase unit; returns cheapest vs. highest supplier latest prices, price spread %, estimated savings if bought at cheapest, and top price spikes (> 2%)."),
        new(
            "get_live_pos_sales",
            "Live POS",
            "مبيعات الكاشير",
            CostingTabs.Reports,
            "Read real-time / intraday POS cashier sales for a business date (defaults to today): live gross/net/grand totals, order count, average ticket, Cash/Card/Wallet/Aggregator payment breakdown, Dine-in/Takeaway/Delivery channel mix, POS discounts, voids, open shifts/checks, hourly sales & peak hour, top sold items, live alerts, and comparison vs. yesterday."),
    ];

    public static bool HasAccess(AiToolSpec spec, CostingTabs userTabs) => spec.Name switch
    {
        "get_financial_summary" => userTabs.HasFlag(CostingTabs.Financials),
        "get_live_pos_sales" => userTabs.HasFlag(CostingTabs.Reports),
        _ => userTabs.HasAny(spec.RequiredTabs),
    };

    public IReadOnlyList<AiToolSpec> GetAllowedSpecs(CostingTabs userTabs) =>
        AllTools.Where(t => HasAccess(t, userTabs)).ToList();

    public IReadOnlyList<AiSuggestedPrompt> GetSuggestedPrompts(CostingTabs userTabs)
    {
        var prompts = new List<AiSuggestedPrompt>();
        if (userTabs.HasFlag(CostingTabs.Reports))
        {
            prompts.Add(new(
                "Today's live POS sales & cash vs. card",
                "مبيعات الكاشير اللحظية النهاردة وتفاصيل الكاش والفيزا",
                "مبيعات الكاشير اللحظية النهاردة وتفاصيل الكاش والفيزا",
                "Live POS",
                "مبيعات الكاشير"));
        }
        if (userTabs.HasAny(CostingTabs.Purchases | CostingTabs.Reports))
        {
            prompts.Add(new(
                "Supplier price comparison & recent hikes",
                "قارن أسعار الموردين وإيه الخامات اللي سعرها زاد مؤخراً",
                "قارن أسعار الموردين وإيه الخامات اللي سعرها زاد مؤخراً",
                "Supplier Prices",
                "أسعار الموردين"));
        }
        if (userTabs.HasAny(CostingTabs.Sales | CostingTabs.Reports))
        {
            prompts.Add(new(
                "Last 7 days sales & profit",
                "ملخص مبيعات وأرباح آخر ٧ أيام",
                "اعرض لي ملخص مبيعات وأرباح آخر 7 أيام ونسبة تكلفة الطعام ومقارنتها بالفترة السابقة",
                "Sales",
                "المبيعات"));
            prompts.Add(new(
                "High cost & missing recipes",
                "الأصناف الأعلى تكلفة أو بدون وصفة",
                "ما هي الأصناف الأعلى في نسبة التكلفة والأصناف المباعة بدون وصفة خلال آخر 30 يوم؟",
                "Menu Engineering",
                "هندسة المنيو"));
        }
        if (userTabs.HasAny(CostingTabs.Waste | CostingTabs.Reports))
        {
            prompts.Add(new(
                "Top wasted items this month",
                "أكثر خامات فيها هالك هذا الشهر",
                "ما هي أكثر الخامات اللي فيها هالك أو كسر هذا الشهر وتكلفتها كام؟",
                "Waste",
                "الهالك"));
        }
        if (userTabs.HasAny(CostingTabs.Materials | CostingTabs.Counts | CostingTabs.Intelligence))
        {
            prompts.Add(new(
                "Low-stock materials to reorder",
                "الخامات اللي قربت تخلص",
                "ما هي الخامات اللي قربت تخلص أو وصلت لحد إعادة الطلب حالياً؟",
                "Stock",
                "المخزون"));
        }
        if (userTabs.HasFlag(CostingTabs.Financials))
        {
            prompts.Add(new(
                "This month P&L & safe cash",
                "ملخص الماليات والخزنة هذا الشهر",
                "اعرض لي ملخص الخزنة والتدفقات النقدية وقائمة الدخل لهذا الشهر",
                "Financials",
                "الماليات"));
        }
        return prompts.Take(6).ToList();
    }

    public async Task<AiBranchScopeInfo> GetBranchScopeInfoAsync(CancellationToken cancellationToken)
    {
        var isMulti = profile.Current.OperatingMode.IsMultiBranch();
        var isLocked = branchRequest.AssignedBranchId is not null;
        var activeId = branchRequest.AssignedBranchId ?? branchRequest.ChosenBranchId ?? await currentBranch.ScopeAsync(cancellationToken);
        var branches = await db.Branches.AsNoTracking().ToListAsync(cancellationToken);
        Branch? activeBranch = activeId is { } id
            ? branches.FirstOrDefault(b => b.Id == id)
            : branches.OrderByDescending(b => b.IsDefault).FirstOrDefault();
        if (!isMulti && activeId is null && activeBranch is not null)
            activeId = activeBranch.Id;
        return new AiBranchScopeInfo(
            isMulti,
            isLocked,
            activeId,
            activeBranch?.Name,
            activeBranch?.NameAr);
    }

    public JsonArray BuildFunctionDeclarations(CostingTabs userTabs)
    {
        var declarations = new JsonArray();
        foreach (var spec in GetAllowedSpecs(userTabs))
        {
            declarations.Add(new JsonObject
            {
                ["name"] = spec.Name,
                ["description"] = spec.Description,
                ["parameters"] = BuildSchemaFor(spec.Name),
            });
        }
        return declarations;
    }

    public async Task<AiToolExecutionResult> ExecuteAsync(
        string toolName,
        JsonObject args,
        CostingTabs userTabs,
        CancellationToken cancellationToken)
    {
        var spec = AllTools.FirstOrDefault(t => t.Name.Equals(toolName, StringComparison.OrdinalIgnoreCase));
        if (spec is null)
        {
            return new AiToolExecutionResult(
                new JsonObject { ["error"] = $"Unknown tool '{toolName}'." },
                new AiToolBadge(toolName, "System", "النظام"));
        }

        if (!HasAccess(spec, userTabs))
        {
            return new AiToolExecutionResult(
                new JsonObject
                {
                    ["error"] = "Access denied: the signed-in user does not have permission for this section.",
                    ["requiredSection"] = spec.DomainEn,
                    ["requiredSectionAr"] = spec.DomainAr,
                },
                new AiToolBadge(spec.Name, spec.DomainEn, spec.DomainAr, "Access restricted"));
        }

        var today = calendar.BusinessDateOf(DateTime.UtcNow);
        JsonObject payload;
        string? scopeNote = null;

        switch (spec.Name)
        {
            case "get_sales_overview":
                (payload, scopeNote) = await RunSalesOverviewAsync(args, today, cancellationToken);
                break;
            case "get_category_sales":
                (payload, scopeNote) = await RunCategorySalesAsync(args, today, cancellationToken);
                break;
            case "get_item_sales_analysis":
                (payload, scopeNote) = await RunItemSalesAsync(args, today, cancellationToken);
                break;
            case "get_branch_sales":
                (payload, scopeNote) = await RunBranchSalesAsync(args, today, cancellationToken);
                break;
            case "get_recipe_and_menu_details":
                (payload, scopeNote) = await RunRecipeAndMenuDetailsAsync(args, cancellationToken);
                break;
            case "get_stock_and_low_inventory":
                (payload, scopeNote) = await RunStockAndLowInventoryAsync(args, cancellationToken);
                break;
            case "get_waste_summary":
                (payload, scopeNote) = await RunWasteSummaryAsync(args, today, cancellationToken);
                break;
            case "get_purchases_and_expenses":
                (payload, scopeNote) = await RunPurchasesAndExpensesAsync(args, today, cancellationToken);
                break;
            case "get_financial_summary":
                (payload, scopeNote) = await RunFinancialSummaryAsync(args, today, cancellationToken);
                break;
            case "get_supplier_price_comparison":
                (payload, scopeNote) = await RunSupplierPriceComparisonAsync(args, today, cancellationToken);
                break;
            case "get_live_pos_sales":
                (payload, scopeNote) = await RunLivePosSalesAsync(args, today, cancellationToken);
                break;
            default:
                payload = new JsonObject { ["error"] = $"Tool '{spec.Name}' is not implemented." };
                break;
        }

        // Guard against oversized payloads bloating Gemini token usage.
        var serialized = payload.ToJsonString();
        if (serialized.Length > MaxToolJsonChars)
        {
            payload["truncated"] = true;
        }

        return new AiToolExecutionResult(payload, new AiToolBadge(spec.Name, spec.DomainEn, spec.DomainAr, scopeNote));
    }

    // ---- Individual Tool Implementations ----

    private async Task<(JsonObject, string)> RunSalesOverviewAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 7);
        var branch = await ResolveRequestedBranchAsync(GetString(args, "branchId"), ct);
        var ov = await salesAnalytics.GetOverviewAsync(from, to, branch.EffectiveBranchId, null, null, ct);

        var payload = new JsonObject
        {
            ["from"] = ov.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["to"] = ov.To.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["previousFrom"] = ov.PreviousFrom.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["previousTo"] = ov.PreviousTo.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["branchScope"] = branch.Label,
            ["totalSales"] = ov.TotalSales,
            ["totalItemsSold"] = ov.TotalItemsSold,
            ["activeDays"] = ov.ActiveDays,
            ["dailyAverage"] = ov.DailyAverage,
            ["theoreticalFoodCost"] = ov.TheoreticalFoodCost,
            ["foodCostPercent"] = ov.FoodCostPercent,
            ["foodCostTargetPercent"] = ov.FoodCostTargetPercent,
            ["totalContributionMargin"] = ov.TotalContributionMargin,
            ["contributionMarginPercent"] = ov.ContributionMarginPercent,
            ["uncostedItemsCount"] = ov.UncostedItemsCount,
            ["uncostedRevenue"] = ov.UncostedRevenue,
            ["voidedCount"] = ov.Voided.Count,
            ["voidedValue"] = ov.Voided.Value,
            ["revenueDeltaPercent"] = ov.RevenueDeltaPercent,
            ["itemsDeltaPercent"] = ov.ItemsDeltaPercent,
            ["dailyAverageDeltaPercent"] = ov.DailyAverageDeltaPercent,
            ["foodCostPercentDeltaPts"] = ov.FoodCostPercentDelta,
            ["marginDeltaPercent"] = ov.MarginDeltaPercent,
        };
        if (branch.Note is not null) payload["branchNote"] = branch.Note;
        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }



    private async Task<(JsonObject, string)> RunCategorySalesAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 30);
        var branch = await ResolveRequestedBranchAsync(GetString(args, "branchId"), ct);
        var report = await salesAnalytics.GetCategoriesAsync(from, to, branch.EffectiveBranchId, GetString(args, "search"), ct);

        var rows = new JsonArray();
        foreach (var c in report.Categories.Take(25))
        {
            rows.Add(new JsonObject
            {
                ["categoryId"] = c.CategoryId,
                ["name"] = c.Name,
                ["nameAr"] = c.NameAr,
                ["activeItems"] = c.ActiveItemsCount,
                ["qtySold"] = c.QtySold,
                ["revenue"] = c.Revenue,
                ["salesMixPercent"] = c.SalesMixPercent,
                ["foodCost"] = c.FoodCost,
                ["foodCostPercent"] = c.FoodCostPercent,
                ["contributionMargin"] = c.ContributionMargin,
                ["trendPercent"] = c.TrendPercent,
                ["uncostedItems"] = c.UncostedItemsCount,
            });
        }

        var payload = new JsonObject
        {
            ["from"] = report.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["to"] = report.To.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["branchScope"] = branch.Label,
            ["foodCostTargetPercent"] = report.FoodCostTargetPercent,
            ["totalRevenue"] = report.TotalRevenue,
            ["totalFoodCost"] = report.TotalFoodCost,
            ["totalContributionMargin"] = report.TotalContributionMargin,
            ["totalCategories"] = report.Categories.Count,
            ["categories"] = rows,
        };
        if (branch.Note is not null) payload["branchNote"] = branch.Note;
        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }



    private async Task<(JsonObject, string)> RunItemSalesAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 30);
        var branch = await ResolveRequestedBranchAsync(GetString(args, "branchId"), ct);
        var filter = new SalesItemsFilter(
            BranchId: branch.EffectiveBranchId,
            CategoryId: GetInt(args, "categoryId"),
            Search: GetString(args, "search"),
            Quadrant: GetString(args, "quadrant"),
            AbcClass: GetString(args, "abcClass"),
            HighFoodCostOnly: GetBool(args, "highFoodCostOnly"),
            MissingRecipeOnly: GetBool(args, "missingRecipeOnly"),
            Sort: GetString(args, "sort") ?? "revenue",
            Descending: true);

        var report = await salesAnalytics.GetItemsAsync(from, to, filter, ct);

        var items = new JsonArray();
        foreach (var i in report.Items.Take(25))
        {
            items.Add(new JsonObject
            {
                ["code"] = i.ItemCode,
                ["name"] = i.Name,
                ["nameAr"] = i.NameAr,
                ["category"] = i.Category,
                ["qtySold"] = i.QtySold,
                ["salesMixPercent"] = i.SalesMixPercent,
                ["unitPrice"] = i.UnitMenuPrice,
                ["revenue"] = i.Revenue,
                ["unitCost"] = i.UnitRecipeCost,
                ["totalFoodCost"] = i.TotalFoodCost,
                ["foodCostPercent"] = i.FoodCostPercent,
                ["unitMargin"] = i.UnitMargin,
                ["totalMargin"] = i.TotalContributionMargin,
                ["trendPercent"] = i.TrendPercent,
                ["abcClass"] = i.AbcClass,
                ["quadrant"] = i.IsUncosted ? "Uncosted" : i.Quadrant,
                ["hasRecipe"] = i.HasRecipe,
                ["missingPrices"] = i.MissingPrices,
            });
        }

        var payload = new JsonObject
        {
            ["from"] = report.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["to"] = report.To.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["branchScope"] = branch.Label,
            ["thresholdScope"] = report.ThresholdScope,
            ["foodCostTargetPercent"] = report.FoodCostTargetPercent,
            ["popularityThresholdPercent"] = report.PopularityThresholdPercent,
            ["averageUnitMargin"] = report.AverageContributionMargin,
            ["totalItems"] = report.TotalItemsCount,
            ["matchingItems"] = report.FilteredItemsCount,
            ["costedItems"] = report.CostedItemsCount,
            ["uncostedItems"] = report.UncostedItemsCount,
            ["highFoodCostItems"] = report.HighFoodCostCount,
            ["topProfitItem"] = HighlightNode(report.TopProfitItem),
            ["topVolumeItem"] = HighlightNode(report.TopVolumeItem),
            ["highestCostAlert"] = HighlightNode(report.HighestCostAlert),
            ["items"] = items,
        };
        if (branch.Note is not null) payload["branchNote"] = branch.Note;
        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }



    private async Task<(JsonObject, string)> RunBranchSalesAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 30);
        var report = await salesAnalytics.GetBranchesAsync(from, to, branchRequest.AssignedBranchId, ct);

        var branches = new JsonArray();
        foreach (var b in report.Branches.Take(20))
        {
            branches.Add(new JsonObject
            {
                ["branchId"] = b.BranchId.ToString(),
                ["name"] = b.Name,
                ["nameAr"] = b.NameAr,
                ["daysEntered"] = b.DaysEntered,
                ["qtySold"] = b.QtySold,
                ["revenue"] = b.Revenue,
                ["sharePercent"] = b.SharePercent,
                ["dailyAverage"] = b.DailyAverage,
                ["foodCost"] = b.FoodCost,
                ["foodCostPercent"] = b.FoodCostPercent,
                ["contributionMargin"] = b.ContributionMargin,
                ["trendPercent"] = b.TrendPercent,
                ["topCategory"] = b.TopCategory,
                ["topItem"] = b.TopItem,
            });
        }

        var payload = new JsonObject
        {
            ["from"] = report.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["to"] = report.To.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["isMultiBranch"] = report.IsMultiBranch,
            ["foodCostTargetPercent"] = report.FoodCostTargetPercent,
            ["totalRevenue"] = report.TotalRevenue,
            ["totalFoodCost"] = report.TotalFoodCost,
            ["totalContributionMargin"] = report.TotalContributionMargin,
            ["branches"] = branches,
        };
        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }



    private async Task<(JsonObject, string)> RunRecipeAndMenuDetailsAsync(JsonObject args, CancellationToken ct)
    {
        var search = (GetString(args, "search") ?? string.Empty).Trim();
        var requestedBranchArg = GetString(args, "branchId");
        var activeBranchMeta = await ResolveCurrentBranchMetaAsync(requestedBranchArg, "recipe costs", ct);

        var menuCards = await costingService.GetMenuCostsAsync(ct);
        IEnumerable<RecipeCostCard> matched = menuCards.Where(c => !c.IsDeleted);
        if (!string.IsNullOrWhiteSpace(search))
        {
            var words = SplitWords(search);
            matched = matched.Where(c => MatchesAll(words, c.Recipe, c.RecipeAr, c.ItemCode, c.Category, c.RecipeName));
        }

        var top = matched
            .OrderByDescending(c => c.Status == CostStatus.AboveTarget)
            .ThenByDescending(c => c.FoodCostPercentActual ?? -1m)
            .Take(10)
            .ToList();

        // Include full ingredient lines only when narrowed down (<= 3 dishes) to stay lean on tokens.
        var includeLines = top.Count <= 3;
        var list = new JsonArray();
        foreach (var c in top)
        {
            var node = new JsonObject
            {
                ["code"] = c.ItemCode,
                ["name"] = c.Recipe,
                ["nameAr"] = c.RecipeAr,
                ["category"] = c.Category,
                ["hasRecipe"] = c.HasRecipe,
                ["menuPrice"] = c.MenuPrice,
                ["costPerPortion"] = c.CostPerPortion,
                ["marginPerPortion"] = c.MarginPerPortion,
                ["foodCostPercent"] = c.FoodCostPercentActual,
                ["foodCostTargetPercent"] = c.FoodCostTargetPercent,
                ["idealSellingPrice"] = c.IdealSellingPrice,
                ["status"] = c.Status.ToString(),
                ["missingPrices"] = new JsonArray(c.MissingPrices.Select(m => JsonValue.Create(m)).ToArray()),
            };
            if (includeLines && c.Lines.Count > 0)
            {
                var lines = new JsonArray();
                foreach (var l in c.Lines.Take(15))
                {
                    lines.Add(new JsonObject
                    {
                        ["ingredient"] = l.Ingredient,
                        ["quantity"] = l.Quantity,
                        ["unit"] = l.Unit.ToString(),
                        ["yieldPercent"] = l.YieldPercent,
                        ["cost"] = l.RecipeCost,
                    });
                }
                node["ingredients"] = lines;
            }
            list.Add(node);
        }

        var payload = new JsonObject
        {
            ["query"] = search,
            ["branchScope"] = activeBranchMeta.Node,
            ["totalMenuItems"] = menuCards.Count(c => !c.IsDeleted),
            ["aboveTargetCount"] = menuCards.Count(c => !c.IsDeleted && c.Status == CostStatus.AboveTarget),
            ["noRecipeCount"] = menuCards.Count(c => !c.IsDeleted && c.Status == CostStatus.NoRecipe),
            ["missingPricesCount"] = menuCards.Count(c => !c.IsDeleted && c.Status == CostStatus.MissingPrices),
            ["matches"] = list,
        };
        return (payload, activeBranchMeta.ShortLabel);
    }

    private async Task<(JsonObject, string)> RunStockAndLowInventoryAsync(JsonObject args, CancellationToken ct)
    {
        var search = (GetString(args, "search") ?? string.Empty).Trim();
        var lowStockOnly = GetBool(args, "lowStockOnly");
        var requestedBranchArg = GetString(args, "branchId");
        var activeBranchMeta = await ResolveCurrentBranchMetaAsync(requestedBranchArg, "stock balances", ct);

        var materials = await costingService.GetMaterialsAsync(ct);
        var lowItems = materials.Where(m => m.ReorderLevel > 0 && m.QuantityOnHand <= m.ReorderLevel).ToList();
        var outOfStockCount = materials.Count(m => m.QuantityOnHand <= 0);
        var totalStockValue = Math.Round(materials.Sum(m => m.StockValue ?? 0m), 2, MidpointRounding.AwayFromZero);

        IEnumerable<MaterialCostDto> filtered = lowStockOnly ? lowItems : materials;
        if (!string.IsNullOrWhiteSpace(search))
        {
            var words = SplitWords(search);
            filtered = filtered.Where(m => MatchesAll(words, m.Name, m.Code, m.Category));
        }

        var selected = (lowStockOnly
                ? filtered.OrderBy(m => m.ReorderLevel > 0 ? m.QuantityOnHand / m.ReorderLevel : 1m).ThenBy(m => m.Name)
                : filtered.OrderByDescending(m => m.StockValue ?? 0m).ThenBy(m => m.Name))
            .Take(30)
            .ToList();

        var items = new JsonArray();
        foreach (var m in selected)
        {
            items.Add(new JsonObject
            {
                ["code"] = m.Code,
                ["name"] = m.Name,
                ["category"] = m.Category,
                ["unit"] = m.Unit.ToString(),
                ["purchaseUnit"] = m.PurchaseUnit,
                ["purchaseUnitSize"] = m.PurchaseUnitSize,
                ["quantityOnHand"] = Math.Round(m.QuantityOnHand, 3),
                ["reorderLevel"] = Math.Round(m.ReorderLevel, 3),
                ["isLowStock"] = m.ReorderLevel > 0 && m.QuantityOnHand <= m.ReorderLevel,
                ["costPerPurchaseUnit"] = m.CostPerPurchaseUnit,
                ["stockValue"] = m.StockValue,
            });
        }

        var payload = new JsonObject
        {
            ["branchScope"] = activeBranchMeta.Node,
            ["totalMaterials"] = materials.Count,
            ["totalStockValue"] = totalStockValue,
            ["lowStockCount"] = lowItems.Count,
            ["outOfStockCount"] = outOfStockCount,
            ["lowStockOnly"] = lowStockOnly,
            ["items"] = items,
        };
        return (payload, activeBranchMeta.ShortLabel);
    }

    private async Task<(JsonObject, string)> RunWasteSummaryAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 30);
        var branch = await ResolveRequestedBranchAsync(GetString(args, "branchId"), ct);
        var (fromUtc, _) = calendar.Bounds(from);
        var (_, toUtc) = calendar.Bounds(to);

        // Read spoilage movements directly with explicit branch scoping (respecting AssignedBranchId or requested branch).
        var spoilageMovements = await db.StockMovements.AsNoTracking()
            .Where(m => m.Reason == Domain.StockMovements.StockMovementReason.Spoilage
                && m.ReversalOf == null
                && m.OccurredAtUtc >= fromUtc
                && m.OccurredAtUtc < toUtc)
            .Where(m => branch.EffectiveBranchId == null || m.BranchId == branch.EffectiveBranchId)
            .Select(m => new { m.SourceId, m.RawMaterialId, m.Quantity, m.UnitCost, m.Note })
            .ToListAsync(ct);

        var sourceIds = spoilageMovements.Select(m => m.SourceId).Distinct().ToList();
        var voidedSpoilage = sourceIds.Count == 0
            ? new HashSet<Guid>()
            : (await db.StockMovements.AsNoTracking()
                .Where(m => m.Reason == Domain.StockMovements.StockMovementReason.Spoilage
                    && m.ReversalOf != null
                    && sourceIds.Contains(m.SourceId))
                .Select(m => m.SourceId)
                .Distinct()
                .ToListAsync(ct)).ToHashSet();

        var activeSpoilage = spoilageMovements.Where(m => !voidedSpoilage.Contains(m.SourceId)).ToList();
        var matIds = activeSpoilage.Select(m => m.RawMaterialId).Distinct().ToList();
        var materials = matIds.Count == 0
            ? new Dictionary<Guid, (string Name, string Unit)>()
            : (await db.RawMaterials.AsNoTracking()
                .Where(m => matIds.Contains(m.Id))
                .Select(m => new { m.Id, m.Name, m.Unit })
                .ToListAsync(ct))
                .ToDictionary(m => m.Id, m => (Name: m.Name, Unit: m.Unit.ToString()));

        var topSpoiled = activeSpoilage
            .GroupBy(m => m.RawMaterialId)
            .Select(g =>
            {
                var info = materials.TryGetValue(g.Key, out var found) ? found : (Name: "Material", Unit: "");
                var qty = Math.Round(g.Sum(x => -x.Quantity), 3);
                var cost = Math.Round(g.Sum(x => -x.Quantity * (x.UnitCost ?? 0m)), 2, MidpointRounding.AwayFromZero);
                var topReason = g.Select(x => x.Note).Where(n => !string.IsNullOrWhiteSpace(n))
                    .GroupBy(n => n!.Trim(), StringComparer.OrdinalIgnoreCase)
                    .OrderByDescending(r => r.Count())
                    .Select(r => r.Key)
                    .FirstOrDefault();
                return new { info.Name, info.Unit, Qty = qty, Cost = cost, Entries = g.Count(), Reason = topReason };
            })
            .OrderByDescending(x => x.Cost)
            .ThenByDescending(x => x.Qty)
            .ToList();

        var spoilageTotal = Math.Round(topSpoiled.Sum(x => x.Cost), 2, MidpointRounding.AwayFromZero);

        // Breakage (non-voided) in the same date range & branch.
        var breakages = await db.BreakageEntries.AsNoTracking()
            .Where(b => b.VoidedAtUtc == null && b.BusinessDate >= from && b.BusinessDate <= to)
            .Where(b => branch.EffectiveBranchId == null || b.BranchId == branch.EffectiveBranchId)
            .Select(b => new { b.Description, b.Quantity, b.Cost, b.Notes })
            .ToListAsync(ct);

        var topBreakage = breakages
            .GroupBy(b => b.Description, StringComparer.OrdinalIgnoreCase)
            .Select(g => new
            {
                Item = g.First().Description,
                Qty = g.Sum(x => x.Quantity),
                Cost = Math.Round(g.Sum(x => x.Cost), 2, MidpointRounding.AwayFromZero),
            })
            .OrderByDescending(x => x.Cost)
            .ThenByDescending(x => x.Qty)
            .Take(10)
            .ToList();

        var breakageTotal = Math.Round(breakages.Sum(b => b.Cost), 2, MidpointRounding.AwayFromZero);

        var spoiledJson = new JsonArray();
        foreach (var s in topSpoiled.Take(15))
        {
            spoiledJson.Add(new JsonObject
            {
                ["material"] = s.Name,
                ["quantity"] = s.Qty,
                ["unit"] = s.Unit,
                ["cost"] = s.Cost,
                ["entries"] = s.Entries,
                ["topReason"] = s.Reason,
            });
        }

        var breakageJson = new JsonArray();
        foreach (var b in topBreakage)
        {
            breakageJson.Add(new JsonObject
            {
                ["item"] = b.Item,
                ["quantity"] = b.Qty,
                ["cost"] = b.Cost,
            });
        }

        var payload = new JsonObject
        {
            ["from"] = from.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["to"] = to.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["branchScope"] = branch.Label,
            ["totalWasteCost"] = Math.Round(spoilageTotal + breakageTotal, 2, MidpointRounding.AwayFromZero),
            ["spoilageCost"] = spoilageTotal,
            ["spoilageEntries"] = activeSpoilage.Select(s => s.SourceId).Distinct().Count(),
            ["breakageCost"] = breakageTotal,
            ["breakageEntries"] = breakages.Count,
            ["topSpoiledMaterials"] = spoiledJson,
            ["topBreakageItems"] = breakageJson,
        };
        if (branch.Note is not null) payload["branchNote"] = branch.Note;
        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }



    private async Task<(JsonObject, string)> RunPurchasesAndExpensesAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 30);
        var branch = await ResolveRequestedBranchAsync(GetString(args, "branchId"), ct);
        var report = await purchaseSpending.GetAsync(from, to, ct, branch.EffectiveBranchId);

        // Top suppliers from posted invoices in the same period & branch.
        var (fromUtc, _) = calendar.Bounds(from);
        var (_, toUtc) = calendar.Bounds(to);
        var supplierTotals = await db.PurchaseInvoices.AsNoTracking()
            .Where(i => i.Status == PurchaseInvoiceStatus.Posted
                && ((i.InvoiceDate != null && i.InvoiceDate >= from && i.InvoiceDate <= to)
                    || (i.InvoiceDate == null && i.PostedAtUtc >= fromUtc && i.PostedAtUtc < toUtc)))
            .Where(i => branch.EffectiveBranchId == null || i.BranchId == branch.EffectiveBranchId)
            .Select(i => new { i.SupplierId, Total = i.Lines.Sum(l => l.Cost ?? 0m) })
            .ToListAsync(ct);

        var supIds = supplierTotals.Where(s => s.SupplierId != null).Select(s => s.SupplierId!.Value).Distinct().ToList();
        var supNames = supIds.Count == 0
            ? new Dictionary<Guid, string>()
            : await db.Suppliers.AsNoTracking().Where(s => supIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Name, ct);

        var topSuppliers = supplierTotals
            .Where(s => s.SupplierId != null)
            .GroupBy(s => s.SupplierId!.Value)
            .Select(g => new
            {
                Supplier = supNames.GetValueOrDefault(g.Key, "Supplier"),
                Invoices = g.Count(),
                Total = Math.Round(g.Sum(x => x.Total), 2, MidpointRounding.AwayFromZero),
            })
            .OrderByDescending(x => x.Total)
            .Take(10)
            .ToList();

        var categoriesJson = new JsonArray();
        foreach (var c in report.Categories.Take(15))
        {
            categoriesJson.Add(new JsonObject
            {
                ["category"] = c.Category,
                ["categoryAr"] = c.CategoryAr,
                ["inventory"] = c.Inventory,
                ["expenses"] = c.Expenses,
                ["total"] = c.Total,
                ["sharePercent"] = c.SharePercent,
            });
        }

        var topItemsJson = new JsonArray();
        foreach (var item in report.Categories.SelectMany(c => c.Items).OrderByDescending(i => i.Total).Take(12))
        {
            topItemsJson.Add(new JsonObject
            {
                ["name"] = item.Name,
                ["type"] = item.ItemType.ToString(),
                ["quantity"] = item.Quantity,
                ["unit"] = item.Unit,
                ["total"] = item.Total,
            });
        }

        var suppliersJson = new JsonArray();
        foreach (var s in topSuppliers)
        {
            suppliersJson.Add(new JsonObject
            {
                ["supplier"] = s.Supplier,
                ["invoices"] = s.Invoices,
                ["total"] = s.Total,
            });
        }

        var payload = new JsonObject
        {
            ["from"] = report.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["to"] = report.To.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["branchScope"] = branch.Label,
            ["totalSpending"] = report.Total,
            ["inventoryPurchases"] = report.Inventory,
            ["operatingExpenses"] = report.Expenses,
            ["invoicesCount"] = report.Invoices,
            ["vouchersCount"] = report.Vouchers,
            ["unpricedLines"] = report.UnpricedLines,
            ["topCategories"] = categoriesJson,
            ["topItems"] = topItemsJson,
            ["topSuppliers"] = suppliersJson,
        };
        if (branch.Note is not null) payload["branchNote"] = branch.Note;
        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }



    private async Task<(JsonObject, string)> RunFinancialSummaryAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 30);
        var branch = await ResolveRequestedBranchAsync(GetString(args, "branchId"), ct);
        var activeBranchMeta = await ResolveCurrentBranchMetaAsync(GetString(args, "branchId"), "treasury cash flows", ct);

        var treasury = await treasuryService.GetAnalyticsAsync(from, to, ct);
        var pnlBranch = await kpiService.BranchToReadAsync(branch.EffectiveBranchId, ct);
        var kpi = await kpiService.GetAsync(to.Year, to.Month, ct, pnlBranch);
        var pnl = ProfitAndLoss.Of(kpi);

        var inflows = new JsonArray();
        foreach (var f in treasury.Inflows.Take(10))
            inflows.Add(new JsonObject { ["name"] = f.En, ["nameAr"] = f.Ar, ["amount"] = f.Amount, ["sharePercent"] = f.SharePercent });

        var outflows = new JsonArray();
        foreach (var f in treasury.Outflows.Take(10))
            outflows.Add(new JsonObject { ["name"] = f.En, ["nameAr"] = f.Ar, ["amount"] = f.Amount, ["sharePercent"] = f.SharePercent });

        var payload = new JsonObject
        {
            ["treasuryPeriod"] = new JsonObject
            {
                ["from"] = treasury.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                ["to"] = treasury.To.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                ["branchScope"] = activeBranchMeta.Node,
                ["openingBalance"] = treasury.OpeningBalance,
                ["totalIn"] = treasury.TotalIn,
                ["totalOut"] = treasury.TotalOut,
                ["netFlow"] = treasury.NetFlow,
                ["closingBalance"] = treasury.ClosingBalance,
                ["taxCollected"] = treasury.TaxCollected,
                ["taxOwed"] = treasury.TaxToDate.Owed,
                ["topInflows"] = inflows,
                ["topOutflows"] = outflows,
            },
            ["monthlyPnl"] = new JsonObject
            {
                ["month"] = $"{pnl.Year}-{pnl.Month:D2}",
                ["scope"] = pnl.Scope?.Branch ?? (pnl.Scope?.View.ToString() ?? branch.Label),
                ["revenue"] = pnl.Revenue,
                ["costOfSales"] = pnl.CostOfSales,
                ["grossProfit"] = pnl.GrossProfit,
                ["grossMarginPercent"] = pnl.GrossMarginPercent,
                ["operatingExpenses"] = pnl.OperatingExpenses,
                ["ebitda"] = pnl.Ebitda,
                ["ebitdaMarginPercent"] = pnl.EbitdaMarginPercent,
                ["netProfit"] = pnl.NetProfit,
                ["netMarginPercent"] = pnl.NetMarginPercent,
                ["missingNote"] = pnl.Missing,
            },
        };
        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }

    // ---- Tool 10: Supplier Price Comparison & Inflation Spikes ----

    public sealed record SupplierPurchaseLine(
        Guid MaterialId,
        string? MaterialCode,
        string MaterialName,
        string PurchaseUnit,
        decimal PurchaseUnitSize,
        string BaseUnit,
        Guid? SupplierId,
        string SupplierName,
        DateOnly InvoiceDate,
        DateTime PostedAtUtc,
        decimal BaseQuantity,
        decimal NetCost);

    private async Task<(JsonObject, string)> RunSupplierPriceComparisonAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var (from, to) = ParseDateRange(args, today, defaultDays: 90);
        var branch = await ResolveRequestedBranchAsync(GetString(args, "branchId"), ct);
        var materialSearch = GetString(args, "materialSearch");
        var supplierSearch = GetString(args, "supplierSearch");
        var multiSupplierOnly = GetBool(args, "multiSupplierOnly");
        var priceIncreasesOnly = GetBool(args, "priceIncreasesOnly");

        var (fromUtc, _) = calendar.Bounds(from);
        var (_, toUtc) = calendar.Bounds(to);

        // PostgreSQL-safe materialization: query only mapped columns before computing spreads/spikes in memory.
        var invoices = await db.PurchaseInvoices.AsNoTracking()
            .Include(i => i.Lines)
            .Where(i => i.Status == PurchaseInvoiceStatus.Posted
                && ((i.InvoiceDate != null && i.InvoiceDate >= from && i.InvoiceDate <= to)
                    || (i.InvoiceDate == null && i.PostedAtUtc >= fromUtc && i.PostedAtUtc < toUtc)))
            .Where(i => branch.EffectiveBranchId == null || i.BranchId == branch.EffectiveBranchId)
            .ToListAsync(ct);

        var rawMaterials = await db.RawMaterials.AsNoTracking()
            .Where(m => m.Kind == MaterialKind.Purchased)
            .Select(m => new { m.Id, m.Code, m.Name, m.Unit, m.PurchaseUnit, m.PurchaseUnitSize })
            .ToListAsync(ct);
        var matById = rawMaterials.ToDictionary(m => m.Id);

        var suppliers = await db.Suppliers.AsNoTracking()
            .Select(s => new { s.Id, s.Name })
            .ToListAsync(ct);
        var supById = suppliers.ToDictionary(s => s.Id, s => s.Name);

        var lines = new List<SupplierPurchaseLine>();
        foreach (var inv in invoices)
        {
            var postedAt = inv.PostedAtUtc ?? inv.CreatedAtUtc;
            var date = inv.InvoiceDate ?? calendar.BusinessDateOf(postedAt);
            var supName = inv.SupplierId is { } sid && supById.TryGetValue(sid, out var foundSup)
                ? foundSup
                : "No supplier";

            foreach (var line in inv.Lines)
            {
                if (line.ItemType != PurchaseItemType.Inventory
                    || line.RawMaterialId is not { } matId
                    || line.Quantity <= 0
                    || line.Cost is not { } cost
                    || cost < 0
                    || !matById.TryGetValue(matId, out var mat))
                    continue;

                var unitSize = mat.PurchaseUnitSize > 0 ? mat.PurchaseUnitSize : 1m;
                lines.Add(new SupplierPurchaseLine(
                    mat.Id,
                    mat.Code,
                    mat.Name,
                    mat.PurchaseUnit,
                    unitSize,
                    mat.Unit.ToString(),
                    inv.SupplierId,
                    supName,
                    date,
                    postedAt,
                    line.Quantity,
                    cost));
            }
        }

        var payload = ComputeSupplierPriceComparison(
            lines,
            from,
            to,
            branch.Label,
            branch.Note,
            materialSearch,
            supplierSearch,
            multiSupplierOnly,
            priceIncreasesOnly);

        return (payload, $"{from:dd MMM} – {to:dd MMM}");
    }

    public static JsonObject ComputeSupplierPriceComparison(
        IReadOnlyList<SupplierPurchaseLine> lines,
        DateOnly from,
        DateOnly to,
        string branchScopeLabel,
        string? branchNote = null,
        string? materialSearch = null,
        string? supplierSearch = null,
        bool multiSupplierOnly = false,
        bool priceIncreasesOnly = false)
    {
        IEnumerable<SupplierPurchaseLine> filtered = lines;
        if (!string.IsNullOrWhiteSpace(materialSearch))
        {
            var words = SplitWords(materialSearch);
            filtered = filtered.Where(l => MatchesAll(words, l.MaterialName, l.MaterialCode));
        }
        if (!string.IsNullOrWhiteSpace(supplierSearch))
        {
            var words = SplitWords(supplierSearch);
            filtered = filtered.Where(l => MatchesAll(words, l.SupplierName));
        }

        var analyzed = filtered.ToList();
        var spikes = new List<(string MaterialName, string? Code, string Unit, string SupplierName, decimal PreviousPrice, decimal LatestPrice, decimal ChangePct, DateOnly LatestDate, Guid MaterialId)>();
        var comparisons = new List<(JsonObject Node, decimal SpreadPct, decimal Spend, int SupplierCount, Guid MaterialId)>();

        foreach (var group in analyzed.GroupBy(l => l.MaterialId))
        {
            var sample = group.First();
            var orderedAll = group.OrderBy(l => l.InvoiceDate).ThenBy(l => l.PostedAtUtc).ToList();

            // Price spike detection: compare latest normalized price per purchase unit vs prior weighted average.
            if (orderedAll.Count >= 2)
            {
                var latestLine = orderedAll[^1];
                var priorLines = orderedAll.Take(orderedAll.Count - 1).ToList();
                var priorBaseQty = priorLines.Sum(l => l.BaseQuantity);
                if (priorBaseQty > 0 && latestLine.BaseQuantity > 0)
                {
                    var priorPrice = Math.Round((priorLines.Sum(l => l.NetCost) / priorBaseQty) * sample.PurchaseUnitSize, 2, MidpointRounding.AwayFromZero);
                    var latestPrice = Math.Round((latestLine.NetCost / latestLine.BaseQuantity) * sample.PurchaseUnitSize, 2, MidpointRounding.AwayFromZero);
                    if (priorPrice > 0)
                    {
                        var changePct = Math.Round(((latestPrice - priorPrice) / priorPrice) * 100m, 1, MidpointRounding.AwayFromZero);
                        if (changePct > 2.0m)
                        {
                            spikes.Add((sample.MaterialName, sample.MaterialCode, sample.PurchaseUnit, latestLine.SupplierName, priorPrice, latestPrice, changePct, latestLine.InvoiceDate, sample.MaterialId));
                        }
                    }
                }
            }

            // Per-supplier stats (normalized per PurchaseUnit).
            var bySupplier = orderedAll
                .GroupBy(l => l.SupplierName, StringComparer.OrdinalIgnoreCase)
                .Select(sg =>
                {
                    var sLines = sg.OrderBy(x => x.InvoiceDate).ThenBy(x => x.PostedAtUtc).ToList();
                    var unitPrices = sLines
                        .Where(x => x.BaseQuantity > 0)
                        .Select(x => Math.Round((x.NetCost / x.BaseQuantity) * sample.PurchaseUnitSize, 2, MidpointRounding.AwayFromZero))
                        .ToList();
                    var totalBase = sLines.Sum(x => x.BaseQuantity);
                    var totalCost = sLines.Sum(x => x.NetCost);
                    var avgPrice = totalBase > 0 ? Math.Round((totalCost / totalBase) * sample.PurchaseUnitSize, 2, MidpointRounding.AwayFromZero) : 0m;
                    var latestPrice = unitPrices.Count > 0 ? unitPrices[^1] : 0m;
                    var minPrice = unitPrices.Count > 0 ? unitPrices.Min() : 0m;
                    var maxPrice = unitPrices.Count > 0 ? unitPrices.Max() : 0m;
                    var totalQty = Math.Round(totalBase / sample.PurchaseUnitSize, 3, MidpointRounding.AwayFromZero);

                    return new
                    {
                        SupplierName = sLines[^1].SupplierName,
                        LatestPrice = latestPrice,
                        AvgPrice = avgPrice,
                        MinPrice = minPrice,
                        MaxPrice = maxPrice,
                        LastPurchaseDate = sLines[^1].InvoiceDate,
                        TotalQty = totalQty,
                        Spend = Math.Round(totalCost, 2, MidpointRounding.AwayFromZero),
                    };
                })
                .OrderBy(s => s.LatestPrice)
                .ThenBy(s => s.SupplierName, StringComparer.OrdinalIgnoreCase)
                .ToList();

            if (multiSupplierOnly && bySupplier.Count < 2)
                continue;

            var cheapest = bySupplier.FirstOrDefault(s => s.LatestPrice > 0) ?? bySupplier[0];
            var highest = bySupplier.MaxBy(s => s.LatestPrice) ?? cheapest;
            var spreadPct = cheapest.LatestPrice > 0 && bySupplier.Count > 1
                ? Math.Round(((highest.LatestPrice - cheapest.LatestPrice) / cheapest.LatestPrice) * 100m, 1, MidpointRounding.AwayFromZero)
                : 0m;

            // Realistic savings if every unit bought above the cheapest latest price had been bought at cheapestLatestPrice.
            var savings = 0m;
            if (cheapest.LatestPrice > 0 && bySupplier.Count > 1)
            {
                foreach (var l in orderedAll)
                {
                    if (l.BaseQuantity <= 0) continue;
                    var lineUnitPrice = (l.NetCost / l.BaseQuantity) * sample.PurchaseUnitSize;
                    if (lineUnitPrice > cheapest.LatestPrice)
                    {
                        savings += (lineUnitPrice - cheapest.LatestPrice) * (l.BaseQuantity / sample.PurchaseUnitSize);
                    }
                }
                savings = Math.Round(savings, 2, MidpointRounding.AwayFromZero);
            }

            var supArray = new JsonArray();
            foreach (var s in bySupplier.Take(6))
            {
                supArray.Add(new JsonObject
                {
                    ["supplierName"] = s.SupplierName,
                    ["latestPrice"] = s.LatestPrice,
                    ["avgPrice"] = s.AvgPrice,
                    ["minPrice"] = s.MinPrice,
                    ["maxPrice"] = s.MaxPrice,
                    ["lastPurchaseDate"] = s.LastPurchaseDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    ["totalQty"] = s.TotalQty,
                });
            }

            var totalSpend = Math.Round(orderedAll.Sum(x => x.NetCost), 2, MidpointRounding.AwayFromZero);
            var node = new JsonObject
            {
                ["code"] = sample.MaterialCode,
                ["materialName"] = sample.MaterialName,
                ["unit"] = sample.PurchaseUnit,
                ["cheapestSupplier"] = cheapest.SupplierName,
                ["cheapestLatestPrice"] = cheapest.LatestPrice,
                ["highestLatestPrice"] = highest.LatestPrice,
                ["priceSpreadPct"] = spreadPct,
                ["estimatedSavingsIfCheapest"] = savings,
                ["supplierCount"] = bySupplier.Count,
                ["suppliers"] = supArray,
            };
            comparisons.Add((node, spreadPct, totalSpend, bySupplier.Count, sample.MaterialId));
        }

        var spikedIds = spikes.Select(s => s.MaterialId).ToHashSet();
        if (priceIncreasesOnly)
        {
            comparisons = comparisons.Where(c => spikedIds.Contains(c.MaterialId)).ToList();
        }

        var topComparisons = new JsonArray();
        foreach (var c in comparisons
            .OrderByDescending(x => x.SupplierCount > 1)
            .ThenByDescending(x => x.SpreadPct)
            .ThenByDescending(x => x.Spend)
            .Take(20))
        {
            topComparisons.Add(c.Node);
        }

        var topSpikes = new JsonArray();
        foreach (var s in spikes.OrderByDescending(x => x.ChangePct).Take(10))
        {
            topSpikes.Add(new JsonObject
            {
                ["code"] = s.Code,
                ["materialName"] = s.MaterialName,
                ["unit"] = s.Unit,
                ["supplierName"] = s.SupplierName,
                ["previousPrice"] = s.PreviousPrice,
                ["latestPrice"] = s.LatestPrice,
                ["changePct"] = s.ChangePct,
                ["latestDate"] = s.LatestDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            });
        }

        var payload = new JsonObject
        {
            ["branchScope"] = branchScopeLabel,
            ["dateRange"] = new JsonObject
            {
                ["from"] = from.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                ["to"] = to.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            },
            ["totalPostedLinesAnalyzed"] = analyzed.Count,
            ["materialsAnalyzed"] = comparisons.Count,
            ["multiSupplierMaterialsCount"] = comparisons.Count(c => c.SupplierCount > 1),
            ["priceSpikesCount"] = spikes.Count,
            ["comparisons"] = topComparisons,
            ["priceSpikes"] = topSpikes,
        };
        if (branchNote is not null) payload["branchNote"] = branchNote;
        return payload;
    }

    // ---- Tool 11: Live / Intraday POS Sales ----

    private async Task<(JsonObject, string)> RunLivePosSalesAsync(JsonObject args, DateOnly today, CancellationToken ct)
    {
        var date = ParseDate(GetString(args, "date")) ?? today;
        var includeHourly = GetBool(args, "includeHourly", defaultValue: true);
        var includeTopItems = GetBool(args, "includeTopItems", defaultValue: true);
        var requestedBranchArg = GetString(args, "branchId");

        var branchMeta = await ResolveCurrentBranchMetaAsync(requestedBranchArg, "live POS sales", ct);
        var dashboard = await liveSales.GetAsync(date, date, compare: true, ct);
        var payload = FormatLivePosSalesPayload(dashboard, branchMeta.Node, includeHourly, includeTopItems, calendar);

        return (payload, $"{date:dd MMM} · {dashboard.Status}");
    }

    public static JsonObject FormatLivePosSalesPayload(
        LiveSalesDashboard dashboard,
        JsonObject branchScopeNode,
        bool includeHourly,
        bool includeTopItems,
        IBusinessCalendar calendar)
    {
        var syncedUtc = dashboard.SnapshotAtUtc ?? dashboard.AsOfUtc;
        var syncedLocal = calendar.ToLocal(syncedUtc);

        var payload = new JsonObject
        {
            ["status"] = dashboard.Status.ToString(),
            ["branchScope"] = branchScopeNode.DeepClone(),
            ["businessDate"] = dashboard.From.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ["isLive"] = dashboard.IsLive,
            ["lastSyncedAt"] = syncedLocal.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
            ["lastSyncedAtUtc"] = syncedUtc.ToString("O", CultureInfo.InvariantCulture),
        };
        if (!string.IsNullOrWhiteSpace(dashboard.Message))
            payload["statusMessage"] = dashboard.Message;

        if (dashboard.Pos is not { } pos || dashboard.Kpis is not { } kpis)
            return payload;

        var sales = pos.Sales;
        var discountCount = pos.Discounts?.Sum(d => d.Count) ?? 0;

        payload["summary"] = new JsonObject
        {
            ["grossSales"] = sales.GrossSales,
            ["netSales"] = sales.NetSales,
            ["grandTotal"] = sales.GrandTotal,
            ["orderCount"] = sales.OrdersCount,
            ["guestsCount"] = sales.GuestsCount,
            ["avgTicket"] = sales.AverageCheck,
            ["totalDiscounts"] = sales.DiscountsTotal,
            ["discountCount"] = discountCount,
            ["voidCount"] = sales.VoidsCount,
            ["voidAmount"] = sales.VoidsTotal,
            ["serviceCharge"] = sales.ServiceChargeTotal,
            ["vat"] = sales.VatTotal,
            ["openShiftsCount"] = pos.OpenShiftsCount,
            ["openChecksCount"] = pos.OpenChecksCount,
            ["openChecksTotal"] = pos.OpenChecksTotal,
            ["estimatedCogs"] = kpis.EstimatedCogs,
            ["estimatedFoodCostPercent"] = kpis.FoodCostPercent,
            ["foodCostTargetPercent"] = kpis.FoodCostTargetPercent,
            ["cashExpenses"] = kpis.CashExpenses,
            ["netCashRemaining"] = kpis.NetCashRemaining,
            ["expectedCashInDrawer"] = kpis.ExpectedCashInDrawer,
        };

        // Payment breakdown
        var payments = new JsonArray();
        void AddPay(string method, string methodAr, decimal amount)
        {
            if (amount != 0 || method is "Cash" or "Card")
            {
                var share = sales.GrandTotal > 0 ? Math.Round(amount / sales.GrandTotal * 100m, 1, MidpointRounding.AwayFromZero) : 0m;
                payments.Add(new JsonObject { ["method"] = method, ["methodAr"] = methodAr, ["amount"] = amount, ["sharePercent"] = share });
            }
        }
        AddPay("Cash", "كاش", pos.Payments.Cash);
        AddPay("Card", "فيزا / كارت", pos.Payments.Card);
        AddPay("Wallet", "محفظة إلكترونية", pos.Payments.Wallet);
        AddPay("Aggregators", "تطبيقات التوصيل", pos.Payments.AggregatorsTotal);
        AddPay("StaffMeals", "وجبات عاملين", pos.Payments.StaffMeals);
        AddPay("CreditInvoices", "فواتير آجل", pos.Payments.CreditInvoices);
        AddPay("Other", "أخرى", pos.Payments.Other);
        payload["paymentBreakdown"] = payments;

        if (pos.Payments.Aggregators.Count > 0)
        {
            var agg = new JsonArray();
            foreach (var a in pos.Payments.Aggregators.Take(8))
            {
                agg.Add(new JsonObject
                {
                    ["platform"] = a.Platform,
                    ["orders"] = a.Orders,
                    ["total"] = a.Total,
                    ["commission"] = a.Commission,
                    ["net"] = a.Net,
                });
            }
            payload["aggregatorPlatforms"] = agg;
        }

        // Order type / channel breakdown
        var channels = new JsonArray();
        void AddChan(string name, string nameAr, PosLiveChannel ch)
        {
            if (ch.Count > 0 || ch.Total > 0)
                channels.Add(new JsonObject { ["type"] = name, ["typeAr"] = nameAr, ["count"] = ch.Count, ["total"] = ch.Total, ["sharePercent"] = ch.SharePercent });
        }
        AddChan("DineIn", "صالة", pos.Channels.DineIn);
        AddChan("Takeaway", "تيك أواي", pos.Channels.Takeaway);
        AddChan("Delivery", "دليفري", pos.Channels.Delivery);
        AddChan("Aggregators", "تطبيقات التوصيل", pos.Channels.Aggregators);
        payload["orderTypeBreakdown"] = channels;

        // Discounts breakdown
        if (pos.Discounts is { Count: > 0 })
        {
            var discounts = new JsonArray();
            foreach (var d in pos.Discounts.OrderByDescending(x => x.Amount).Take(10))
            {
                discounts.Add(new JsonObject
                {
                    ["name"] = d.Name,
                    ["nameAr"] = d.NameAr,
                    ["kind"] = d.Kind,
                    ["count"] = d.Count,
                    ["amount"] = d.Amount,
                });
            }
            payload["discountBreakdown"] = discounts;
        }

        // Hourly sales + peak hour highlight
        if (includeHourly && pos.Hourly.Count > 0)
        {
            var activeHours = pos.Hourly.Where(h => h.OrdersCount > 0 || h.NetSales > 0 || h.GrandTotal > 0).OrderBy(h => h.Hour).ToList();
            var peak = activeHours.OrderByDescending(h => h.NetSales).ThenByDescending(h => h.OrdersCount).FirstOrDefault();
            var hourlyJson = new JsonArray();
            foreach (var h in activeHours)
            {
                hourlyJson.Add(new JsonObject
                {
                    ["hour"] = $"{h.Hour:D2}:00",
                    ["orders"] = h.OrdersCount,
                    ["netSales"] = h.NetSales,
                    ["grandTotal"] = h.GrandTotal,
                });
            }
            payload["hourlySales"] = hourlyJson;
            if (peak is not null)
            {
                payload["peakHour"] = new JsonObject
                {
                    ["hour"] = $"{peak.Hour:D2}:00",
                    ["orders"] = peak.OrdersCount,
                    ["netSales"] = peak.NetSales,
                };
            }
        }

        // Top 15 items sold today (enriched with recipe food cost % when available)
        if (includeTopItems && dashboard.Items.Count > 0)
        {
            var topItems = new JsonArray();
            foreach (var item in dashboard.Items.OrderByDescending(i => i.NetRevenue).ThenByDescending(i => i.QtySold).Take(15))
            {
                topItems.Add(new JsonObject
                {
                    ["code"] = item.ItemCode,
                    ["name"] = item.ItemName,
                    ["nameAr"] = item.ItemNameAr,
                    ["size"] = item.SizeName,
                    ["category"] = item.CategoryName,
                    ["qtySold"] = item.QtySold,
                    ["netRevenue"] = item.NetRevenue,
                    ["sharePercent"] = item.SharePercent,
                    ["foodCostPercent"] = item.FoodCostPercent,
                });
            }
            payload["topItems"] = topItems;
        }

        // Comparison vs yesterday & same day last week
        if (pos.Comparison is { } cmp)
        {
            payload["comparison"] = new JsonObject
            {
                ["yesterdayDate"] = cmp.Yesterday.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                ["yesterdayGrandTotal"] = cmp.Yesterday.GrandTotal,
                ["yesterdayNetSales"] = cmp.Yesterday.NetSales,
                ["yesterdayOrders"] = cmp.Yesterday.OrdersCount,
                ["grandTotalVsYesterdayPct"] = cmp.GrandTotalVsYesterday,
                ["netSalesVsYesterdayPct"] = cmp.NetSalesVsYesterday,
                ["ordersVsYesterdayPct"] = cmp.OrdersVsYesterday,
                ["grandTotalVsLastWeekPct"] = cmp.GrandTotalVsLastWeek,
            };
        }

        // Live operational alerts (voids, discounts, open checks, food cost, expenses)
        if (dashboard.Alerts.Count > 0)
        {
            var alerts = new JsonArray();
            foreach (var a in dashboard.Alerts)
            {
                alerts.Add(new JsonObject { ["kind"] = a.Kind, ["severity"] = a.Severity, ["en"] = a.En, ["ar"] = a.Ar });
            }
            payload["alerts"] = alerts;
        }

        return payload;
    }

    // ---- Branch Resolution & Helpers ----

    private sealed record ResolvedBranch(Guid? EffectiveBranchId, string Label, string? Note);
    private sealed record CurrentBranchMeta(JsonObject Node, string ShortLabel);

    private async Task<ResolvedBranch> ResolveRequestedBranchAsync(string? branchArg, CancellationToken ct)
    {
        var branches = await db.Branches.AsNoTracking().ToListAsync(ct);

        // Hard enforcement: branch-locked users can ONLY query their AssignedBranchId.
        if (branchRequest.AssignedBranchId is { } lockedId)
        {
            var locked = branches.FirstOrDefault(b => b.Id == lockedId);
            var note = !string.IsNullOrWhiteSpace(branchArg)
                ? $"User is restricted to branch '{locked?.Name ?? lockedId.ToString()}'; requested branch filter was overridden."
                : null;
            return new ResolvedBranch(lockedId, locked?.Name ?? lockedId.ToString(), note);
        }

        if (!profile.Current.OperatingMode.IsMultiBranch())
        {
            var single = branches.OrderByDescending(b => b.IsDefault).FirstOrDefault();
            return new ResolvedBranch(null, single?.Name ?? "Company", null);
        }

        if (!string.IsNullOrWhiteSpace(branchArg))
        {
            var trimmed = branchArg.Trim();
            Branch? match = Guid.TryParse(trimmed, out var parsed)
                ? branches.FirstOrDefault(b => b.Id == parsed)
                : branches.FirstOrDefault(b =>
                    b.Name.Contains(trimmed, StringComparison.OrdinalIgnoreCase)
                    || (b.NameAr is not null && b.NameAr.Contains(trimmed, StringComparison.OrdinalIgnoreCase)));

            if (match is not null)
                return new ResolvedBranch(match.Id, match.Name, null);

            return new ResolvedBranch(null, "All branches", $"No branch matched '{trimmed}'; showing All branches instead.");
        }

        return new ResolvedBranch(null, "All branches", null);
    }

    private async Task<CurrentBranchMeta> ResolveCurrentBranchMetaAsync(string? requestedBranchArg, string domainLabel, CancellationToken ct)
    {
        var isMulti = profile.Current.OperatingMode.IsMultiBranch();
        var branches = await db.Branches.AsNoTracking().ToListAsync(ct);
        var activeId = branchRequest.AssignedBranchId ?? await currentBranch.ScopeAsync(ct) ?? await currentBranch.BranchIdAsync(ct);
        var active = branches.FirstOrDefault(b => b.Id == activeId) ?? branches.OrderByDescending(b => b.IsDefault).FirstOrDefault();

        string? note = null;
        if (!string.IsNullOrWhiteSpace(requestedBranchArg) && isMulti)
        {
            var trimmed = requestedBranchArg.Trim();
            var matchesActive = active is not null && (
                active.Id.ToString().Equals(trimmed, StringComparison.OrdinalIgnoreCase)
                || active.Name.Contains(trimmed, StringComparison.OrdinalIgnoreCase)
                || (active.NameAr is not null && active.NameAr.Contains(trimmed, StringComparison.OrdinalIgnoreCase)));

            if (!matchesActive)
            {
                note = branchRequest.AssignedBranchId is not null
                    ? $"User is restricted to branch '{active?.Name}'; showing {domainLabel} for '{active?.Name}'."
                    : $"Current active branch in the top bar is '{active?.Name}'. {char.ToUpperInvariant(domainLabel[0])}{domainLabel[1..]} reflect '{active?.Name}'. Switch the active branch in the top bar to inspect another branch.";
            }
        }

        var node = new JsonObject
        {
            ["branchId"] = active?.Id.ToString(),
            ["branchName"] = active?.Name ?? "Main",
            ["branchNameAr"] = active?.NameAr,
            ["isMultiBranch"] = isMulti,
        };
        if (note is not null) node["note"] = note;
        return new CurrentBranchMeta(node, active?.Name ?? "Company");
    }

    private static (DateOnly From, DateOnly To) ParseDateRange(JsonObject args, DateOnly today, int defaultDays)
    {
        var to = ParseDate(GetString(args, "to")) ?? today;
        var from = ParseDate(GetString(args, "from")) ?? to.AddDays(-(defaultDays - 1));
        if (from > to) (from, to) = (to, from);
        if (to.DayNumber - from.DayNumber >= MaxRangeDays)
            from = to.AddDays(-(MaxRangeDays - 1));
        return (from, to);
    }

    private static DateOnly? ParseDate(string? value) =>
        !string.IsNullOrWhiteSpace(value) && DateOnly.TryParseExact(value.Trim(), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var d)
            ? d
            : null;

    private static string? GetString(JsonObject args, string key) =>
        args.TryGetPropertyValue(key, out var node) && node is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private static int? GetInt(JsonObject args, string key)
    {
        if (!args.TryGetPropertyValue(key, out var node) || node is not JsonValue v) return null;
        if (v.TryGetValue<int>(out var i)) return i;
        if (v.TryGetValue<double>(out var d)) return (int)d;
        if (v.TryGetValue<string>(out var s) && int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed)) return parsed;
        return null;
    }

    private static bool GetBool(JsonObject args, string key, bool defaultValue = false)
    {
        if (!args.TryGetPropertyValue(key, out var node) || node is not JsonValue v) return defaultValue;
        if (v.TryGetValue<bool>(out var b)) return b;
        if (v.TryGetValue<string>(out var s) && bool.TryParse(s, out var parsed)) return parsed;
        return defaultValue;
    }

    private static JsonObject? HighlightNode(SalesItemHighlight? h) => h is null
        ? null
        : new JsonObject
        {
            ["code"] = h.ItemCode,
            ["name"] = h.Name,
            ["nameAr"] = h.NameAr,
            ["category"] = h.Category,
            ["qtySold"] = h.QtySold,
            ["revenue"] = h.Revenue,
            ["contributionMargin"] = h.ContributionMargin,
            ["foodCostPercent"] = h.FoodCostPercent,
        };

    private static string[] SplitWords(string query) =>
        query.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

    private static bool MatchesAll(string[] words, params string?[] fields) =>
        words.All(w => fields.Any(f => !string.IsNullOrEmpty(f) && f.Contains(w, StringComparison.OrdinalIgnoreCase)));

    // ---- Gemini JSON Schemas for each Tool ----

    private static JsonObject BuildSchemaFor(string toolName) => toolName switch
    {
        "get_sales_overview" => Obj(new()
        {
            ["from"] = Str("Start business date in YYYY-MM-DD format (inclusive)."),
            ["to"] = Str("End business date in YYYY-MM-DD format (inclusive)."),
            ["branchId"] = Str("Optional branch GUID or branch name (omitted = all branches for cross-branch users)."),
        }, "from", "to"),

        "get_category_sales" => Obj(new()
        {
            ["from"] = Str("Start business date in YYYY-MM-DD format."),
            ["to"] = Str("End business date in YYYY-MM-DD format."),
            ["branchId"] = Str("Optional branch GUID or branch name."),
            ["search"] = Str("Optional category name filter (English or Arabic)."),
        }, "from", "to"),

        "get_item_sales_analysis" => Obj(new()
        {
            ["from"] = Str("Start business date in YYYY-MM-DD format."),
            ["to"] = Str("End business date in YYYY-MM-DD format."),
            ["branchId"] = Str("Optional branch GUID or branch name."),
            ["search"] = Str("Optional item EN/AR name or code filter."),
            ["categoryId"] = Int("Optional menu category numeric ID."),
            ["quadrant"] = Str("Optional Menu Engineering filter: Star, Plowhorse, Puzzle, Dog, or Uncosted."),
            ["abcClass"] = Str("Optional ABC filter: A, B, or C."),
            ["highFoodCostOnly"] = Bool("When true, returns only items above food cost target %."),
            ["missingRecipeOnly"] = Bool("When true, returns only uncosted items (missing recipe or missing ingredient prices)."),
            ["sort"] = Str("Optional sort key: revenue, qty, margin, unitMargin, foodCost, trend, name."),
        }, "from", "to"),

        "get_branch_sales" => Obj(new()
        {
            ["from"] = Str("Start business date in YYYY-MM-DD format."),
            ["to"] = Str("End business date in YYYY-MM-DD format."),
        }, "from", "to"),

        "get_recipe_and_menu_details" => Obj(new()
        {
            ["search"] = Str("Dish, recipe, category name (English or Arabic), or item code to look up. Empty returns top above-target/notable items."),
            ["branchId"] = Str("Optional branch name/ID mentioned by user (for scope transparency)."),
        }),

        "get_stock_and_low_inventory" => Obj(new()
        {
            ["search"] = Str("Optional raw material name, code, or category filter."),
            ["lowStockOnly"] = Bool("When true, returns only materials at or below reorder level."),
            ["branchId"] = Str("Optional branch name/ID mentioned by user (for scope transparency)."),
        }),

        "get_waste_summary" => Obj(new()
        {
            ["from"] = Str("Start business date in YYYY-MM-DD format."),
            ["to"] = Str("End business date in YYYY-MM-DD format."),
            ["branchId"] = Str("Optional branch GUID or branch name."),
        }, "from", "to"),

        "get_purchases_and_expenses" => Obj(new()
        {
            ["from"] = Str("Start business date in YYYY-MM-DD format."),
            ["to"] = Str("End business date in YYYY-MM-DD format."),
            ["branchId"] = Str("Optional branch GUID or branch name."),
        }, "from", "to"),

        "get_financial_summary" => Obj(new()
        {
            ["from"] = Str("Start business date in YYYY-MM-DD format for treasury cash flow."),
            ["to"] = Str("End business date in YYYY-MM-DD format (its month is also used for the P&L summary)."),
            ["branchId"] = Str("Optional branch GUID or branch name."),
        }, "from", "to"),

        "get_supplier_price_comparison" => Obj(new()
        {
            ["from"] = Str("Optional start business date in YYYY-MM-DD format (defaults to 90 days before today; max 366 days)."),
            ["to"] = Str("Optional end business date in YYYY-MM-DD format (defaults to today)."),
            ["materialSearch"] = Str("Optional raw material name or code filter (English or Arabic)."),
            ["supplierSearch"] = Str("Optional supplier name filter (English or Arabic)."),
            ["branchId"] = Str("Optional branch GUID or branch name."),
            ["multiSupplierOnly"] = Bool("When true, returns only materials bought from 2 or more suppliers."),
            ["priceIncreasesOnly"] = Bool("When true, focuses on materials whose latest unit price increased by > 2% vs prior average."),
        }),

        "get_live_pos_sales" => Obj(new()
        {
            ["date"] = Str("Optional business date in YYYY-MM-DD format (defaults to today)."),
            ["branchId"] = Str("Optional branch GUID or branch name (for scope transparency)."),
            ["includeHourly"] = Bool("Whether to include hourly sales breakdown and peak hour (default true)."),
            ["includeTopItems"] = Bool("Whether to include top 15 sold items today (default true)."),
        }),

        _ => Obj([]),
    };

    private static JsonObject Obj(Dictionary<string, JsonObject> props, params string[] required)
    {
        var p = new JsonObject();
        foreach (var (k, v) in props) p[k] = v;
        var obj = new JsonObject
        {
            ["type"] = "OBJECT",
            ["properties"] = p,
        };
        if (required.Length > 0)
            obj["required"] = new JsonArray(required.Select(r => JsonValue.Create(r)).ToArray());
        return obj;
    }

    private static JsonObject Str(string description) => new() { ["type"] = "STRING", ["description"] = description };
    private static JsonObject Int(string description) => new() { ["type"] = "INTEGER", ["description"] = description };
    private static JsonObject Bool(string description) => new() { ["type"] = "BOOLEAN", ["description"] = description };
}
