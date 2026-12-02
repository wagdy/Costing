using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Costing.Application.Common;
using Costing.Application.Company;
using Costing.Application.Integrations;
using Costing.Domain.EndOfDay;
using Costing.Domain.Integrations;
using Costing.Domain.Treasury;
using Costing.Infrastructure.Persistence;

namespace Costing.Infrastructure.Reports;

// ---- The POS's live summary, as it sends it (GET /api/integrations/live-daily-summary) ----

public sealed record PosLiveSales(
    decimal GrossSales, decimal DiscountsTotal, decimal VoidsTotal, int VoidsCount, decimal NetSales, decimal ServiceChargeTotal, decimal VatTotal,
    decimal GrandTotal, int OrdersCount, int GuestsCount, decimal AverageCheck, decimal ServicePercent, decimal VatPercent);

public sealed record PosLivePlatform(string Platform, int Orders, decimal Total, decimal CommissionPercent, decimal Commission, decimal Net);

public sealed record PosLivePayments(
    decimal Cash, decimal Card, decimal Wallet, decimal StaffMeals, decimal AggregatorsTotal, IReadOnlyList<PosLivePlatform> Aggregators,
    decimal CreditInvoices, decimal Other);

public sealed record PosLiveChannel(int Count, decimal Total, decimal SharePercent);

public sealed record PosLiveChannels(PosLiveChannel DineIn, PosLiveChannel Takeaway, PosLiveChannel Delivery, PosLiveChannel Aggregators);

public sealed record PosLiveItem(
    Guid MenuItemId, int Code, string ItemCode, string ItemName, string? ItemNameAr, string? SizeName, string CategoryName, int QtySold,
    decimal GrossRevenue, decimal NetRevenue, decimal SharePercent);

public sealed record PosLiveCategory(string CategoryName, int QtySold, decimal NetRevenue, decimal SharePercent);

public sealed record PosLiveHour(int Hour, int OrdersCount, decimal NetSales, decimal GrandTotal);

public sealed record PosLivePaidOut(
    Guid Id, DateTime AtUtc, string Time, string Description, string Category, decimal Amount, string RecordedBy, string? StaffName, string? SupplierName,
    bool FromDrawer, int ShiftNumber);

public sealed record PosLiveCash(
    IReadOnlyList<PosLivePaidOut> PaidOuts, decimal StaffAdvances, decimal CashRefunds, decimal TotalPosExpenses, decimal OpeningFloat, decimal CashSales,
    decimal ExpectedCashInDrawer);

public sealed record PosLiveDayFigures(DateOnly Date, decimal GrandTotal, decimal NetSales, int OrdersCount, decimal AverageCheck);

// The day's discounts as the POS gave them (تفاصيل خصومات نقطة البيع): each named discount of
// POS → Discounts (Kind "Rule", its id), each reason a cashier typed for one of their own ("Manual"),
// and the points redeemed ("Points"), with how many were given and what they took off together.
public sealed record PosLiveDiscount(Guid? RuleId, string Name, string? NameAr, string Kind, int Count, decimal Amount);

public sealed record PosLiveComparison(
    PosLiveDayFigures Yesterday, PosLiveDayFigures SameDayLastWeek, decimal? GrandTotalVsYesterday, decimal? GrandTotalVsLastWeek,
    decimal? NetSalesVsYesterday, decimal? OrdersVsYesterday);

public sealed record PosLiveDay(
    DateOnly BusinessDate, DateTime AsOfUtc, bool IsLive, int OpenShiftsCount, int OpenChecksCount, decimal OpenChecksTotal, PosLiveSales Sales,
    PosLivePayments Payments, PosLiveChannels Channels, IReadOnlyList<PosLiveItem> Items, IReadOnlyList<PosLiveCategory> Categories,
    IReadOnlyList<PosLiveHour> Hourly, PosLiveCash Cash, PosLiveComparison? Comparison = null, IReadOnlyList<PosLiveHour>? YesterdayHourly = null,
    DateTime? OldestOpenCheckAtUtc = null, IReadOnlyList<PosLiveDiscount>? Discounts = null);

// ---- The dashboard (Reports → Live daily sales & cash flow) ----

public enum LiveSalesStatus
{
    // Read from the POS just now.
    Live = 1,

