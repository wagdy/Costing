using Microsoft.EntityFrameworkCore;
using Costing.Application.Common;
using Costing.Application.Company;
using Costing.Domain.Common;
using Costing.Domain.Company;
using Costing.Domain.Production;
using Costing.Domain.Recipes;
using Costing.Domain.Sales;
using Costing.Domain.StockMovements;
using Costing.Infrastructure.Persistence;
using static Costing.Infrastructure.Reports.CostingService;

namespace Costing.Infrastructure.Reports;

// Sales Intelligence Hub (مركز ذكاء المبيعات): batched, read-only analytics over recorded sales
// receipts and their posted stock movements. Excludes voided receipts (VoidedAtUtc != null) and
// non-billed lines (LineVoid != None) from all sales, cost, category, item, and branch metrics,
// while surfacing a dedicated voided summary for transparency.

public sealed record SalesBranchChoice(Guid Id, string Name, string? NameAr, BranchType Type, bool IsDefault);

public sealed record SalesBranchScope(
    bool IsMultiBranch,
    bool CanChooseBranch,
    Guid? SelectedBranchId,
    IReadOnlyList<SalesBranchChoice> Branches);

public sealed record SalesVoidedSummary(int Count, decimal Value);

public sealed record SalesOverviewAnalytics(
    DateOnly From,
    DateOnly To,
    DateOnly PreviousFrom,
    DateOnly PreviousTo,
    int PeriodDays,
    decimal TotalSales,
    int TotalItemsSold,
    int ActiveDays,
    decimal DailyAverage,
    decimal TheoreticalFoodCost,
    decimal? FoodCostPercent,
    decimal FoodCostTargetPercent,
    decimal TotalContributionMargin,
    decimal? ContributionMarginPercent,
    int UncostedItemsCount,
    decimal UncostedRevenue,
    SalesVoidedSummary Voided,
    decimal? RevenueDeltaPercent,
    decimal? ItemsDeltaPercent,
    decimal? DailyAverageDeltaPercent,
    decimal? FoodCostPercentDelta,
    decimal? MarginDeltaPercent,
    SalesBranchScope BranchScope);

public sealed record CategorySalesRow(
    int CategoryId,
    string Name,
    string? NameAr,
    int DisplayOrder,
    int ActiveItemsCount,
    int QtySold,
    decimal Revenue,
    decimal SalesMixPercent,
    decimal FoodCost,
    decimal? FoodCostPercent,
    decimal ContributionMargin,
    decimal? MarginPercent,
    decimal? TrendPercent,
    int UncostedItemsCount);

public sealed record CategorySalesAnalytics(
    DateOnly From,
    DateOnly To,
    decimal FoodCostTargetPercent,
    decimal TotalRevenue,
    decimal TotalFoodCost,
    decimal TotalContributionMargin,
    int TotalQtySold,
    IReadOnlyList<CategorySalesRow> Categories);

public sealed record SalesItemHighlight(
    string ItemCode,
    string Name,
    string? NameAr,
    string Category,
    int QtySold,
    decimal Revenue,
    decimal? ContributionMargin,
    decimal? FoodCostPercent);

public sealed record ItemSalesRow(
    int MenuItemId,
    int? VariantId,
    string ItemCode,
    string Name,
    string? NameAr,
    int CategoryId,
    string Category,
    string? CategoryAr,
    int QtySold,
    decimal SalesMixPercent,
    decimal PopularityPercent,
    decimal UnitMenuPrice,
    decimal Revenue,
    decimal? UnitRecipeCost,
    decimal? TotalFoodCost,
    decimal? FoodCostPercent,
    decimal? UnitMargin,
    decimal? TotalContributionMargin,
    decimal? TrendPercent,
    bool HasRecipe,
    bool MissingPrices,
    bool IsUncosted,
    string AbcClass,
    string? Quadrant);

public sealed record ItemSalesAnalytics(
    DateOnly From,
    DateOnly To,
    int? CategoryId,
    string? CategoryName,
    string ThresholdScope,
    decimal FoodCostTargetPercent,
    decimal? PopularityThresholdPercent,
    decimal? AverageContributionMargin,
    int TotalItemsCount,
    int FilteredItemsCount,
    int CostedItemsCount,
    int UncostedItemsCount,
    int HighFoodCostCount,
    SalesItemHighlight? TopProfitItem,
    SalesItemHighlight? TopVolumeItem,
    SalesItemHighlight? HighestCostAlert,
    IReadOnlyList<ItemSalesRow> Items);

public sealed record BranchDailyPoint(
    DateOnly Date,
    int QtySold,
    decimal Revenue,
    decimal FoodCost,
    decimal ContributionMargin);

public sealed record BranchSalesRow(
    Guid BranchId,
    string Name,
    string? NameAr,
    BranchType Type,
    bool IsDefault,
    int DaysEntered,
    int QtySold,
    decimal Revenue,
    decimal SharePercent,
    decimal DailyAverage,
    decimal FoodCost,
    decimal? FoodCostPercent,
    decimal ContributionMargin,
    decimal? MarginPercent,
    decimal? TrendPercent,
    string? TopCategory,
    string? TopCategoryAr,
    string? TopItem,
    string? TopItemAr,
    IReadOnlyList<BranchDailyPoint> DailySeries);

