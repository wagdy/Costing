using Costing.Domain.Company;
using Costing.Infrastructure.Reports;

namespace Costing.Infrastructure.Tests;

public class SalesAnalyticsTests
{
    private static readonly Guid MainBranch = Branch.DefaultId;
    private static readonly Guid TantaBranch = Guid.NewGuid();
    private static readonly DateOnly From = new(2026, 11, 10);
    private static readonly DateOnly To = new(2026, 11, 16);
    private static readonly DateOnly PrevFrom = new(2026, 11, 3);
    private static readonly DateOnly PrevTo = new(2026, 11, 9);

    private static readonly SalesBranchScope SingleScope = new(
        false, false, null, [new SalesBranchChoice(MainBranch, "Main", "الرئيسي", BranchType.Restaurant, true)]);

    private static CostedSaleLine Line(
        int itemId,
        string name,
        string? nameAr,
        int catId,
        string cat,
        int qty,
        decimal revenue,
        decimal cost,
        bool hasRecipe = true,
        bool missingPrices = false,
        DateOnly? day = null,
        Guid? branchId = null) =>
        new(branchId ?? MainBranch, day ?? From, itemId, null, name, nameAr, catId, cat, cat, catId, qty, revenue, cost, hasRecipe, missingPrices);

    [Fact]
    public void Uncosted_and_missing_price_items_are_excluded_from_quadrants_average_margin_and_profit_or_cost_alerts()
    {
        var current = new[]
        {
            // Costed items:
            // Classic Burger: qty 20, rev 2000 (unit 100), cost 500 (unit 25, 25% FC, unit margin 75) -> Star
            Line(101, "Classic Burger", "برجر كلاسيك", 1, "Burgers", 20, 2000m, 500m),
            // Cheese Fries: qty 20, rev 1000 (unit 50), cost 450 (unit 22.5, 45% FC, unit margin 27.5) -> Plowhorse (above 30% target)
            Line(102, "Cheese Fries", "بطاطس بالجبنة", 2, "Sides", 20, 1000m, 450m),
            // Uncosted (no recipe) with huge revenue that would distort avg margin & falsely win Top Profit if not safeguarded:
            Line(103, "Mystery Platter", "طبق بدون وصفة", 1, "Burgers", 5, 5000m, 0m, hasRecipe: false),
            // Missing prices item:
            Line(104, "Seasonal Drink", "مشروب موسمي", 3, "Drinks", 4, 400m, 0m, hasRecipe: true, missingPrices: true),
        };

        var items = SalesAnalyticsService.ComputeItems(From, To, 30m, current, [], new SalesItemsFilter());

        // Only the 2 costed items enter average margin: total costed contribution = (2000-500) + (1000-450) = 2050 / 40 = 51.25.
        Assert.Equal(2, items.CostedItemsCount);
        Assert.Equal(2, items.UncostedItemsCount);
        Assert.Equal(51.25m, items.AverageContributionMargin);
        Assert.Equal(35.00m, items.PopularityThresholdPercent); // 70 / 2

        var mystery = items.Items.Single(i => i.MenuItemId == 103);
        Assert.True(mystery.IsUncosted);
        Assert.Null(mystery.Quadrant);
        Assert.Null(mystery.UnitRecipeCost);
        Assert.Null(mystery.TotalContributionMargin);

        var seasonal = items.Items.Single(i => i.MenuItemId == 104);
        Assert.True(seasonal.IsUncosted);
        Assert.True(seasonal.MissingPrices);
        Assert.Null(seasonal.Quadrant);

        // Top Profit & Highest Cost Alert strictly pick costed items, never Mystery Platter.
        Assert.Equal("101", items.TopProfitItem?.ItemCode);
        Assert.Equal("102", items.HighestCostAlert?.ItemCode);
    }