    // The POS could not be reached: the last snapshot read, with when.
    Cached = 2,

    // No live link set (Settings → POS integration): nothing to show.
    NotLinked = 3,

    // The POS could not be reached and nothing was read before.
    Unreachable = 4,
}

// Every expense of the day, from the POS (its paid-outs) and from Costing (the end of day's payments
// and the safe's expense vouchers), each once: a POS paid-out Costing took in keeps the POS's id.
public sealed record LiveExpense(Guid Id, DateTime? AtUtc, string Time, string Description, string Category, decimal Amount, string RecordedBy,
    string Source, bool IsCash);

public sealed record LiveExpenseCategory(string Category, int Count, decimal Amount);

public sealed record LiveItemCost(
    string ItemCode, string ItemName, string? ItemNameAr, string? SizeName, string CategoryName, int QtySold, decimal NetRevenue, decimal SharePercent,
    bool HasRecipe, decimal? EstimatedCost, decimal? EstimatedMargin, decimal? FoodCostPercent);

public sealed record LiveKpis(
    decimal GrandTotal, decimal NetSales, int OrdersCount, decimal AverageCheck, int OpenChecksCount, decimal OpenChecksTotal, decimal Vat, decimal VatPercent,
    decimal Service, decimal ServicePercent, decimal TotalExpenses, decimal CashExpenses, decimal NetCashRemaining, decimal ExpectedCashInDrawer,
    decimal EstimatedCogs, decimal EstimatedGrossProfit, decimal? FoodCostPercent, decimal FoodCostTargetPercent, decimal CostedRevenueShare,
    decimal? GrandTotalVsYesterday, decimal? GrandTotalVsLastWeek, decimal? NetSalesVsYesterday);

// The day's money from the first pound to what is left: gross (before voids) → voids, discounts and
// net sales; net + service + VAT → collected; collected → cash, card, wallet, the apps, credit (staff
// meals); cash → the day's cash expenses → the net cash left.
public sealed record LiveFlow(
    decimal Gross, decimal Voids, decimal Discounts, decimal NetSales, decimal Service, decimal Vat, decimal Collected, decimal Cash, decimal Card,
    decimal Wallet, decimal Aggregators, decimal Credit, decimal CashExpenses, decimal NetCash);

public sealed record LiveAlert(string Kind, string Severity, string En, string Ar);

public sealed record LiveSalesDashboard(
    LiveSalesStatus Status, DateOnly From, DateOnly To, bool IsLive, DateTime AsOfUtc, DateTime? SnapshotAtUtc, string? Message, string? Branch,
    LiveKpis? Kpis, LiveFlow? Flow, PosLiveDay? Pos, IReadOnlyList<LiveItemCost> Items, IReadOnlyList<LiveExpense> Expenses,
    IReadOnlyList<LiveExpenseCategory> ExpenseCategories, IReadOnlyList<LiveAlert> Alerts, IReadOnlyList<PosLiveDayFigures>? Days = null);

// The cost of a dish as Costing knows it, by the POS's code for it ("6101-17", or "7001").
public sealed record LiveRecipeCost(string ItemCode, decimal CostPerPortion);