public sealed record BranchSalesAnalytics(
    DateOnly From,
    DateOnly To,
    bool IsMultiBranch,
    decimal FoodCostTargetPercent,
    decimal TotalRevenue,
    int TotalQtySold,
    decimal TotalFoodCost,
    decimal TotalContributionMargin,
    IReadOnlyList<DateOnly> Dates,
    IReadOnlyList<BranchSalesRow> Branches);

public sealed record SalesItemsFilter(
    Guid? BranchId = null,
    int? CategoryId = null,
    string? Search = null,
    string? Quadrant = null,
    string? AbcClass = null,
    bool HighFoodCostOnly = false,
    bool MissingRecipeOnly = false,
    string? Sort = null,
    bool Descending = true);

public sealed record CostedSaleLine(
    Guid BranchId,
    DateOnly BusinessDate,
    int MenuItemId,
    int? VariantId,
    string Name,
    string? NameAr,
    int CategoryId,
    string Category,
    string? CategoryAr,
    int CategoryOrder,
    int Quantity,
    decimal Revenue,
    decimal Cost,
    bool HasRecipe,
    bool MissingPrices)
{
    public bool IsUncosted => !HasRecipe || MissingPrices;
}

public sealed class SalesAnalyticsService(
    CostingDbContext db,
    IBusinessCalendar clock,
    ICompanyProfile profile,
    IBranchRequest asking)
{
    public async Task<SalesOverviewAnalytics> GetOverviewAsync(
        DateOnly from,
        DateOnly to,
        Guid? branchId,
        int? categoryId,
        string? search,
        CancellationToken cancellationToken)
    {
        var data = await LoadAsync(from, to, branchId, cancellationToken);
        return ComputeOverview(from, to, data.PreviousFrom, data.PreviousTo, data.FoodCostTarget, data.Scope,
            data.CurrentLines, data.PreviousLines, data.VoidedCount, data.VoidedValue, categoryId, search);
    }

    public static SalesOverviewAnalytics ComputeOverview(
        DateOnly from,
        DateOnly to,
        DateOnly previousFrom,
        DateOnly previousTo,
        decimal foodCostTarget,
        SalesBranchScope scope,
        IReadOnlyList<CostedSaleLine> currentLines,
        IReadOnlyList<CostedSaleLine> previousLines,
        int voidedCount,
        decimal voidedValue,
        int? categoryId = null,
        string? search = null)
    {
        var current = FilterLines(currentLines, categoryId, search);
        var previous = FilterLines(previousLines, categoryId, search);

        var totalSales = Money(current.Sum(l => l.Revenue));
        var totalItems = current.Sum(l => l.Quantity);
        var activeDays = current.Select(l => l.BusinessDate).Distinct().Count();
        var dailyAvg = activeDays > 0 ? Money(totalSales / activeDays) : 0m;
        var foodCost = Money(current.Where(l => !l.IsUncosted).Sum(l => l.Cost));
        var costedRevenue = current.Where(l => !l.IsUncosted).Sum(l => l.Revenue);
        var foodCostPct = totalSales > 0 && costedRevenue > 0 ? Percent(foodCost / totalSales) : (decimal?)null;
        var margin = Money(totalSales - foodCost);
        var marginPct = totalSales > 0 ? Percent(margin / totalSales) : (decimal?)null;

        var uncostedDistinct = current.Where(l => l.IsUncosted).Select(l => (l.MenuItemId, l.VariantId)).Distinct().Count();
        var uncostedRevenue = Money(current.Where(l => l.IsUncosted).Sum(l => l.Revenue));

        var prevSales = Money(previous.Sum(l => l.Revenue));
        var prevItems = previous.Sum(l => l.Quantity);
        var prevDays = previous.Select(l => l.BusinessDate).Distinct().Count();
        var prevDailyAvg = prevDays > 0 ? Money(prevSales / prevDays) : 0m;
        var prevFoodCost = Money(previous.Where(l => !l.IsUncosted).Sum(l => l.Cost));
        var prevCostedRev = previous.Where(l => !l.IsUncosted).Sum(l => l.Revenue);
        var prevFoodCostPct = prevSales > 0 && prevCostedRev > 0 ? Percent(prevFoodCost / prevSales) : (decimal?)null;
        var prevMargin = Money(prevSales - prevFoodCost);

        var periodDays = to.DayNumber - from.DayNumber + 1;
        return new SalesOverviewAnalytics(
            from,
            to,
            previousFrom,
            previousTo,
            periodDays,
            totalSales,
            totalItems,
            activeDays,
            dailyAvg,
            foodCost,
            foodCostPct,
            foodCostTarget,
            margin,
            marginPct,
            uncostedDistinct,
            uncostedRevenue,
            new SalesVoidedSummary(voidedCount, Money(voidedValue)),
            DeltaPercent(totalSales, prevSales),
            DeltaPercent(totalItems, prevItems),
            DeltaPercent(dailyAvg, prevDailyAvg),
            foodCostPct is { } c && prevFoodCostPct is { } p ? Math.Round(c - p, 1, MidpointRounding.AwayFromZero) : null,
            DeltaPercent(margin, prevMargin),
            scope);
    }

    public async Task<CategorySalesAnalytics> GetCategoriesAsync(
        DateOnly from,
        DateOnly to,
        Guid? branchId,
        string? search,
        CancellationToken cancellationToken)
    {
        var data = await LoadAsync(from, to, branchId, cancellationToken);
        return ComputeCategories(from, to, data.FoodCostTarget, data.CurrentLines, data.PreviousLines, search);
    }

    public static CategorySalesAnalytics ComputeCategories(
        DateOnly from,
        DateOnly to,
        decimal foodCostTarget,
        IReadOnlyList<CostedSaleLine> currentLines,
        IReadOnlyList<CostedSaleLine> previousLines,
        string? search = null)
    {
        var totalRevenue = currentLines.Sum(l => l.Revenue);
        var totalCost = currentLines.Where(l => !l.IsUncosted).Sum(l => l.Cost);
        var totalQty = currentLines.Sum(l => l.Quantity);

        var prevByCategory = previousLines
            .GroupBy(l => l.Category, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.Sum(x => x.Revenue), StringComparer.OrdinalIgnoreCase);

        var rows = currentLines
            .GroupBy(l => l.Category, StringComparer.OrdinalIgnoreCase)
            .Select(g =>
            {
                var first = g.First();
                var revenue = Money(g.Sum(x => x.Revenue));
                var qty = g.Sum(x => x.Quantity);
                var cost = Money(g.Where(x => !x.IsUncosted).Sum(x => x.Cost));
                var costedRev = g.Where(x => !x.IsUncosted).Sum(x => x.Revenue);
                var margin = Money(revenue - cost);
                var mix = totalRevenue > 0 ? Percent(revenue / totalRevenue) : 0m;
                var prevRev = prevByCategory.GetValueOrDefault(first.Category);
                return new CategorySalesRow(
                    first.CategoryId,
                    first.Category,
                    first.CategoryAr,
                    first.CategoryOrder,
                    g.Select(x => (x.MenuItemId, x.VariantId)).Distinct().Count(),
                    qty,
                    revenue,
                    mix,
                    cost,
                    revenue > 0 && costedRev > 0 ? Percent(cost / revenue) : null,
                    margin,
                    revenue > 0 ? Percent(margin / revenue) : null,
                    DeltaPercent(revenue, prevRev),
                    g.Where(x => x.IsUncosted).Select(x => (x.MenuItemId, x.VariantId)).Distinct().Count());
            })
            .OrderByDescending(c => c.Revenue)
            .ThenBy(c => c.DisplayOrder)
            .ThenBy(c => c.Name, StringComparer.CurrentCultureIgnoreCase)
            .ToList();

        // Filter by search AFTER computing sales mix % so percentages reflect true menu share.
        if (!string.IsNullOrWhiteSpace(search))
        {
            var words = SearchWords(search);
            rows = rows.Where(c => MatchesAll(words, c.Name, c.NameAr)).ToList();
        }

        return new CategorySalesAnalytics(
            from,
            to,
            foodCostTarget,
            Money(totalRevenue),
            Money(totalCost),
            Money(totalRevenue - totalCost),
            totalQty,
            rows);
    }

    public async Task<ItemSalesAnalytics> GetItemsAsync(
        DateOnly from,
        DateOnly to,
        SalesItemsFilter filter,
        CancellationToken cancellationToken)
    {
        var data = await LoadAsync(from, to, filter.BranchId, cancellationToken);
        var categoryName = filter.CategoryId is { } chosenCat
            ? data.CategoryById.GetValueOrDefault(chosenCat)?.Name
            : null;
        return ComputeItems(from, to, data.FoodCostTarget, data.CurrentLines, data.PreviousLines, filter, categoryName);
    }

    public static ItemSalesAnalytics ComputeItems(
        DateOnly from,
        DateOnly to,
        decimal foodCostTarget,
        IReadOnlyList<CostedSaleLine> currentLines,
        IReadOnlyList<CostedSaleLine> previousLines,
        SalesItemsFilter filter,
        string? categoryNameHint = null)
    {
        // When categoryId is chosen, scope Menu Engineering thresholds and averages to that category.
        var scopedCurrent = filter.CategoryId is { } catId
            ? currentLines.Where(l => l.CategoryId == catId).ToList()
            : currentLines;
        var scopedPrevious = filter.CategoryId is { } prevCatId
            ? previousLines.Where(l => l.CategoryId == prevCatId).ToList()
            : previousLines;

        var categoryName = filter.CategoryId is not null
            ? categoryNameHint ?? scopedCurrent.FirstOrDefault()?.Category
            : null;
        var thresholdScope = filter.CategoryId is not null ? "Category" : "Menu";

        var prevByKey = scopedPrevious
            .GroupBy(l => (l.MenuItemId, l.VariantId))
            .ToDictionary(g => g.Key, g => g.Sum(x => x.Revenue));

        var aggregated = scopedCurrent
            .GroupBy(l => (l.MenuItemId, l.VariantId))
            .Select(g =>
            {
                var first = g.First();
                var qty = g.Sum(x => x.Quantity);
                var revenue = g.Sum(x => x.Revenue);
                var cost = g.Sum(x => x.Cost);
                var hasRecipe = g.Any(x => x.HasRecipe);
                var missingPrices = g.Any(x => x.MissingPrices);
                var isUncosted = !hasRecipe || missingPrices || revenue <= 0;
                return new
                {
                    Key = g.Key,
                    First = first,
                    Qty = qty,
                    Revenue = revenue,
                    Cost = cost,
                    HasRecipe = hasRecipe,
                    MissingPrices = missingPrices,
                    IsUncosted = isUncosted,
                };
            })
            .Where(x => x.Qty > 0)
            .OrderByDescending(x => x.Revenue)
            .ThenByDescending(x => x.Qty)
            .ThenBy(x => x.First.Name, StringComparer.CurrentCultureIgnoreCase)
            .ToList();

        // Step 1: Compute Sales Mix %, ABC Class, and Menu Engineering thresholds/quadrants BEFORE
        // applying search or badge filters so every item preserves its true rank and classification.
        var totalScopeRevenue = aggregated.Sum(x => x.Revenue);
        var totalScopeQty = aggregated.Sum(x => x.Qty);

        // ABC classification by cumulative revenue share (Pareto: A <= 80%, B <= 95%, C > 95%).
        var abcByKey = new Dictionary<(int, int?), string>(aggregated.Count);
        decimal cumulativeRevenue = 0m;
        foreach (var item in aggregated)
        {
            var priorShare = totalScopeRevenue > 0 ? cumulativeRevenue / totalScopeRevenue : 1m;
            var cls = totalScopeRevenue <= 0 ? "C"
                : priorShare < 0.80m ? "A"
                : priorShare < 0.95m ? "B"
                : "C";
            abcByKey[item.Key] = cls;
            cumulativeRevenue += item.Revenue;
        }

        // Menu Engineering: strictly exclude uncosted items (!HasRecipe || MissingPrices || Revenue <= 0)
        // from average margin, popularity threshold, and quadrant placement.
        var costed = aggregated.Where(x => !x.IsUncosted).ToList();
        var totalCostedQty = costed.Sum(x => x.Qty);
        var totalCostedContribution = costed.Sum(x => x.Revenue - x.Cost);
        decimal? avgMargin = totalCostedQty > 0 ? totalCostedContribution / totalCostedQty : null;
        decimal? popularityThreshold = costed.Count > 0 ? PopularityFactor * 100m / costed.Count : null;

        var allRows = aggregated.Select(x =>
        {
            var code = ItemCode(x.First.MenuItemId, x.First.VariantId);
            var unitPrice = x.Revenue / x.Qty;
            var salesMix = totalScopeRevenue > 0 ? Percent(x.Revenue / totalScopeRevenue) : 0m;
            var popularity = totalCostedQty > 0 && !x.IsUncosted
                ? Math.Round((decimal)x.Qty * 100m / totalCostedQty, 2, MidpointRounding.AwayFromZero)
                : totalScopeQty > 0
                    ? Math.Round((decimal)x.Qty * 100m / totalScopeQty, 2, MidpointRounding.AwayFromZero)
                    : 0m;
            var prevRev = prevByKey.GetValueOrDefault(x.Key);
            var trend = DeltaPercent(Money(x.Revenue), Money(prevRev));
            var abc = abcByKey[x.Key];

            if (x.IsUncosted)
            {
                return new ItemSalesRow(
                    x.First.MenuItemId,
                    x.First.VariantId,
                    code,
                    x.First.Name,
                    x.First.NameAr,
                    x.First.CategoryId,
                    x.First.Category,
                    x.First.CategoryAr,
                    x.Qty,
                    salesMix,
                    popularity,
                    Money(unitPrice),
                    Money(x.Revenue),
                    null,
                    null,
                    null,
                    null,
                    null,
                    trend,
                    x.HasRecipe,
                    x.MissingPrices,
                    true,
                    abc,
                    null);
            }

            var unitCost = x.Cost / x.Qty;
            var unitMargin = unitPrice - unitCost;
            var totalContribution = x.Revenue - x.Cost;
            var foodCostPct = Percent(unitCost / unitPrice);
            var popular = popularityThreshold is { } pt && ((decimal)x.Qty * 100m / totalCostedQty) >= pt;
            var profitable = avgMargin is { } am && unitMargin >= am;
            var quadrant = (popular, profitable) switch
            {
                (true, true) => "Star",
                (true, false) => "Plowhorse",
                (false, true) => "Puzzle",
                _ => "Dog",
            };

            return new ItemSalesRow(
                x.First.MenuItemId,
                x.First.VariantId,
                code,
                x.First.Name,
                x.First.NameAr,
                x.First.CategoryId,
                x.First.Category,
                x.First.CategoryAr,
                x.Qty,
                salesMix,
                popularity,
                Money(unitPrice),
                Money(x.Revenue),
                Money(unitCost),
                Money(x.Cost),
                foodCostPct,
                Money(unitMargin),
                Money(totalContribution),
                trend,
                x.HasRecipe,
                x.MissingPrices,
                false,
                abc,
                quadrant);
        }).ToList();

        // Smart Insights (computed before search/badge filters; uncosted items excluded from profit & cost alerts).
        var costedRows = allRows.Where(r => !r.IsUncosted).ToList();
        var topProfit = costedRows
            .OrderByDescending(r => r.TotalContributionMargin ?? decimal.MinValue)
            .ThenByDescending(r => r.Revenue)
            .FirstOrDefault();
        var topVolume = allRows
            .OrderByDescending(r => r.QtySold)
            .ThenByDescending(r => r.Revenue)
            .FirstOrDefault();
        var highestCost = costedRows
            .Where(r => r.FoodCostPercent > foodCostTarget)
            .OrderByDescending(r => r.FoodCostPercent ?? decimal.MinValue)
            .ThenByDescending(r => r.Revenue)
            .FirstOrDefault()
            ?? costedRows
                .OrderByDescending(r => r.FoodCostPercent ?? decimal.MinValue)
                .FirstOrDefault();

        static SalesItemHighlight? ToHighlight(ItemSalesRow? r) => r is null
            ? null
            : new SalesItemHighlight(r.ItemCode, r.Name, r.NameAr, r.Category, r.QtySold, r.Revenue, r.TotalContributionMargin, r.FoodCostPercent);

        var highCostCount = costedRows.Count(r => r.FoodCostPercent > foodCostTarget);
        var uncostedCount = allRows.Count(r => r.IsUncosted);

        // Step 2: Apply user search & badge filters.
        IEnumerable<ItemSalesRow> filtered = allRows;
        if (!string.IsNullOrWhiteSpace(filter.Search))
        {
            var words = SearchWords(filter.Search);
            filtered = filtered.Where(r => MatchesAll(words, r.Name, r.NameAr, r.ItemCode, r.Category, r.CategoryAr));
        }
        if (!string.IsNullOrWhiteSpace(filter.Quadrant))
        {
            var q = filter.Quadrant.Trim();
            filtered = string.Equals(q, "Uncosted", StringComparison.OrdinalIgnoreCase)
                ? filtered.Where(r => r.IsUncosted)
                : filtered.Where(r => string.Equals(r.Quadrant, q, StringComparison.OrdinalIgnoreCase));
        }
        if (!string.IsNullOrWhiteSpace(filter.AbcClass))
        {
            var abc = filter.AbcClass.Trim();
            filtered = filtered.Where(r => string.Equals(r.AbcClass, abc, StringComparison.OrdinalIgnoreCase));
        }
        if (filter.HighFoodCostOnly)
            filtered = filtered.Where(r => !r.IsUncosted && r.FoodCostPercent > foodCostTarget);
        if (filter.MissingRecipeOnly)
            filtered = filtered.Where(r => !r.HasRecipe || r.MissingPrices);

        var sorted = SortItems(filtered, filter.Sort, filter.Descending);

        return new ItemSalesAnalytics(
            from,
            to,
            filter.CategoryId,
            categoryName,
            thresholdScope,
            foodCostTarget,
            popularityThreshold is { } threshold ? Math.Round(threshold, 2, MidpointRounding.AwayFromZero) : null,
            Money(avgMargin),
            allRows.Count,
            sorted.Count,
            costedRows.Count,
            uncostedCount,
            highCostCount,
            ToHighlight(topProfit),
            ToHighlight(topVolume),
            ToHighlight(highestCost),
            sorted);
    }

    public async Task<BranchSalesAnalytics> GetBranchesAsync(
        DateOnly from,
        DateOnly to,
        Guid? branchId,
        CancellationToken cancellationToken)
    {
        var data = await LoadAsync(from, to, branchId, cancellationToken);
        var dates = new List<DateOnly>(to.DayNumber - from.DayNumber + 1);
        for (var d = from; d <= to; d = d.AddDays(1))
            dates.Add(d);

        var visibleBranches = data.Scope.SelectedBranchId is { } selected
            ? data.Scope.Branches.Where(b => b.Id == selected).ToList()
            : data.Scope.Branches.ToList();

        // Include any branch that has sales even if marked inactive since.
        var activeBranchIds = visibleBranches.Select(b => b.Id).ToHashSet();
        var currentByBranch = data.CurrentLines.ToLookup(l => l.BranchId);
        var prevByBranch = data.PreviousLines.ToLookup(l => l.BranchId);
        foreach (var g in currentByBranch)
        {
            if (!activeBranchIds.Contains(g.Key) && data.AllBranches.TryGetValue(g.Key, out var b))
            {
                visibleBranches.Add(new SalesBranchChoice(b.Id, b.Name, b.NameAr, b.Type, b.IsDefault));
                activeBranchIds.Add(g.Key);
            }
        }

        var totalRevenue = data.CurrentLines.Sum(l => l.Revenue);
        var totalQty = data.CurrentLines.Sum(l => l.Quantity);
        var totalCost = data.CurrentLines.Where(l => !l.IsUncosted).Sum(l => l.Cost);

        var rows = visibleBranches.Select(b =>
        {
            var lines = currentByBranch[b.Id].ToList();
            var prevLines = prevByBranch[b.Id].ToList();

            var revenue = Money(lines.Sum(l => l.Revenue));
            var qty = lines.Sum(l => l.Quantity);
            var days = lines.Select(l => l.BusinessDate).Distinct().Count();
            var dailyAvg = days > 0 ? Money(revenue / days) : 0m;
            var cost = Money(lines.Where(l => !l.IsUncosted).Sum(l => l.Cost));
            var costedRev = lines.Where(l => !l.IsUncosted).Sum(l => l.Revenue);
            var margin = Money(revenue - cost);
            var share = totalRevenue > 0 ? Percent(revenue / totalRevenue) : 0m;
            var prevRev = Money(prevLines.Sum(l => l.Revenue));

            var topCategory = lines
                .GroupBy(l => l.Category, StringComparer.OrdinalIgnoreCase)
                .Select(g => new { g.First().Category, g.First().CategoryAr, Revenue = g.Sum(x => x.Revenue) })
                .OrderByDescending(x => x.Revenue)
                .FirstOrDefault();

            var topItem = lines
                .GroupBy(l => (l.MenuItemId, l.VariantId))
                .Select(g => new { g.First().Name, g.First().NameAr, Revenue = g.Sum(x => x.Revenue), Qty = g.Sum(x => x.Quantity) })
                .OrderByDescending(x => x.Revenue)
                .ThenByDescending(x => x.Qty)
                .FirstOrDefault();

            var byDay = lines
                .GroupBy(l => l.BusinessDate)
                .ToDictionary(
                    g => g.Key,
                    g =>
                    {
                        var dayRev = Money(g.Sum(x => x.Revenue));
                        var dayCost = Money(g.Where(x => !x.IsUncosted).Sum(x => x.Cost));
                        return new BranchDailyPoint(g.Key, g.Sum(x => x.Quantity), dayRev, dayCost, Money(dayRev - dayCost));
                    });

            var series = dates
                .Select(d => byDay.TryGetValue(d, out var pt) ? pt : new BranchDailyPoint(d, 0, 0m, 0m, 0m))
                .ToList();

            return new BranchSalesRow(
                b.Id,
                b.Name,
                b.NameAr,
                b.Type,
                b.IsDefault,
                days,
                qty,
                revenue,
                share,
                dailyAvg,
                cost,
                revenue > 0 && costedRev > 0 ? Percent(cost / revenue) : null,
                margin,
                revenue > 0 ? Percent(margin / revenue) : null,
                DeltaPercent(revenue, prevRev),
                topCategory?.Category,
                topCategory?.CategoryAr,
                topItem?.Name,
                topItem?.NameAr,
                series);
        })
        .OrderByDescending(b => b.Revenue)
        .ThenBy(b => b.IsDefault ? 0 : 1)
        .ThenBy(b => b.Name, StringComparer.CurrentCultureIgnoreCase)
        .ToList();

        return new BranchSalesAnalytics(
            from,
            to,
            data.Scope.IsMultiBranch && rows.Count > 1,
            data.FoodCostTarget,
            Money(totalRevenue),
            totalQty,
            Money(totalCost),
            Money(totalRevenue - totalCost),
            dates,
            rows);
    }

    // ---- Batched zero-N+1 data loader ----

    private sealed record ProjectedLine(
        Guid PublicId,
        int MenuItemId,
        int? VariantId,
        string MenuItemName,
        string? VariantName,
        int Quantity,
        int PostedQuantity,
        decimal LineTotal,
        int[] AddOnIds,
        LineVoid Voided);

    private sealed record ProjectedReceipt(
        Guid Id,
        Guid BranchId,
        DateOnly BusinessDate,
        DateTime? VoidedAtUtc,
        List<ProjectedLine> Lines);

    private sealed record LoadedAnalyticsData(
        DateOnly PreviousFrom,
        DateOnly PreviousTo,
        decimal FoodCostTarget,
        SalesBranchScope Scope,
        IReadOnlyDictionary<Guid, Branch> AllBranches,
        IReadOnlyDictionary<int, Domain.Menu.MenuCategory> CategoryById,
        IReadOnlyList<CostedSaleLine> CurrentLines,
        IReadOnlyList<CostedSaleLine> PreviousLines,
        int VoidedCount,
        decimal VoidedValue);

    private async Task<LoadedAnalyticsData> LoadAsync(
        DateOnly from,
        DateOnly to,
        Guid? requestedBranchId,
        CancellationToken cancellationToken)
    {
        if (to < from)
            throw new DomainException("The first day must come before the last. · اليوم الأول قبل الأخير.");
        if (to > from.AddYears(2))
            throw new DomainException("Choose two years at most. · سنتان على الأكثر.");

        var periodDays = to.DayNumber - from.DayNumber + 1;
        var prevFrom = from.AddDays(-periodDays);
        var prevTo = from.AddDays(-1);

        // Enforce server-side branch scope: branch-locked users are always pinned to AssignedBranchId.
        var allBranches = await db.Branches.AsNoTracking()
            .OrderBy(b => b.Id == Branch.DefaultId ? 0 : 1)
            .ThenBy(b => b.Name)
            .ToListAsync(cancellationToken);
        var activeBranches = allBranches.Where(b => b.IsActive)
            .Select(b => new SalesBranchChoice(b.Id, b.Name, b.NameAr, b.Type, b.IsDefault))
            .ToList();
        var isMulti = profile.Current.OperatingMode.IsMultiBranch();

        Guid? effectiveBranchId;
        bool canChooseBranch;
        if (asking.AssignedBranchId is { } assigned)
        {
            effectiveBranchId = assigned;
            canChooseBranch = false;
            activeBranches = activeBranches.Where(b => b.Id == assigned).ToList();
        }
        else if (!isMulti || activeBranches.Count <= 1)
        {
            effectiveBranchId = null;
            canChooseBranch = false;
        }
        else
        {
            canChooseBranch = true;
            effectiveBranchId = requestedBranchId is { } req && activeBranches.Any(b => b.Id == req) ? req : null;
        }

        var scope = new SalesBranchScope(isMulti, canChooseBranch, effectiveBranchId, activeBranches);

        var settings = await db.CostingSettings.AsNoTracking().SingleOrDefaultAsync(cancellationToken) ?? new CostingSettings();
        var target = settings.FoodCostTargetPercent;

        // Lean projection of SalesReceipts + owned SalesReceiptLines for both current & previous periods.
        var receipts = await db.SalesReceipts.AsNoTracking()
            .Where(r => r.BusinessDate >= prevFrom && r.BusinessDate <= to)
            .Where(r => effectiveBranchId == null || r.BranchId == effectiveBranchId)
            .Select(r => new ProjectedReceipt(
                r.Id,
                r.BranchId,
                r.BusinessDate,
                r.VoidedAtUtc,
                r.Lines.Select(l => new ProjectedLine(
                    l.PublicId,
                    l.MenuItemId,
                    l.VariantId,
                    l.MenuItemName,
                    l.VariantName,
                    l.Quantity,
                    l.PostedQuantity,
                    l.LineTotal,
                    l.AddOnIds,
                    l.Voided)).ToList()))
            .ToListAsync(cancellationToken);

        var currentVoided = receipts.Where(r => r.BusinessDate >= from && r.VoidedAtUtc is not null).ToList();
        var voidedCount = currentVoided.Count;
        var voidedValue = currentVoided.Sum(r => r.Lines.Where(l => l.Voided is LineVoid.None or LineVoid.AfterPayment).Sum(l => l.LineTotal));

        var activeReceipts = receipts.Where(r => r.VoidedAtUtc is null).ToList();
        var activeLineRefs = activeReceipts
            .SelectMany(r => r.Lines.Where(l => l.Voided == LineVoid.None).Select(l => (r.BranchId, r.BusinessDate, Line: l)))
            .ToList();

        var menuCategories = await db.MenuCategories.AsNoTracking().ToListAsync(cancellationToken);
        var categoryById = menuCategories.ToDictionary(c => c.Id);
        if (activeLineRefs.Count == 0)
        {
            return new LoadedAnalyticsData(
                prevFrom, prevTo, target, scope, allBranches.ToDictionary(b => b.Id), categoryById,
                [], [], voidedCount, voidedValue);
        }

        // Single batched query for all Sale stock movements across both periods.
        var (utcFrom, _) = clock.Bounds(prevFrom);
        var (_, utcTo) = clock.Bounds(to);
        var activeLineIds = activeLineRefs.Select(x => x.Line.PublicId).ToHashSet();
        var movements = (await db.StockMovements.AsNoTracking()
                .Where(m => m.Reason == StockMovementReason.Sale
                    && m.OccurredAtUtc >= utcFrom.AddDays(-1)
                    && m.OccurredAtUtc < utcTo.AddDays(1))
                .Select(m => new { m.SourceId, m.RawMaterialId, m.Quantity, m.UnitCost })
                .ToListAsync(cancellationToken))
            .Where(m => activeLineIds.Contains(m.SourceId))
            .ToLookup(m => m.SourceId);

        // Reference tables (loaded once per request — zero N+1).
        var categoryByName = menuCategories.ToDictionary(c => c.Name, StringComparer.OrdinalIgnoreCase);
        var menuItems = await db.MenuItems.AsNoTracking().IgnoreQueryFilters()
            .Select(m => new { m.Id, m.NameAr, m.Category })
            .ToDictionaryAsync(m => m.Id, cancellationToken);
        var variantNamesAr = await db.MenuItemVariants.AsNoTracking()
            .ToDictionaryAsync(v => v.Id, v => v.NameAr, cancellationToken);

        var recipes = await db.Recipes.AsNoTracking().Include(r => r.Ingredients).ToListAsync(cancellationToken);
        var combos = await db.ComboPartsAsync(cancellationToken);
        var materials = await db.RawMaterials.AsNoTracking().ToDictionaryAsync(m => m.Id, cancellationToken);
        var costs = new RecipeCosts(materials, await db.PrepRecipes.AsNoTracking().Include(r => r.Ingredients).ToListAsync(cancellationToken));
        bool IsPrep(Guid id) => materials.GetValueOrDefault(id)?.IsPrepItem == true;

        var currentLines = new List<CostedSaleLine>();
        var previousLines = new List<CostedSaleLine>();

        foreach (var (rBranchId, businessDate, l) in activeLineRefs)
        {
            var menuItem = menuItems.GetValueOrDefault(l.MenuItemId);
            var catName = string.IsNullOrWhiteSpace(menuItem?.Category) ? "Uncategorized" : menuItem.Category;
            var catInfo = categoryByName.GetValueOrDefault(catName);
            var name = l.VariantName is null ? l.MenuItemName : $"{l.MenuItemName} ({l.VariantName})";
            var nameAr = menuItem?.NameAr is null
                ? null
                : l.VariantId is { } v ? $"{menuItem.NameAr} ({variantNamesAr.GetValueOrDefault(v) ?? l.VariantName})" : menuItem.NameAr;

            var posted = movements[l.PublicId].ToList();
            decimal cost;
            bool hasRecipe;
            bool missingPrices;

            if (posted.Count > 0)
            {
                decimal? UnitCost(Guid materialId, decimal? atSale) => atSale ?? (IsPrep(materialId) ? costs.Of(materialId).PerUnit : null);
                var postedShare = l.PostedQuantity > 0 && l.PostedQuantity != l.Quantity ? (decimal)l.Quantity / l.PostedQuantity : 1m;
                cost = posted.Sum(m => -m.Quantity * (UnitCost(m.RawMaterialId, m.UnitCost) ?? 0m)) * postedShare;
                hasRecipe = true;
                missingPrices = posted.Any(m => UnitCost(m.RawMaterialId, m.UnitCost) is null || (m.UnitCost is null && costs.Of(m.RawMaterialId).Missing.Count > 0));
            }
            else
            {
                var needs = StockRequirements.For(new SoldItem(l.MenuItemId, l.VariantId, l.AddOnIds, l.Quantity), recipes, combos);
                hasRecipe = needs.Count > 0;
                cost = needs.Sum(n => n.Value * (costs.Of(n.Key).PerUnit ?? 0m));
                missingPrices = hasRecipe && needs.Keys.Any(id => costs.Of(id).Missing.Count > 0);
            }

            var line = new CostedSaleLine(
                rBranchId,
                businessDate,
                l.MenuItemId,
                l.VariantId,
                name,
                nameAr,
                catInfo?.Id ?? 0,
                catInfo?.Name ?? catName,
                catInfo?.NameAr,
                catInfo?.DisplayOrder ?? int.MaxValue,
                l.Quantity,
                l.LineTotal,
                cost,
                hasRecipe,
                missingPrices);

            if (businessDate >= from)
                currentLines.Add(line);
            else
                previousLines.Add(line);
        }

        return new LoadedAnalyticsData(
            prevFrom, prevTo, target, scope, allBranches.ToDictionary(b => b.Id), categoryById,
            currentLines, previousLines, voidedCount, voidedValue);
    }

    private static IReadOnlyList<CostedSaleLine> FilterLines(IReadOnlyList<CostedSaleLine> lines, int? categoryId, string? search)
    {
        IEnumerable<CostedSaleLine> result = lines;
        if (categoryId is { } catId)
            result = result.Where(l => l.CategoryId == catId);
        if (!string.IsNullOrWhiteSpace(search))
        {
            var words = SearchWords(search);
            result = result.Where(l => MatchesAll(words, l.Name, l.NameAr, ItemCode(l.MenuItemId, l.VariantId), l.Category, l.CategoryAr));
        }
        return result.ToList();
    }

    private static List<ItemSalesRow> SortItems(IEnumerable<ItemSalesRow> items, string? sort, bool descending)
    {
        var key = (sort ?? "revenue").Trim().ToLowerInvariant();
        IOrderedEnumerable<ItemSalesRow> ordered = key switch
        {
            "qty" => descending ? items.OrderByDescending(r => r.QtySold) : items.OrderBy(r => r.QtySold),
            "margin" => descending
                ? items.OrderBy(r => r.TotalContributionMargin is null ? 1 : 0).ThenByDescending(r => r.TotalContributionMargin)
                : items.OrderBy(r => r.TotalContributionMargin is null ? 1 : 0).ThenBy(r => r.TotalContributionMargin),
            "unitmargin" => descending
                ? items.OrderBy(r => r.UnitMargin is null ? 1 : 0).ThenByDescending(r => r.UnitMargin)
                : items.OrderBy(r => r.UnitMargin is null ? 1 : 0).ThenBy(r => r.UnitMargin),
            "foodcost" => descending
                ? items.OrderBy(r => r.FoodCostPercent is null ? 1 : 0).ThenByDescending(r => r.FoodCostPercent)
                : items.OrderBy(r => r.FoodCostPercent is null ? 1 : 0).ThenBy(r => r.FoodCostPercent),
            "trend" => descending
                ? items.OrderBy(r => r.TrendPercent is null ? 1 : 0).ThenByDescending(r => r.TrendPercent)
                : items.OrderBy(r => r.TrendPercent is null ? 1 : 0).ThenBy(r => r.TrendPercent),
            "name" => descending
                ? items.OrderByDescending(r => r.Name, StringComparer.CurrentCultureIgnoreCase)
                : items.OrderBy(r => r.Name, StringComparer.CurrentCultureIgnoreCase),
            "abc" => descending ? items.OrderByDescending(r => r.AbcClass) : items.OrderBy(r => r.AbcClass),
            "quadrant" => descending
                ? items.OrderBy(r => QuadrantRank(r.Quadrant)).ThenByDescending(r => r.Revenue)
                : items.OrderByDescending(r => QuadrantRank(r.Quadrant)).ThenByDescending(r => r.Revenue),
            _ => descending ? items.OrderByDescending(r => r.Revenue) : items.OrderBy(r => r.Revenue),
        };
        return ordered.ThenByDescending(r => r.Revenue).ThenBy(r => r.ItemCode).ToList();
    }

    private static int QuadrantRank(string? quadrant) => quadrant switch
    {
        "Star" => 1,
        "Plowhorse" => 2,
        "Puzzle" => 3,
        "Dog" => 4,
        _ => 5,
    };

    private static decimal? DeltaPercent(decimal current, decimal previous) =>
        previous > 0 ? Math.Round((current - previous) * 100m / previous, 1, MidpointRounding.AwayFromZero)
        : current == 0 ? 0m
        : null;

    // Arabic-aware normalization matching the frontend smart-search behavior.
    private static string NormalizeSearch(string? text)
    {
        if (string.IsNullOrWhiteSpace(text))
            return string.Empty;
        var chars = new List<char>(text.Length);
        foreach (var ch in text.Trim().ToLowerInvariant())
        {
            if (ch is >= '\u064B' and <= '\u065F' or '\u0670' or '\u0640')
                continue;
            chars.Add(ch switch
            {
                'أ' or 'إ' or 'آ' or 'ٱ' => 'ا',
                'ة' => 'ه',
                'ى' => 'ي',
                >= '٠' and <= '٩' => (char)('0' + (ch - '٠')),
                >= '۰' and <= '۹' => (char)('0' + (ch - '۰')),
                _ => ch,
            });
        }
        return new string(chars.ToArray());
    }

    private static string[] SearchWords(string search) =>
        NormalizeSearch(search).Split(' ', StringSplitOptions.RemoveEmptyEntries);

    private static bool MatchesAll(string[] words, params string?[] fields)
    {
        if (words.Length == 0)
            return true;
        var haystack = string.Join(' ', fields.Select(NormalizeSearch));
        return words.All(haystack.Contains);
    }
}
