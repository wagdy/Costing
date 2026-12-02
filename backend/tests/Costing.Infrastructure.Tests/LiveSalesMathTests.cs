using Costing.Infrastructure.Reports;

namespace Costing.Infrastructure.Tests;

// The live dashboard's own arithmetic (LiveSalesMath): every expense once whether the POS sent it,
// Costing took it in or Costing recorded it; the money's flow adding up at every step (gross → voids,
// discounts, net; net + service + VAT → collected; collected → the ways it was paid; cash → expenses
// → net cash); the food cost by the recipes; the alerts; several days as one.
public class LiveSalesMathTests
{
    private static readonly Guid Ice = Guid.NewGuid(), Vegetables = Guid.NewGuid(), Advance = Guid.NewGuid();

    // A day at the till: 1,000 of items before voids and discounts; 60 voided, 40 off; 900 net;
    // 12% service on the hall's 500 (60) and 14% VAT (134.40): 1,094.40 charged.
    public static PosLiveDay Day(DateOnly date, IReadOnlyList<PosLivePaidOut>? paidOuts = null, DateTime? oldestOpen = null) => new(
        date, DateTime.UtcNow, true, 1, 2, 230, new PosLiveSales(940, 40, 60, 3, 900, 60, 134.40m, 1094.40m, 8, 14, 136.80m, 12, 14),
        new PosLivePayments(500, 300, 0, 44.40m, 250, [new PosLivePlatform("Talabat", 2, 250, 20, 50, 200)], 300, 44.40m),
        new PosLiveChannels(new(4, 600, 54.8m), new(2, 244.40m, 22.3m), new(0, 0, 0), new(2, 250, 22.8m)),
        [
            new PosLiveItem(Guid.NewGuid(), 7001, "7001", "Burger", "برجر", null, "Food", 6, 600, 580, 64.4m),
            new PosLiveItem(Guid.NewGuid(), 6101, "6101-17", "Pizza", "بيتزا", "Large", "Food", 2, 300, 280, 31.1m),
            new PosLiveItem(Guid.NewGuid(), 9003, "9003", "Cola", "كولا", null, "Drinks", 2, 40, 40, 4.4m),
        ],
        [new PosLiveCategory("Food", 8, 860, 95.6m), new PosLiveCategory("Drinks", 2, 40, 4.4m)],
        Enumerable.Range(0, 24).Select(h => new PosLiveHour(h, h == 13 ? 5 : h == 20 ? 3 : 0, h == 13 ? 560 : h == 20 ? 340 : 0, h == 13 ? 680 : h == 20 ? 414.40m : 0)).ToList(),
        new PosLiveCash(paidOuts ?? [
            new PosLivePaidOut(Ice, DateTime.UtcNow, "13:05", "Ice", "Expense", 50, "Mona", null, null, true, 1),
            new PosLivePaidOut(Vegetables, DateTime.UtcNow, "14:10", "Vegetables", "CreditInvoice", 300, "Mona", null, "Nile Farms", false, 1),
        ], 0, 0, 50, 500, 500, 950),
        null, null, oldestOpen);

    private static (LiveKpis Kpis, LiveFlow Flow, IReadOnlyList<LiveItemCost> Items, IReadOnlyList<LiveExpense> Expenses, IReadOnlyList<LiveExpenseCategory> Categories,
        IReadOnlyList<LiveAlert> Alerts) Build(PosLiveDay day, IReadOnlyList<LiveExpense>? costing = null, IReadOnlyCollection<Guid>? fromPos = null,
        IReadOnlyList<LiveRecipeCost>? recipes = null, decimal target = 30) =>
        LiveSalesMath.Build(day, costing ?? [], fromPos ?? [], recipes ?? [], target, DateTime.UtcNow, utc => utc.ToString("HH:mm"));

    [Fact]
    public void The_POS_s_discounts_are_added_up_by_name_over_the_days_the_largest_first()
    {
        var owner = Guid.NewGuid();
        var one = Day(new DateOnly(2026, 11, 19)) with
        {
            Discounts = [new PosLiveDiscount(owner, "Owner", "أونر", "Rule", 2, 300), new PosLiveDiscount(null, "Hospitality", null, "Manual", 1, 25)],
        };
        var two = Day(new DateOnly(2026, 11, 20)) with
        {
            Discounts =
            [
                new PosLiveDiscount(owner, "Owner", "أونر", "Rule", 1, 150), new PosLiveDiscount(null, "hospitality", null, "Manual", 2, 40),
                new PosLiveDiscount(null, "Points redeemed", "نقاط مستبدلة", "Points", 1, 10),
            ],
        };
        var both = LiveSalesMath.Combine([one, two]);
        Assert.Equal([("Owner", "Rule", 3, 450m), ("Hospitality", "Manual", 3, 65m), ("Points redeemed", "Points", 1, 10m)],
            both.Discounts!.Select(d => (d.Name, d.Kind, d.Count, d.Amount)));
        Assert.Equal(owner, both.Discounts![0].RuleId);
        Assert.Same(one, LiveSalesMath.Combine([one]));
    }