// What is worked out from the POS's day and Costing's own: no database, no network (tested on its own).
public static class LiveSalesMath
{
    public static (LiveKpis Kpis, LiveFlow Flow, IReadOnlyList<LiveItemCost> Items, IReadOnlyList<LiveExpense> Expenses,
        IReadOnlyList<LiveExpenseCategory> Categories, IReadOnlyList<LiveAlert> Alerts) Build(
        PosLiveDay pos, IReadOnlyList<LiveExpense> costingExpenses, IReadOnlyCollection<Guid> costingPosIds, IReadOnlyList<LiveRecipeCost> recipes,
        decimal foodCostTargetPercent, DateTime nowUtc, Func<DateTime, string> localTime)
    {
        // Each expense once: the POS's paid-outs as the POS has them, Costing's own beside them, and a
        // POS paid-out Costing took in (the same id) left out of Costing's side.
        var posIds = pos.Cash.PaidOuts.Select(p => p.Id).ToHashSet();
        var expenses = pos.Cash.PaidOuts
            .Select(p => new LiveExpense(p.Id, p.AtUtc, p.Time, Describe(p), Category(p.Category), p.Amount, p.RecordedBy, p.FromDrawer ? "POS" : "POS (credit)",
                p.FromDrawer))
            .Concat(costingExpenses.Where(e => !posIds.Contains(e.Id)).Select(e => costingPosIds.Contains(e.Id) ? e with { Source = "POS" } : e))
            .OrderBy(e => e.AtUtc ?? DateTime.MaxValue).ThenBy(e => e.Description)
            .ToList();
        var categories = expenses.GroupBy(e => e.Category).Select(g => new LiveExpenseCategory(g.Key, g.Count(), Money(g.Sum(e => e.Amount))))
            .OrderByDescending(c => c.Amount).ToList();
        var cashExpenses = Money(expenses.Where(e => e.IsCash).Sum(e => e.Amount));
        var totalExpenses = Money(expenses.Sum(e => e.Amount));

        // The dishes' cost by their recipes: a dish with no recipe left out of the food cost (its share said).
        var costs = recipes.GroupBy(r => r.ItemCode, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.First().CostPerPortion, StringComparer.OrdinalIgnoreCase);
        var items = pos.Items.Select(i =>
        {
            if (!costs.TryGetValue(i.ItemCode, out var perPortion))
                return new LiveItemCost(i.ItemCode, i.ItemName, i.ItemNameAr, i.SizeName, i.CategoryName, i.QtySold, i.NetRevenue, i.SharePercent, false, null, null, null);
            var cost = Money(perPortion * i.QtySold);
            return new LiveItemCost(i.ItemCode, i.ItemName, i.ItemNameAr, i.SizeName, i.CategoryName, i.QtySold, i.NetRevenue, i.SharePercent, true, cost,
                Money(i.NetRevenue - cost), Percent(cost, i.NetRevenue));
        }).ToList();
        var costed = items.Where(i => i.HasRecipe).ToList();
        var cogs = Money(costed.Sum(i => i.EstimatedCost ?? 0));
        var costedRevenue = costed.Sum(i => i.NetRevenue);
        var itemsRevenue = items.Sum(i => i.NetRevenue);
        var foodCost = Percent(cogs, costedRevenue);

        var s = pos.Sales;
        var p = pos.Payments;
        var netCash = Money(p.Cash - cashExpenses);
        var kpis = new LiveKpis(
            s.GrandTotal, s.NetSales, s.OrdersCount, s.AverageCheck, pos.OpenChecksCount, pos.OpenChecksTotal, s.VatTotal, s.VatPercent, s.ServiceChargeTotal,
            s.ServicePercent, totalExpenses, cashExpenses, netCash, pos.Cash.ExpectedCashInDrawer, cogs, Money(s.NetSales - cogs), foodCost, foodCostTargetPercent,
            itemsRevenue == 0 ? 0 : Math.Round(costedRevenue / itemsRevenue * 100, 1), pos.Comparison?.GrandTotalVsYesterday, pos.Comparison?.GrandTotalVsLastWeek,
            pos.Comparison?.NetSalesVsYesterday);
        var flow = new LiveFlow(
            Money(s.GrossSales + s.VoidsTotal), s.VoidsTotal, s.DiscountsTotal, s.NetSales, s.ServiceChargeTotal, s.VatTotal, s.GrandTotal, p.Cash, p.Card, p.Wallet,
            p.AggregatorsTotal, p.StaffMeals, cashExpenses, netCash);

        var alerts = new List<LiveAlert>();
        var grossBeforeVoids = s.GrossSales + s.VoidsTotal;
        if (grossBeforeVoids > 0 && s.VoidsTotal / grossBeforeVoids * 100 is var voidRate and > 3)
            alerts.Add(new LiveAlert("voids", voidRate > 6 ? "critical" : "warning", $"Voids are {voidRate:0.#}% of sales ({s.VoidsCount} items).",
                $"الإلغاءات {voidRate:0.#}% من المبيعات."));
        if (s.GrossSales > 0 && s.DiscountsTotal / s.GrossSales * 100 is var discountRate and > 10)
            alerts.Add(new LiveAlert("discounts", discountRate > 20 ? "critical" : "warning", $"Discounts are {discountRate:0.#}% of gross sales.",
                $"الخصومات {discountRate:0.#}% من إجمالي المبيعات."));
        if (pos.OldestOpenCheckAtUtc is { } oldest && (nowUtc - oldest).TotalMinutes is var minutes and > 90)
            alerts.Add(new LiveAlert("open-check", minutes > 180 ? "critical" : "warning",
                $"A check has been open {(int)minutes / 60}h {(int)minutes % 60}m (since {localTime(oldest)}).", $"شيك مفتوح منذ {(int)minutes} دقيقة."));
        if (foodCost is { } fc && foodCostTargetPercent > 0 && fc > foodCostTargetPercent)
            alerts.Add(new LiveAlert("food-cost", fc > foodCostTargetPercent + 5 ? "critical" : "warning",
                $"Estimated food cost {fc:0.#}% is above the {foodCostTargetPercent:0.#}% target.", $"تكلفة الخامات {fc:0.#}% أعلى من الهدف."));
        if (s.NetSales > 0 && totalExpenses / s.NetSales * 100 is var expenseRate and > 15)
            alerts.Add(new LiveAlert("expenses", expenseRate > 30 ? "critical" : "warning", $"The day's expenses are {expenseRate:0.#}% of net sales.",
                $"مصروفات اليوم {expenseRate:0.#}% من صافي المبيعات."));
        return (kpis, flow, items, expenses, categories, alerts);
    }

