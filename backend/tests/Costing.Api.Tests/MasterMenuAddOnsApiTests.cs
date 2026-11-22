using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;

namespace Costing.Api.Tests;

// Costing as the master menu: an add-on with its own recipe attached to an item (Plain Kumpir with
// Kumpir-Beef Kofta), how its add-ons are chosen and where each is sold, all in the menu the POS
// and the delivery app read (the delivery app by COSTING_MENU_API_KEY) by the same codes; and an
// item sold with the add-on on a Z report costed by both recipes.
public class MasterMenuAddOnsApiTests
{
    private const string MenuKey = "test-costing-menu-key-0123456789-abcdef";

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    private static async Task<JsonElement> Json(HttpResponseMessage response)
    {
        Assert.True(response.IsSuccessStatusCode, $"{(int)response.StatusCode}: {await response.Content.ReadAsStringAsync(Cancel)}");
        return await response.Content.ReadFromJsonAsync<JsonElement>(Cancel);
    }

    [Fact]
    public async Task An_add_on_with_its_recipe_is_attached_exported_by_code_and_costed_with_the_item_it_is_sold_on()
    {
        await using var api = await TestApi.StartAsync(new Dictionary<string, string> { ["COSTING_MENU_API_KEY"] = MenuKey });
        var manager = await api.ManagerAsync();
        var today = DateOnly.Parse((await Json(await manager.GetAsync("/api/financials/today", Cancel))).GetProperty("today").GetString()!, CultureInfo.InvariantCulture);

        // The menu: Kumpir, its add-ons (one off the delivery app, one no longer sold), Plain Kumpir with two of them.
        await Json(await manager.PostAsJsonAsync("/api/menu/categories", new { name = "Kumpir", nameAr = "كومبير" }, Cancel));
        var kofta = (await Json(await manager.PostAsJsonAsync("/api/menu/add-ons", new { name = "Kumpir-Beef Kofta", nameAr = "كفتة", price = 55 }, Cancel)))
            .GetProperty("id").GetInt32();
        var cheese = (await Json(await manager.PostAsJsonAsync("/api/menu/add-ons",
            new { name = "Kumpir-Cheese Mix", price = 60, availableInDelivery = false }, Cancel))).GetProperty("id").GetInt32();
        var old = (await Json(await manager.PostAsJsonAsync("/api/menu/add-ons", new { name = "Old Sauce", price = 5 }, Cancel))).GetProperty("id").GetInt32();
        await Json(await manager.DeleteAsync($"/api/menu/add-ons/{old}", Cancel));
        var plain = await Json(await manager.PostAsJsonAsync("/api/menu/items", new
        {
            number = 155, name = "Plain Kumpir", category = "Kumpir", price = 100, isPriceBasedOnAddons = false, sizes = Array.Empty<object>(),
            addOnIds = new[] { cheese, kofta }, addOnsSingleChoice = false, addOnsRequired = false, availableInPos = true, availableInDelivery = true,
        }, Cancel));
        Assert.Equal([cheese, kofta], plain.GetProperty("addOnIds").EnumerateArray().Select(i => i.GetInt32()));

        // Their recipes, the add-on's its own: potato 20 for the kumpir, beef 30 for the kofta.
        var kitchen = Guid.NewGuid();
        await Json(await manager.PutAsJsonAsync($"/api/inventory/recipe-categories/{kitchen}", new { name = "Kumpir" }, Cancel));
        async Task<Guid> Material(string name, decimal cost) => (await Json(await manager.PostAsJsonAsync("/api/inventory/raw-materials", new
        {
            name, unit = "Piece", purchaseUnit = "piece", purchaseUnitSize = 1, costPerPurchaseUnit = cost,
        }, Cancel))).GetProperty("id").GetGuid();
        var potato = await Material("Baked potato", 20);
        var beef = await Material("Beef kofta portion", 30);
        await Json(await manager.PostAsJsonAsync("/api/inventory/recipes", new
        {
            targetKind = "MenuItem", catalogItemId = 155, portions = 1, recipeCategoryId = kitchen, ingredients = new[] { new { rawMaterialId = potato, quantity = 1 } },
        }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/inventory/recipes", new
        {
            targetKind = "AddOn", catalogItemId = kofta, portions = 1, recipeCategoryId = kitchen, ingredients = new[] { new { rawMaterialId = beef, quantity = 1 } },
        }, Cancel));

        // The delivery app's door: its key only.
        using var stranger = api.Anonymous();
        Assert.Equal(HttpStatusCode.Unauthorized, (await stranger.GetAsync("/api/integrations/menu", Cancel)).StatusCode);
        using var delivery = api.Anonymous();
        delivery.DefaultRequestHeaders.Add("X-Api-Key", MenuKey);
        Assert.Equal(HttpStatusCode.OK, (await delivery.GetAsync("/api/integrations/menu/ping", Cancel)).StatusCode);
        var menu = await Json(await delivery.GetAsync("/api/integrations/menu", Cancel));

        // Categories by code; the item with its add-ons in the order offered; the add-ons their own list.
        var category = menu.GetProperty("categories").EnumerateArray().Single(c => c.GetProperty("name").GetString() == "Kumpir");
        Assert.StartsWith("C", category.GetProperty("code").GetString());
        var item = menu.GetProperty("items").EnumerateArray().Single(i => i.GetProperty("code").GetInt32() == 155);
        Assert.Equal([$"A{cheese}", $"A{kofta}"], item.GetProperty("addOnCodes").EnumerateArray().Select(c => c.GetString()));
        Assert.Equal((category.GetProperty("code").GetString(), true, true, false, false),
            (item.GetProperty("categoryCode").GetString(), item.GetProperty("availableInPos").GetBoolean(), item.GetProperty("availableInDelivery").GetBoolean(),
                item.GetProperty("addOnsRequired").GetBoolean(), item.GetProperty("addOnsSingleChoice").GetBoolean()));
        Assert.True(item.GetProperty("hasRecipe").GetBoolean());
        var addOns = menu.GetProperty("addOns").EnumerateArray().ToDictionary(a => a.GetProperty("code").GetString()!);
        Assert.DoesNotContain(menu.GetProperty("items").EnumerateArray(), i => i.GetProperty("name").GetString() == "Kumpir-Beef Kofta");
        Assert.Equal((55m, true, "كفتة"), (addOns[$"A{kofta}"].GetProperty("price").GetDecimal(), addOns[$"A{kofta}"].GetProperty("hasRecipe").GetBoolean(),
            addOns[$"A{kofta}"].GetProperty("nameAr").GetString()));
        Assert.False(addOns[$"A{cheese}"].GetProperty("availableInDelivery").GetBoolean());
        Assert.Contains($"A{old}", menu.GetProperty("discontinuedAddOnCodes").EnumerateArray().Select(c => c.GetString()));

        // The POS sells two Plain Kumpir with the kofta (an unknown add-on code refused, nothing recorded).
        var key = (await Json(await manager.PostAsync("/api/settings/pos-integration/key", null, Cancel))).GetProperty("key").GetString()!;
        using var pos = api.Anonymous();
        pos.DefaultRequestHeaders.Add("X-Api-Key", key);
        var refused = await pos.PostAsJsonAsync("/api/integrations/pos/z-report", new
        {
            zReportId = Guid.NewGuid(), date = today.ToString("yyyy-MM-dd"), shiftNumber = 1,
            takings = new { totalCash = 310m, totalCard = 0m, totalTax = 0m, voidsAmount = 0m, voidReasons = Array.Empty<object>() },
            soldItems = new[] { new { itemCode = "155", quantitySold = 2, addOns = new[] { "A999" } } },
        }, Cancel);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, refused.StatusCode);
        var report = await Json(await pos.PostAsJsonAsync("/api/integrations/pos/z-report", new
        {
            zReportId = Guid.NewGuid(), date = today.ToString("yyyy-MM-dd"), shiftNumber = 1,
            takings = new { totalCash = 310m, totalCard = 0m, totalTax = 0m, voidsAmount = 0m, voidReasons = Array.Empty<object>() },
            soldItems = new[] { new { itemCode = "155", quantitySold = 2, addOns = new[] { $"A{kofta}" } } },
        }, Cancel));
        Assert.Equal("Recorded", report.GetProperty("outcome").GetString());
        // Both recipes taken from stock: the potato for each kumpir, and the beef for each kofta on it.
        Assert.Equal((-2m, -2m), (
            await api.Db(db => db.StockMovements.Where(m => m.RawMaterialId == potato).SumAsync(m => m.Quantity, Cancel)),
            await api.Db(db => db.StockMovements.Where(m => m.RawMaterialId == beef).SumAsync(m => m.Quantity, Cancel))));
    }

    [Fact]
    public async Task The_menu_door_is_shut_without_COSTING_MENU_API_KEY()
    {
        await using var api = await TestApi.StartAsync();
        using var client = api.Anonymous();
        client.DefaultRequestHeaders.Add("X-Api-Key", MenuKey);
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.GetAsync("/api/integrations/menu", Cancel)).StatusCode);
    }
}