    [Fact]
    public void Every_expense_is_counted_once_whoever_recorded_it()
    {
        var costing = new List<LiveExpense>
        {
            // The POS's ice as Costing's end of day took it in: the same id, never counted again.
            new(Ice, DateTime.UtcNow, "13:05", "Ice", "Supplier payment", 50, "Boss", "POS", true),
            // An advance the POS sent whose paid-out the live summary no longer lists: still the POS's.
            new(Advance, DateTime.UtcNow, "15:00", "Advance · Hassan", "Staff advance", 100, "Boss", "Costing (end of day)", true),
            // Costing's own: a voucher from the safe.
            new(Guid.NewGuid(), DateTime.UtcNow, "16:00", "Gas cylinder", "Utilities", 80, "Boss", "Costing (voucher)", true),
        };
        var (kpis, flow, _, expenses, categories, _) = Build(Day(new DateOnly(2026, 11, 20)), costing, [Ice, Advance]);

        Assert.Equal(4, expenses.Count);
        Assert.Single(expenses, e => e.Id == Ice);
        Assert.Equal("POS", expenses.Single(e => e.Id == Ice).Source);
        Assert.Equal("POS", expenses.Single(e => e.Id == Advance).Source);
        Assert.Equal("Costing (voucher)", expenses.Single(e => e.Description == "Gas cylinder").Source);
        // 50 + 300 (credit) + 100 + 80; the credit invoice never out of the cash.
        Assert.Equal((530m, 230m), (kpis.TotalExpenses, kpis.CashExpenses));
        Assert.Equal(530m, categories.Sum(c => c.Amount));
        Assert.Equal((500m - 230m, 500m - 230m), (kpis.NetCashRemaining, flow.NetCash));
    }

    [Fact]
    public void The_money_flows_add_up_at_every_step_with_VAT_and_service_apart()
    {
        var (kpis, flow, _, _, _, _) = Build(Day(new DateOnly(2026, 11, 20)));

        Assert.Equal(flow.Gross, flow.Voids + flow.Discounts + flow.NetSales);
        Assert.Equal(flow.Collected, flow.NetSales + flow.Service + flow.Vat);
        Assert.Equal(flow.Collected, flow.Cash + flow.Card + flow.Wallet + flow.Aggregators + flow.Credit);
        Assert.Equal(flow.NetCash, flow.Cash - flow.CashExpenses);
        Assert.Equal((1094.40m, 900m, 134.40m, 14m, 60m, 12m), (kpis.GrandTotal, kpis.NetSales, kpis.Vat, kpis.VatPercent, kpis.Service, kpis.ServicePercent));
        Assert.Equal((2, 230m, 950m), (kpis.OpenChecksCount, kpis.OpenChecksTotal, kpis.ExpectedCashInDrawer));
    }

    [Fact]
    public void The_food_cost_comes_from_the_recipes_by_the_POS_code_and_says_how_much_of_the_sales_it_covers()
    {
        // The burger's recipe 40 a plate, the large pizza's 90; the cola has none.
        var (kpis, _, items, _, _, alerts) = Build(Day(new DateOnly(2026, 11, 20)), recipes: [new("7001", 40), new("6101-17", 90)], target: 30);

        var burger = items.Single(i => i.ItemCode == "7001");
        Assert.Equal((240m, 340m, 41.4m), (burger.EstimatedCost, burger.EstimatedMargin, burger.FoodCostPercent));
        Assert.False(items.Single(i => i.ItemCode == "9003").HasRecipe);
        // (240 + 180) on (580 + 280) of costed sales.
        Assert.Equal((420m, 48.8m, 900m - 420m), (kpis.EstimatedCogs, kpis.FoodCostPercent, kpis.EstimatedGrossProfit));
        Assert.Equal(95.6m, kpis.CostedRevenueShare);
        Assert.Contains(alerts, a => a.Kind == "food-cost" && a.Severity == "critical");
    }

    [Fact]
    public void Voids_discounts_a_long_open_check_and_heavy_expenses_raise_alerts_and_a_quiet_day_none()
    {
        var busy = Day(new DateOnly(2026, 11, 20), oldestOpen: DateTime.UtcNow.AddHours(-2));
        var (_, _, _, _, _, alerts) = Build(busy, [new(Guid.NewGuid(), null, "", "Rent share", "Rent", 500, "Boss", "Costing (voucher)", true)]);
        Assert.Contains(alerts, a => a.Kind == "voids");
        Assert.Contains(alerts, a => a.Kind == "open-check");
        Assert.Contains(alerts, a => a.Kind == "expenses" && a.Severity == "critical");
        Assert.DoesNotContain(alerts, a => a.Kind == "discounts");

        var quiet = Day(new DateOnly(2026, 11, 20), paidOuts: []) with
        {
            Sales = new PosLiveSales(1000, 20, 0, 0, 980, 0, 137.20m, 1117.20m, 10, 10, 111.72m, 12, 14),
        };
        Assert.Empty(Build(quiet).Alerts);
    }

    [Fact]
    public void Several_days_read_as_one()
    {
        var one = Day(new DateOnly(2026, 11, 19));
        var two = Day(new DateOnly(2026, 11, 20));
        var week = LiveSalesMath.Combine([one, two]);

        Assert.Equal(new DateOnly(2026, 11, 20), week.BusinessDate);
        Assert.Equal((2188.80m, 16, 136.80m), (week.Sales.GrandTotal, week.Sales.OrdersCount, week.Sales.AverageCheck));
        Assert.Equal(12, week.Items.Single(i => i.ItemCode == "7001").QtySold);
        Assert.Equal((4, 500m), (week.Payments.Aggregators.Single().Orders, week.Payments.AggregatorsTotal));
        Assert.Equal(16, week.Hourly.Sum(h => h.OrdersCount));
        Assert.Equal(4, week.Cash.PaidOuts.Count);
    }
}