    // Several days (Last 7 days) as one: their figures added, items, hours and paid-outs together.
    public static PosLiveDay Combine(IReadOnlyList<PosLiveDay> days)
    {
        if (days.Count == 1)
            return days[0];
        var last = days.OrderBy(d => d.BusinessDate).Last();
        static decimal Sum<T>(IEnumerable<T> all, Func<T, decimal> pick) => Money(all.Sum(pick));
        var sales = days.Select(d => d.Sales).ToList();
        var grand = Sum(sales, x => x.GrandTotal);
        var orders = sales.Sum(x => x.OrdersCount);
        PosLiveChannel Channel(Func<PosLiveChannels, PosLiveChannel> pick)
        {
            var total = Sum(days, d => pick(d.Channels).Total);
            return new PosLiveChannel(days.Sum(d => pick(d.Channels).Count), total, Percent(total, grand) ?? 0);
        }
        var items = days.SelectMany(d => d.Items).GroupBy(i => i.ItemCode)
            .Select(g => g.First() with { QtySold = g.Sum(i => i.QtySold), GrossRevenue = Money(g.Sum(i => i.GrossRevenue)), NetRevenue = Money(g.Sum(i => i.NetRevenue)) })
            .ToList();
        var itemsNet = items.Sum(i => i.NetRevenue);
        items = items.Select(i => i with { SharePercent = Percent(i.NetRevenue, itemsNet) ?? 0 }).OrderByDescending(i => i.NetRevenue).ToList();
        var categories = items.GroupBy(i => i.CategoryName)
            .Select(g => new PosLiveCategory(g.Key, g.Sum(i => i.QtySold), Money(g.Sum(i => i.NetRevenue)), Percent(g.Sum(i => i.NetRevenue), itemsNet) ?? 0))
            .OrderByDescending(c => c.NetRevenue).ToList();
        var platforms = days.SelectMany(d => d.Payments.Aggregators).GroupBy(a => a.Platform)
            .Select(g => new PosLivePlatform(g.Key, g.Sum(a => a.Orders), Money(g.Sum(a => a.Total)), g.First().CommissionPercent, Money(g.Sum(a => a.Commission)),
                Money(g.Sum(a => a.Net))))
            .OrderByDescending(a => a.Total).ToList();
        var pay = days.Select(d => d.Payments).ToList();
        var cash = days.Select(d => d.Cash).ToList();
        return new PosLiveDay(
            last.BusinessDate, last.AsOfUtc, last.IsLive, last.OpenShiftsCount, last.OpenChecksCount, last.OpenChecksTotal,
            new PosLiveSales(Sum(sales, x => x.GrossSales), Sum(sales, x => x.DiscountsTotal), Sum(sales, x => x.VoidsTotal), sales.Sum(x => x.VoidsCount),
                Sum(sales, x => x.NetSales), Sum(sales, x => x.ServiceChargeTotal), Sum(sales, x => x.VatTotal), grand, orders, sales.Sum(x => x.GuestsCount),
                orders == 0 ? 0 : Money(grand / orders), last.Sales.ServicePercent, last.Sales.VatPercent),
            new PosLivePayments(Sum(pay, x => x.Cash), Sum(pay, x => x.Card), Sum(pay, x => x.Wallet), Sum(pay, x => x.StaffMeals), Sum(pay, x => x.AggregatorsTotal),
                platforms, Sum(pay, x => x.CreditInvoices), Sum(pay, x => x.Other)),
            new PosLiveChannels(Channel(c => c.DineIn), Channel(c => c.Takeaway), Channel(c => c.Delivery), Channel(c => c.Aggregators)),
            items, categories,
            Enumerable.Range(0, 24).Select(h => new PosLiveHour(h, days.Sum(d => d.Hourly.FirstOrDefault(x => x.Hour == h)?.OrdersCount ?? 0),
                Sum(days, d => d.Hourly.FirstOrDefault(x => x.Hour == h)?.NetSales ?? 0), Sum(days, d => d.Hourly.FirstOrDefault(x => x.Hour == h)?.GrandTotal ?? 0))).ToList(),
            new PosLiveCash(cash.SelectMany(c => c.PaidOuts).ToList(), Sum(cash, x => x.StaffAdvances), Sum(cash, x => x.CashRefunds), Sum(cash, x => x.TotalPosExpenses),
                Sum(cash, x => x.OpeningFloat), Sum(cash, x => x.CashSales), Sum(cash, x => x.ExpectedCashInDrawer)),
            null, null, last.OldestOpenCheckAtUtc, CombineDiscounts(days));
    }