    [Fact]
    public void Search_and_badge_filters_preserve_precomputed_sales_mix_ABC_and_menu_engineering_quadrant()
    {
        var current = new[]
        {
            Line(101, "Classic Burger", "برجر كلاسيك", 1, "Burgers", 30, 6000m, 1500m),
            Line(102, "Grilled Chicken", "دجاج مشوي", 1, "Burgers", 10, 2000m, 600m),
            Line(103, "Mint Tea", "شاي بالنعناع", 2, "Drinks", 5, 200m, 80m),
        };

        var unfiltered = SalesAnalyticsService.ComputeItems(From, To, 30m, current, [], new SalesItemsFilter());
        var teaFull = unfiltered.Items.Single(i => i.MenuItemId == 103);

        // Searching specifically for Arabic "نعناع" must preserve Mint Tea's true sales mix %, ABC class, and quadrant.
        var searched = SalesAnalyticsService.ComputeItems(From, To, 30m, current, [], new SalesItemsFilter(Search: "نعناع"));
        var teaSearched = Assert.Single(searched.Items);

        Assert.Equal(teaFull.SalesMixPercent, teaSearched.SalesMixPercent);
        Assert.Equal(teaFull.AbcClass, teaSearched.AbcClass);
        Assert.Equal(teaFull.Quadrant, teaSearched.Quadrant);
        Assert.Equal(unfiltered.AverageContributionMargin, searched.AverageContributionMargin);
        Assert.Equal("Menu", searched.ThresholdScope);

        // Scoping to a category changes ThresholdScope to Category and recalculates category-level averages.
        var catScoped = SalesAnalyticsService.ComputeItems(From, To, 30m, current, [], new SalesItemsFilter(CategoryId: 1), "Burgers");
        Assert.Equal("Category", catScoped.ThresholdScope);
        Assert.Equal("Burgers", catScoped.CategoryName);
        Assert.Equal(2, catScoped.TotalItemsCount);
    }

    [Fact]
    public void Overview_computes_voided_summary_and_previous_period_deltas_accurately()
    {
        var current = new[]
        {
            Line(101, "Burger", null, 1, "Burgers", 10, 1200m, 300m, day: From),
            Line(102, "Fries", null, 2, "Sides", 10, 300m, 90m, day: From.AddDays(1)),
        };
        var previous = new[]
        {
            Line(101, "Burger", null, 1, "Burgers", 8, 1000m, 300m, day: PrevFrom),
        };

        var overview = SalesAnalyticsService.ComputeOverview(
            From, To, PrevFrom, PrevTo, 30m, SingleScope, current, previous, voidedCount: 2, voidedValue: 450m);

        Assert.Equal(1500m, overview.TotalSales);
        Assert.Equal(20, overview.TotalItemsSold);
        Assert.Equal(2, overview.ActiveDays);
        Assert.Equal(750m, overview.DailyAverage);
        Assert.Equal(390m, overview.TheoreticalFoodCost);
        Assert.Equal(26.0m, overview.FoodCostPercent);
        Assert.Equal(1110m, overview.TotalContributionMargin);
        Assert.Equal(50.0m, overview.RevenueDeltaPercent); // 1500 vs 1000 => +50%
        Assert.Equal(-4.0m, overview.FoodCostPercentDelta); // 26.0% vs 30.0% => -4.0 pts
        Assert.Equal(2, overview.Voided.Count);
        Assert.Equal(450m, overview.Voided.Value);
    }

    [Fact]
    public void Category_analytics_computes_mix_before_search_filter_and_trend_deltas()
    {
        var current = new[]
        {
            Line(101, "Burger", null, 1, "Burgers", 10, 800m, 200m),
            Line(102, "Cola", null, 2, "Drinks", 10, 200m, 40m),
        };
        var previous = new[]
        {
            Line(101, "Burger", null, 1, "Burgers", 5, 400m, 100m),
            Line(102, "Cola", null, 2, "Drinks", 10, 200m, 40m),
        };

        var result = SalesAnalyticsService.ComputeCategories(From, To, 30m, current, previous, search: "drinks");
        var drinks = Assert.Single(result.Categories);

        Assert.Equal(20.0m, drinks.SalesMixPercent); // 200 / 1000, NOT 100%
        Assert.Equal(0.0m, drinks.TrendPercent);
        Assert.Equal(160m, drinks.ContributionMargin);
    }
}
