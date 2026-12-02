using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using Microsoft.Extensions.DependencyInjection;
using Costing.Infrastructure.Reports;

namespace Costing.Api.Tests;

// Reports → Live daily sales: the branch's POS linked (its address and key, the key kept encrypted
// and never shown again), its day read live server to server, the last snapshot shown with an amber
// status when the POS cannot be reached, and a refused key said plainly.
public class LiveSalesApiTests
{
    private const string Key = "pos-live-key-0123456789abcdef";

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    // The POS's live summary, for its key, while it is up.
    private sealed class Pos : HttpMessageHandler
    {
        public volatile bool Down;
        public int Calls;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Calls);
            if (Down)
                throw new HttpRequestException("The POS cannot be reached.");
            if (request.RequestUri!.AbsolutePath != "/api/integrations/live-daily-summary")
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));
            if (request.Headers.GetValues("X-Api-Key").Single() != Key)
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.Unauthorized));
            var query = System.Web.HttpUtility.ParseQueryString(request.RequestUri.Query);
            var day = LiveSalesMathDay(DateOnly.Parse(query["date"]!));
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(JsonSerializer.Serialize(day, Web), Encoding.UTF8, "application/json"),
            });
        }

        protected override void Dispose(bool disposing)
        {
        }
    }

    // A day at the till: 1,094.40 charged, 900 net, 500 in cash; ice (50) out of the drawer, vegetables
    // (300) on credit.
    private static readonly Guid OwnerRule = Guid.NewGuid();

    private static PosLiveDay LiveSalesMathDay(DateOnly date) => new(
        date, DateTime.UtcNow, true, 1, 2, 230, new PosLiveSales(940, 40, 60, 3, 900, 60, 134.40m, 1094.40m, 8, 14, 136.80m, 12, 14),
        new PosLivePayments(500, 300, 0, 44.40m, 250, [new PosLivePlatform("Talabat", 2, 250, 20, 50, 200)], 300, 44.40m),
        new PosLiveChannels(new(4, 600, 54.8m), new(2, 244.40m, 22.3m), new(0, 0, 0), new(2, 250, 22.8m)),
        [
            new PosLiveItem(Guid.NewGuid(), 7001, "7001", "Burger", "برجر", null, "Food", 6, 600, 580, 64.4m),
            new PosLiveItem(Guid.NewGuid(), 6101, "6101-17", "Pizza", "بيتزا", "Large", "Food", 2, 300, 280, 31.1m),
            new PosLiveItem(Guid.NewGuid(), 9003, "9003", "Cola", "كولا", null, "Drinks", 2, 40, 40, 4.4m),
        ],
        [new PosLiveCategory("Food", 8, 860, 95.6m), new PosLiveCategory("Drinks", 2, 40, 4.4m)],
        Enumerable.Range(0, 24).Select(h => new PosLiveHour(h, h == 13 ? 8 : 0, h == 13 ? 900 : 0, h == 13 ? 1094.40m : 0)).ToList(),
        new PosLiveCash(
        [
            new PosLivePaidOut(Guid.NewGuid(), DateTime.UtcNow, "13:05", "Ice", "Expense", 50, "Mona", null, null, true, 1),
            new PosLivePaidOut(Guid.NewGuid(), DateTime.UtcNow, "14:10", "Vegetables", "CreditInvoice", 300, "Mona", null, "Nile Farms", false, 1),
        ], 0, 0, 50, 500, 500, 950),
        Discounts: [new PosLiveDiscount(OwnerRule, "Owner", "أونر", "Rule", 1, 30), new PosLiveDiscount(null, "Hospitality", null, "Manual", 1, 10)]);

    private static async Task<JsonElement> Json(HttpResponseMessage response)
    {
        Assert.True(response.IsSuccessStatusCode, $"{(int)response.StatusCode}: {await response.Content.ReadAsStringAsync(Cancel)}");
        return await response.Content.ReadFromJsonAsync<JsonElement>(Cancel);
    }

    [Fact]
    public async Task The_branchs_day_is_read_live_from_its_POS_and_the_last_snapshot_kept_for_when_it_cannot_be_reached()
    {
        var pos = new Pos();
        await using var api = await TestApi.StartAsync(services: s => s.AddHttpClient(LiveSalesService.ClientName).ConfigurePrimaryHttpMessageHandler(() => pos));
        var boss = await api.ManagerAsync();

        // Not linked yet: said, nothing broken.
        var none = await Json(await boss.GetAsync("/api/reports/live-daily", Cancel));
        Assert.Equal("NotLinked", none.GetProperty("status").GetString());

        // Linked: the address and the key; the key never shown again, only its last characters.
        var link = await Json(await boss.PutAsJsonAsync("/api/settings/pos-integration/live", new { url = "http://pos.test/", key = Key }, Cancel));
        Assert.Equal(("http://pos.test", true, "456789abcdef"), (link.GetProperty("liveUrl").GetString(), link.GetProperty("hasLiveKey").GetBoolean(),
            link.GetProperty("liveKeyHint").GetString()));
        Assert.DoesNotContain(Key, await (await boss.GetAsync("/api/settings/pos-integration", Cancel)).Content.ReadAsStringAsync(Cancel));

        var live = await Json(await boss.GetAsync("/api/reports/live-daily?compare=true", Cancel));
        Assert.Equal("Live", live.GetProperty("status").GetString());
        // The POS's discounts, by name: its named ones (POS → Discounts) and its cashiers' own.
        var discounts = live.GetProperty("pos").GetProperty("discounts").EnumerateArray()
            .Select(d => (d.GetProperty("name").GetString(), d.GetProperty("kind").GetString(), d.GetProperty("count").GetInt32(), d.GetProperty("amount").GetDecimal())).ToList();
        Assert.Equal([("Owner", "Rule", 1, 30m), ("Hospitality", "Manual", 1, 10m)], discounts);
        var kpis = live.GetProperty("kpis");
        Assert.Equal((1094.40m, 900m, 134.40m, 60m), (kpis.GetProperty("grandTotal").GetDecimal(), kpis.GetProperty("netSales").GetDecimal(),
            kpis.GetProperty("vat").GetDecimal(), kpis.GetProperty("service").GetDecimal()));
        // The POS's ice out of the cash, its credit invoice not: 350 of expenses, 50 in cash.
        Assert.Equal((350m, 50m, 450m), (kpis.GetProperty("totalExpenses").GetDecimal(), kpis.GetProperty("cashExpenses").GetDecimal(),
            kpis.GetProperty("netCashRemaining").GetDecimal()));
        var flow = live.GetProperty("flow");
        Assert.Equal(flow.GetProperty("collected").GetDecimal(),
            flow.GetProperty("netSales").GetDecimal() + flow.GetProperty("service").GetDecimal() + flow.GetProperty("vat").GetDecimal());
        Assert.Equal(2, live.GetProperty("expenses").GetArrayLength());
        Assert.Equal(3, live.GetProperty("items").GetArrayLength());

        // Seven days at once: seven reads, one sum.
        var calls = pos.Calls;
        var week = await Json(await boss.GetAsync("/api/reports/live-daily?from=2026-11-14&to=2026-11-20", Cancel));
        Assert.Equal((7, 7), (pos.Calls - calls, week.GetProperty("days").GetArrayLength()));
        Assert.Equal(7 * 1094.40m, week.GetProperty("kpis").GetProperty("grandTotal").GetDecimal());

        // The POS out of reach: the last snapshot, said so, never an error.
        pos.Down = true;
        var kept = await Json(await boss.GetAsync("/api/reports/live-daily?compare=true", Cancel));
        Assert.Equal("Cached", kept.GetProperty("status").GetString());
        Assert.Equal(1094.40m, kept.GetProperty("kpis").GetProperty("grandTotal").GetDecimal());
        Assert.Contains("last snapshot", kept.GetProperty("message").GetString());

        // A wrong key, with nothing kept for that day: said plainly.
        pos.Down = false;
        await Json(await boss.PutAsJsonAsync("/api/settings/pos-integration/live", new { url = "http://pos.test", key = "not-the-key" }, Cancel));
        var refused = await Json(await boss.GetAsync("/api/reports/live-daily?from=2026-10-01", Cancel));
        Assert.Equal("Unreachable", refused.GetProperty("status").GetString());
        Assert.Contains("refused the key", refused.GetProperty("message").GetString());
    }
}