    // Each discount once over the days, its counts and amounts added, the largest first.
    public static IReadOnlyList<PosLiveDiscount> CombineDiscounts(IEnumerable<PosLiveDay> days) =>
        days.SelectMany(d => d.Discounts ?? [])
            .GroupBy(d => (d.RuleId, Name: d.Name.Trim().ToUpperInvariant(), d.Kind))
            .Select(g => g.First() with { Count = g.Sum(d => d.Count), Amount = Money(g.Sum(d => d.Amount)) })
            .OrderByDescending(d => d.Amount).ToList();

    private static string Describe(PosLivePaidOut p) =>
        p.StaffName is { } staff ? $"{p.Description} · {staff}" : p.SupplierName is { } supplier ? $"{p.Description} · {supplier}" : p.Description;

    private static string Category(string kind) => kind switch
    {
        "Expense" => "Expense · مصروف",
        "StaffAdvance" => "Staff advance · سلفة",
        "Driver" => "Driver · سائق",
        "SupplierPayment" => "Supplier payment · دفعة مورد",
        "CreditInvoice" => "Credit invoice · فاتورة آجل",
        _ => kind,
    };

    private static decimal? Percent(decimal part, decimal whole) => whole == 0 ? null : Math.Round(part / whole * 100, 1, MidpointRounding.AwayFromZero);

    private static decimal Money(decimal value) => Math.Round(value, 2, MidpointRounding.AwayFromZero);
}

