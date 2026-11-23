using System.Globalization;
using System.Net.Http.Json;
using System.Text.Json;

namespace Costing.Api.Tests;

// The long lists a page at a time, never whole: the raw materials' directory (each category with its
// count and stock value), a category's page, a search across them all (Arabic letter forms aside) and
// every id it finds; the menu's items by category, search and the deleted ones, 25 a page; the recipe
// cards without their lines for a list; and the invoices of a period only.
public class ListPagingApiTests
{
    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    private static string Iso(DateOnly day) => day.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static async Task<JsonElement> Json(HttpResponseMessage response)
    {
        Assert.True(response.IsSuccessStatusCode, $"{(int)response.StatusCode}: {await response.Content.ReadAsStringAsync(Cancel)}");
        return await response.Content.ReadFromJsonAsync<JsonElement>(Cancel);
    }

    private static IEnumerable<string> Names(JsonElement page) => page.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("name").GetString()!);

    [Fact]
    public async Task Raw_materials_open_on_their_categories_then_come_a_category_or_a_search_a_page_at_a_time()
    {
        await using var api = await TestApi.StartAsync();
        var manager = await api.ManagerAsync();
        var (dry, barista) = (Guid.NewGuid(), Guid.NewGuid());
        await Json(await manager.PutAsJsonAsync($"/api/inventory/purchase-categories/{dry}", new { name = "جاف" }, Cancel));
        await Json(await manager.PutAsJsonAsync($"/api/inventory/purchase-categories/{barista}", new { name = "Barista" }, Cancel));
        for (var i = 1; i <= 27; i++)
            await Json(await manager.PostAsJsonAsync("/api/inventory/raw-materials", new
            {
                name = $"Rice {i:00}", unit = "Gram", categoryId = dry, purchaseUnit = "kg", purchaseUnitSize = 1000, code = $"DRY-{i:00}",
            }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/inventory/raw-materials", new
        {
            name = "Espresso beans", unit = "Gram", categoryId = barista, purchaseUnit = "kg", purchaseUnitSize = 1000,
        }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/inventory/raw-materials", new
        {
            name = "Milk · حليب", unit = "Millilitre", categoryId = barista, purchaseUnit = "litre", purchaseUnitSize = 1000,
        }, Cancel));

        // The directory: each category with how many materials, none of the rows.
        var directory = await Json(await manager.GetAsync("/api/costing/materials/directory", Cancel));
        Assert.Equal(29, directory.GetProperty("total").GetInt32());
        var counts = directory.GetProperty("categories").EnumerateArray().ToDictionary(c => c.GetProperty("id").GetGuid(), c => c.GetProperty("count").GetInt32());
        Assert.Equal((27, 2), (counts[dry], counts[barista]));

        // A category, 25 a page, by name; then its last page.
        var first = await Json(await manager.GetAsync($"/api/costing/materials/page?categoryId={dry}&pageSize=25", Cancel));
        Assert.Equal((27, 1, 25), (first.GetProperty("total").GetInt32(), first.GetProperty("page").GetInt32(), first.GetProperty("items").GetArrayLength()));
        Assert.Equal("Rice 01", Names(first).First());
        var last = await Json(await manager.GetAsync($"/api/costing/materials/page?categoryId={dry}&page=2&pageSize=25", Cancel));
        Assert.Equal(["Rice 26", "Rice 27"], Names(last));
        // Past the last page: the last one.
        Assert.Equal(2, (await Json(await manager.GetAsync($"/api/costing/materials/page?categoryId={dry}&page=9", Cancel))).GetProperty("page").GetInt32());
        // Sorted the other way.
        Assert.Equal("Rice 27", Names(await Json(await manager.GetAsync($"/api/costing/materials/page?categoryId={dry}&sort=name&descending=true", Cancel))).First());

        // A search across every category, by name, Arabic name or code; the unit filter inside it, with its counts.
        Assert.Equal(["Milk · حليب"], Names(await Json(await manager.GetAsync("/api/costing/materials/page?search=حليب", Cancel))));
        Assert.Equal(["Rice 07"], Names(await Json(await manager.GetAsync("/api/costing/materials/page?search=dry-07", Cancel))));
        var baristaPage = await Json(await manager.GetAsync($"/api/costing/materials/page?categoryId={barista}&unit=Millilitre", Cancel));
        Assert.Equal(["Milk · حليب"], Names(baristaPage));
        Assert.Equal((1, 1), (baristaPage.GetProperty("units").GetProperty("Gram").GetInt32(), baristaPage.GetProperty("units").GetProperty("Millilitre").GetInt32()));

        // Every id a filter finds, its pages aside.
        Assert.Equal(27, (await Json(await manager.GetAsync($"/api/costing/materials/ids?categoryId={dry}", Cancel))).GetArrayLength());
    }

    [Fact]
    public async Task The_menu_pages_its_items_by_category_search_and_the_deleted_ones_and_the_recipes_list_without_their_lines()
    {
        await using var api = await TestApi.StartAsync();
        var manager = await api.ManagerAsync();
        await Json(await manager.PostAsJsonAsync("/api/menu/categories", new { name = "Pizza" }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/menu/categories", new { name = "Drinks" }, Cancel));
        for (var i = 1; i <= 26; i++)
            await Json(await manager.PostAsJsonAsync("/api/menu/items", new
            {
                number = 1000 + i, name = $"Pizza {i:00}", category = "Pizza", price = 100 + i, isPriceBasedOnAddons = false, sizes = Array.Empty<object>(),
                addOnIds = Array.Empty<int>(),
            }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/menu/items", new
        {
            number = 2001, name = "Lemonade", nameAr = "ليمونادة", category = "Drinks", price = 30, isPriceBasedOnAddons = false, sizes = Array.Empty<object>(),
            addOnIds = Array.Empty<int>(),
        }, Cancel));
        await Json(await manager.DeleteAsync("/api/menu/items/1026", Cancel));

        // The menu without its items: the categories with their counts.
        var summary = await Json(await manager.GetAsync("/api/menu?items=false", Cancel));
        Assert.Equal(0, summary.GetProperty("items").GetArrayLength());
        Assert.Equal(25, summary.GetProperty("categories").EnumerateArray().Single(c => c.GetProperty("name").GetString() == "Pizza").GetProperty("items").GetInt32());

        // A category 25 a page, the deleted one left out but counted; then the deleted ones alone; a search across them all.
        var pizza = await Json(await manager.GetAsync("/api/menu/items?category=Pizza&pageSize=25", Cancel));
        Assert.Equal((25, 25, 1), (pizza.GetProperty("total").GetInt32(), pizza.GetProperty("items").GetArrayLength(), pizza.GetProperty("deleted").GetInt32()));
        Assert.Equal(["Pizza 26"], Names(await Json(await manager.GetAsync("/api/menu/items?deleted=true", Cancel))));
        Assert.Equal(["Lemonade"], Names(await Json(await manager.GetAsync("/api/menu/items?search=ليموناده", Cancel))));
        Assert.Equal("Pizza 25", Names(await Json(await manager.GetAsync("/api/menu/items?category=Pizza&sort=price&descending=true", Cancel))).First());

        // A recipe's card in a list: its figures, not its lines.
        var potato = (await Json(await manager.PostAsJsonAsync("/api/inventory/raw-materials", new
        {
            name = "Flour", unit = "Gram", purchaseUnit = "kg", purchaseUnitSize = 1000, costPerPurchaseUnit = 20,
        }, Cancel))).GetProperty("id").GetGuid();
        var kitchen = Guid.NewGuid();
        await Json(await manager.PutAsJsonAsync($"/api/inventory/recipe-categories/{kitchen}", new { name = "Pizza" }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/inventory/recipes", new
        {
            targetKind = "MenuItem", catalogItemId = 1001, portions = 1, recipeCategoryId = kitchen, ingredients = new[] { new { rawMaterialId = potato, quantity = 250 } },
        }, Cancel));
        var full = (await Json(await manager.GetAsync("/api/costing/recipes", Cancel))).EnumerateArray().Single();
        var listed = (await Json(await manager.GetAsync("/api/costing/recipes?summary=true", Cancel))).EnumerateArray().Single();
        Assert.Equal((1, 0), (full.GetProperty("lines").GetArrayLength(), listed.GetProperty("lines").GetArrayLength()));
        Assert.Equal(full.GetProperty("costPerPortion").GetDecimal(), listed.GetProperty("costPerPortion").GetDecimal());
        Assert.All((await Json(await manager.GetAsync("/api/costing/menu?summary=true", Cancel))).EnumerateArray(), c => Assert.Equal(0, c.GetProperty("lines").GetArrayLength()));
    }

    [Fact]
    public async Task The_invoices_list_reads_only_the_period_asked_for()
    {
        await using var api = await TestApi.StartAsync();
        var manager = await api.ManagerAsync();
        var today = DateOnly.Parse((await Json(await manager.GetAsync("/api/financials/today", Cancel))).GetProperty("today").GetString()!, CultureInfo.InvariantCulture);
        var nile = Guid.NewGuid();
        await Json(await manager.PutAsJsonAsync($"/api/inventory/suppliers/{nile}", new { name = "Nile Mills" }, Cancel));
        var flour = (await Json(await manager.PostAsJsonAsync("/api/inventory/raw-materials", new
        {
            name = "Flour", unit = "Gram", purchaseUnit = "kg", purchaseUnitSize = 1000,
        }, Cancel))).GetProperty("id").GetGuid();
        async Task<Guid> Posted(DateOnly day)
        {
            var id = Guid.NewGuid();
            await Json(await manager.PutAsJsonAsync($"/api/inventory/purchase-invoices/{id}", new
            {
                supplierId = nile, invoiceDate = Iso(day), paymentMethod = "Credit",
                lines = new[] { new { rawMaterialId = flour, enteredQuantity = 1, unitLabel = "kg", unitSize = 1000, cost = 50, itemType = "Inventory" } },
            }, Cancel));
            await Json(await manager.PostAsync($"/api/inventory/purchase-invoices/{id}/post", null, Cancel));
            return id;
        }
        var recent = await Posted(today);
        var old = await Posted(today.AddDays(-60));

        List<Guid> Ids(JsonElement list) => list.EnumerateArray().Select(i => i.GetProperty("id").GetGuid()).ToList();
        Assert.Equal([recent], Ids(await Json(await manager.GetAsync($"/api/inventory/purchase-invoices?status=Posted&from={Iso(today.AddDays(-7))}&to={Iso(today)}", Cancel))));
        Assert.Equal([old], Ids(await Json(await manager.GetAsync($"/api/inventory/purchase-invoices?from={Iso(today.AddDays(-61))}&to={Iso(today.AddDays(-59))}", Cancel))));
        // Without a period: every one, as before.
        Assert.Equal(2, Ids(await Json(await manager.GetAsync("/api/inventory/purchase-invoices", Cancel))).Count);
        // A period that ends before it starts: refused.
        Assert.False((await manager.GetAsync($"/api/inventory/purchase-invoices?from={Iso(today)}&to={Iso(today.AddDays(-1))}", Cancel)).IsSuccessStatusCode);
    }
}