// Reads the branch's day live from its POS (server to server: the key never reaches a browser),
// with Costing's own expenses and recipe costs; the last snapshot kept for when the POS cannot be
// reached (an amber banner, never a broken page).
public sealed class LiveSalesService(
    CostingDbContext db, CostingService costing, IPosLinkStore links, IHrKeyProtector protector, IHttpClientFactory http, IBusinessCalendar clock,
    ICurrentBranch current)
{
    public const string ClientName = "pos-live";
    public const int MaxDays = 31;

    private static readonly ConcurrentDictionary<(Guid Branch, DateOnly From, DateOnly To), (LiveSalesDashboard Dashboard, DateTime AtUtc)> Snapshots = new();

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
    };

    public async Task<LiveSalesDashboard> GetAsync(DateOnly? from, DateOnly? to, bool compare, CancellationToken cancellationToken)
    {
        var now = DateTime.UtcNow;
        var today = clock.BusinessDateOf(now);
        var start = from ?? today;
        var end = to ?? start;
        if (end < start || end.DayNumber - start.DayNumber >= MaxDays)
            throw new Costing.Domain.Common.DomainException($"Choose up to {MaxDays} days. · حتى {MaxDays} يوماً.");
        var branchId = await current.BranchIdAsync(cancellationToken);
        var branch = await current.ScopeAsync(cancellationToken) is { } scope
            ? (await db.Set<Costing.Domain.Company.Branch>().AsNoTracking().SingleOrDefaultAsync(b => b.Id == scope, cancellationToken))?.Name
            : null;
        var link = await links.GetAsync(cancellationToken);
        var isLive = start <= today && today <= end;

        if (!link.HasLive || protector.Unprotect(link.LiveKeyProtected!) is not { } key)
            return Empty(LiveSalesStatus.NotLinked, start, end, isLive, now, branch,
                link.HasLive
                    ? "The POS's live key can no longer be read here: paste it again on Settings → POS integration. · أعد لصق المفتاح."
                    : "Link the POS's live summary on Settings → POS integration (its address and POS_LIVE_SUMMARY_API_KEY). · اربط نقطة البيع.");

        var cacheKey = (branchId, start, end);
        List<PosLiveDay> days;
        try
        {
            days = [];
            for (var day = start; day <= end; day = day.AddDays(1))
                days.Add(await ReadAsync(link.LiveUrl!, key, day, compare && start == end, cancellationToken));
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException or LiveSummaryRefusedException
                                       && !cancellationToken.IsCancellationRequested)
        {
            var why = ex is LiveSummaryRefusedException refused ? refused.Message : "The POS cannot be reached.";
            if (Snapshots.TryGetValue(cacheKey, out var kept))
                return kept.Dashboard with
                {
                    Status = LiveSalesStatus.Cached, AsOfUtc = now, SnapshotAtUtc = kept.AtUtc,
                    Message = $"{why} Showing the last snapshot, from {clock.ToLocal(kept.AtUtc):HH:mm:ss}. · عرض آخر نسخة محفوظة.",
                };
            return Empty(LiveSalesStatus.Unreachable, start, end, isLive, now, branch, $"{why} · تعذر الاتصال بنقطة البيع.");
        }

        var pos = LiveSalesMath.Combine(days);
        var (costingExpenses, costingPosIds) = await CostingExpensesAsync(branchId, start, end, cancellationToken);
        var recipes = (await costing.GetMenuCostsAsync(cancellationToken)).Where(c => c.HasRecipe && c.CostPerPortion > 0)
            .Select(c => new LiveRecipeCost(c.ItemCode, c.CostPerPortion)).ToList();
        var target = (await costing.GetSettingsAsync(cancellationToken)).FoodCostTargetPercent;
        var (kpis, flow, items, expenses, categories, alerts) =
            LiveSalesMath.Build(pos, costingExpenses, costingPosIds, recipes, target, now, utc => clock.ToLocal(utc).ToString("HH:mm"));
        var dashboard = new LiveSalesDashboard(
            LiveSalesStatus.Live, start, end, isLive, now, now, null, branch, kpis, flow, pos, items, expenses, categories, alerts,
            days.Count > 1 ? days.Select(d => new PosLiveDayFigures(d.BusinessDate, d.Sales.GrandTotal, d.Sales.NetSales, d.Sales.OrdersCount, d.Sales.AverageCheck)).ToList() : null);
        Snapshots[cacheKey] = (dashboard, now);
        return dashboard;
    }

    private async Task<PosLiveDay> ReadAsync(string url, string key, DateOnly date, bool compare, CancellationToken cancellationToken)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get,
            $"{url.TrimEnd('/')}/api/integrations/live-daily-summary?date={date:yyyy-MM-dd}{(compare ? "&compare=true" : "")}");
        request.Headers.Add("X-Api-Key", key);
        using var response = await http.CreateClient(ClientName).SendAsync(request, cancellationToken);
        if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
            throw new LiveSummaryRefusedException("The POS refused the key: check POS_LIVE_SUMMARY_API_KEY on both. · المفتاح مرفوض.");
        if (response.StatusCode == HttpStatusCode.NotFound)
            throw new LiveSummaryRefusedException("The POS does not serve the live summary yet: deploy its latest version. · حدّث نقطة البيع.");
        if (!response.IsSuccessStatusCode)
            throw new HttpRequestException($"The POS answered {(int)response.StatusCode}.");
        return await response.Content.ReadFromJsonAsync<PosLiveDay>(Json, cancellationToken)
            ?? throw new JsonException("The POS sent no summary.");
    }

    // Costing's own expenses of those days in this branch: the end of day's payments (a POS paid-out
    // taken in keeps the POS's id) and the safe's expense vouchers, never a voided or reversed one.
    private async Task<(IReadOnlyList<LiveExpense> Expenses, IReadOnlyCollection<Guid> FromPos)> CostingExpensesAsync(
        Guid branchId, DateOnly from, DateOnly to, CancellationToken cancellationToken)
    {
        var reports = await db.EndOfDayReports.AsNoTracking().Include(d => d.Payouts)
            .Where(d => d.BranchId == branchId && d.Date >= from && d.Date <= to).ToListAsync(cancellationToken);
        var payouts = reports.SelectMany(r => r.Payouts).ToList();
        var supplierIds = payouts.Where(p => p.SupplierId is not null).Select(p => p.SupplierId!.Value).ToList();
        var employeeIds = payouts.Where(p => p.EmployeeId is not null).Select(p => p.EmployeeId!.Value).ToList();
        var suppliers = await db.Suppliers.AsNoTracking().Where(s => supplierIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Name, cancellationToken);
        var staff = await db.Staff.AsNoTracking().Where(s => employeeIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Name, cancellationToken);
        var expenses = payouts.Select(p =>
        {
            var payee = p.SupplierId is { } s ? suppliers.GetValueOrDefault(s) : p.EmployeeId is { } e ? staff.GetValueOrDefault(e) : null;
            var what = p.Kind == EndOfDayPayoutKind.SupplierPayment ? "Supplier payment · دفعة مورد" : "Staff advance · سلفة";
            var said = string.Join(" · ", new[] { p.Note, payee }.Where(x => !string.IsNullOrWhiteSpace(x)));
            var report = reports.First(r => r.Id == p.ReportId);
            return new LiveExpense(p.Id, p.AddedAtUtc, clock.ToLocal(p.AddedAtUtc).ToString("HH:mm"), said.Length > 0 ? said : what, what, p.Amount,
                report.SubmittedBy ?? report.CreatedBy, p.FromPos ? "POS" : "Costing (end of day)", true);
        }).ToList();

        var vouchers = await db.SafeTransactions.AsNoTracking()
            .Where(t => t.Kind == SafeTransactionKind.ExpenseVoucher && t.ReversalOf == null && t.VoidedAtUtc == null && t.BranchId == branchId
                && t.BusinessDate >= from && t.BusinessDate <= to)
            .ToListAsync(cancellationToken);
        var itemIds = vouchers.Where(v => v.ExpenseItemId is not null).Select(v => v.ExpenseItemId!.Value).ToList();
        var expenseItems = await db.ExpenseItems.AsNoTracking().Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, cancellationToken);
        var categories = await db.PurchaseCategories.AsNoTracking().ToDictionaryAsync(c => c.Id, c => c.Name, cancellationToken);
        expenses.AddRange(vouchers.Select(v =>
        {
            var item = v.ExpenseItemId is { } id ? expenseItems.GetValueOrDefault(id) : null;
            var name = item?.Name ?? "Expense";
            var description = string.IsNullOrWhiteSpace(v.Notes) ? name : $"{name} · {v.Notes}";
            var category = item is null ? "Expense · مصروف" : categories.GetValueOrDefault(item.CategoryId) ?? "Expense · مصروف";
            return new LiveExpense(v.Id, v.RecordedAtUtc, clock.ToLocal(v.RecordedAtUtc).ToString("HH:mm"), description, category, Math.Abs(v.Amount), v.RecordedBy,
                "Costing (voucher)", true);
        }));
        return (expenses, payouts.Where(p => p.FromPos).Select(p => p.Id).ToHashSet());
    }

    private static LiveSalesDashboard Empty(LiveSalesStatus status, DateOnly from, DateOnly to, bool isLive, DateTime now, string? branch, string message) =>
        new(status, from, to, isLive, now, null, message, branch, null, null, null, [], [], [], []);
}

public sealed class LiveSummaryRefusedException(string message) : Exception(message);
