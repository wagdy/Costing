using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using ClosedXML.Excel;

namespace Costing.Api.Tests;

// The Menu screen's catalog work over HTTP: an add-on made from a recipe off the menu (its cost, its
// margin, the items it is sold on, and the POS and the delivery app still reading it as an add-on,
// never an item), the categories added, renamed and deleted safely, and the menu exported to Excel
// as it is, numbers as numbers and Arabic as written.
public class MenuCatalogApiTests
{
    private const string MenuKey = "test-costing-menu-key-0123456789-abcdef";

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    private static async Task<JsonElement> Json(HttpResponseMessage response)
    {
        Assert.True(response.IsSuccessStatusCode, $"{(int)response.StatusCode}: {await response.Content.ReadAsStringAsync(Cancel)}");
        return await response.Content.ReadFromJsonAsync<JsonElement>(Cancel);
    }

    [Fact]
    public async Task A_recipe_backed_add_on_categories_and_the_menu_export_work_end_to_end()
    {
        await using var api = await TestApi.StartAsync(new Dictionary<string, string> { ["COSTING_MENU_API_KEY"] = MenuKey });
        var manager = await api.ManagerAsync();

        // Grill (مشويات) with a kofta plate in two sizes and a kebab plate; a recipe for the kebab.
        await Json(await manager.PostAsJsonAsync("/api/menu/categories", new { name = "Grill", nameAr = "مشويات", displayOrder = 1 }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/menu/categories", new { name = "Sandwiches", nameAr = "ساندوتشات", displayOrder = 2 }, Cancel));
        async Task Item(int number, string name, string nameAr, string category, decimal price, object[] sizes) =>
            await Json(await manager.PostAsJsonAsync("/api/menu/items", new
            {
                number, name, nameAr, category, price, isPriceBasedOnAddons = false, sizes, addOnIds = Array.Empty<int>(),
            }, Cancel));
        await Item(301, "Kofta plate", "طبق كفتة", "Grill", 0, [new { name = "Half", nameAr = "نص", price = 120 }, new { name = "Kilo", nameAr = "كيلو", price = 220 }]);
        await Item(302, "Kebab plate", "طبق كباب", "Grill", 150, []);
        await Item(401, "Kofta sandwich", "ساندوتش كفتة", "Sandwiches", 60, []);

        var kitchen = Guid.NewGuid();
        await Json(await manager.PutAsJsonAsync($"/api/inventory/recipe-categories/{kitchen}", new { name = "Grill kitchen" }, Cancel));
        async Task<Guid> Material(string name, decimal cost) => (await Json(await manager.PostAsJsonAsync("/api/inventory/raw-materials", new
        {
            name, unit = "Piece", purchaseUnit = "piece", purchaseUnitSize = 1, costPerPurchaseUnit = cost,
        }, Cancel))).GetProperty("id").GetGuid();
        var meat = await Material("Kebab portion", 60);
        var cheese = await Material("Cheese slice", 12.5m);
        await Json(await manager.PostAsJsonAsync("/api/inventory/recipes", new
        {
            targetKind = "MenuItem", catalogItemId = 302, portions = 1, recipeCategoryId = kitchen, ingredients = new[] { new { rawMaterialId = meat, quantity = 1 } },
        }, Cancel));
        // Off the menu: a recipe for an extra slice of cheese.
        var cheeseRecipe = (await Json(await manager.PostAsJsonAsync("/api/inventory/recipes", new
        {
            name = "Extra cheese", portions = 1, recipeCategoryId = kitchen, ingredients = new[] { new { rawMaterialId = cheese, quantity = 1 } },
        }, Cancel))).GetProperty("id").GetGuid();
        var menu = await Json(await manager.GetAsync("/api/menu?items=false", Cancel));
        var grill = menu.GetProperty("categories").EnumerateArray().Single(c => c.GetProperty("name").GetString() == "Grill").GetProperty("id").GetInt32();
        var sandwiches = menu.GetProperty("categories").EnumerateArray().Single(c => c.GetProperty("name").GetString() == "Sandwiches").GetProperty("id").GetInt32();

        // The add-on from its recipe, at 25, on every Grill item and on the kofta sandwich.
        var addOn = await Json(await manager.PostAsJsonAsync("/api/menu/add-ons", new
        {
            name = "Extra cheese", nameAr = "جبنة إضافية", price = 25, recipe = new { recipeId = cheeseRecipe },
            soldOn = new { allItems = false, categoryIds = new[] { grill }, itemIds = new[] { 401 } },
        }, Cancel));
        var id = addOn.GetProperty("id").GetInt32();
        Assert.True(addOn.GetProperty("soldOn").GetProperty("allItems").GetBoolean());

        // Costed by its recipe: 12.50 a portion against 25, so 50% food cost and 12.50 profit; linked, no longer standalone.
        var card = await Json(await manager.GetAsync($"/api/costing/recipes/{cheeseRecipe}", Cancel));
        Assert.Equal(("AddOn", id, false), (card.GetProperty("targetKind").GetString(), card.GetProperty("catalogItemId").GetInt32(), card.GetProperty("isStandalone").GetBoolean()));
        var costs = await Json(await manager.GetAsync("/api/costing/menu?summary=true", Cancel));
        var addOnCost = costs.EnumerateArray().Single(c => c.GetProperty("itemCode").GetString() == $"A{id}");
        Assert.Equal((12.5m, 50.0m, 12.5m), (addOnCost.GetProperty("costPerPortion").GetDecimal(), addOnCost.GetProperty("foodCostPercentActual").GetDecimal(),
            addOnCost.GetProperty("marginPerPortion").GetDecimal()));

        // A dish's recipe is never an add-on's.
        var dishRecipe = costs.EnumerateArray().Single(c => c.GetProperty("itemCode").GetString() == "302").GetProperty("recipeId").GetGuid();
        var refused = await manager.PostAsJsonAsync("/api/menu/add-ons", new { name = "Kebab extra", price = 70, recipe = new { recipeId = dishRecipe } }, Cancel);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, refused.StatusCode);

        // The POS and the delivery app: an add-on with its recipe, on the items chosen, never an item.
        using var delivery = api.Anonymous();
        delivery.DefaultRequestHeaders.Add("X-Api-Key", MenuKey);
        var feed = await Json(await delivery.GetAsync("/api/integrations/menu", Cancel));
        Assert.DoesNotContain(feed.GetProperty("items").EnumerateArray(), i => i.GetProperty("name").GetString() == "Extra cheese");
        var fed = feed.GetProperty("addOns").EnumerateArray().Single(a => a.GetProperty("code").GetString() == $"A{id}");
        Assert.Equal((25m, true), (fed.GetProperty("price").GetDecimal(), fed.GetProperty("hasRecipe").GetBoolean()));
        Assert.All(feed.GetProperty("items").EnumerateArray(), i => Assert.Contains($"A{id}", i.GetProperty("addOnCodes").EnumerateArray().Select(c => c.GetString())));

        // Sold on the kebab plate only now: off the others.
        var narrowed = await Json(await manager.PutAsJsonAsync($"/api/menu/add-ons/{id}", new
        {
            name = "Extra cheese", nameAr = "جبنة إضافية", price = 25, recipe = new { recipeId = cheeseRecipe },
            soldOn = new { allItems = false, categoryIds = Array.Empty<int>(), itemIds = new[] { 302 } },
        }, Cancel));
        Assert.Equal([302], narrowed.GetProperty("soldOn").GetProperty("itemIds").EnumerateArray().Select(i => i.GetInt32()));

        // The export: the menu as it is, sizes on rows of their own, numbers as numbers, Arabic as written.
        var sheet = await manager.GetAsync("/api/menu/export", Cancel);
        Assert.Equal(HttpStatusCode.OK, sheet.StatusCode);
        Assert.Equal("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sheet.Content.Headers.ContentType?.MediaType);
        using (var book = new XLWorkbook(await sheet.Content.ReadAsStreamAsync(Cancel)))
        {
            Assert.Equal(["Menu Items", "Add-ons"], book.Worksheets.Select(w => w.Name));
            var items = book.Worksheet("Menu Items");
            const int header = 4;
            var columns = items.Row(header).CellsUsed().ToDictionary(c => c.GetString().Split(" · ")[0], c => c.Address.ColumnNumber);
            var rows = items.RowsUsed().Where(r => r.RowNumber() > header).ToList();
            IXLCell Cell(IXLRow row, string column) => row.Cell(columns[column]);
            Assert.Equal(4, rows.Count);

            var kebab = rows.Single(r => Cell(r, "Code").GetValue<int>() == 302);
            Assert.Equal(("Grill", "مشويات", "طبق كباب"), (Cell(kebab, "Category").GetString(), Cell(kebab, "Category (AR)").GetString(), Cell(kebab, "Item name (AR)").GetString()));
            Assert.Equal(XLDataType.Number, Cell(kebab, "Selling price").DataType);
            Assert.Equal((150m, 60m, 0.4m, 90m), (Cell(kebab, "Selling price").GetValue<decimal>(), Cell(kebab, "Recipe cost").GetValue<decimal>(),
                Cell(kebab, "Food cost %").GetValue<decimal>(), Cell(kebab, "Gross profit").GetValue<decimal>()));
            Assert.Equal("0.0%", Cell(kebab, "Food cost %").Style.NumberFormat.Format);
            Assert.Equal(("Yes", "Yes", "Active · متاح"), (Cell(kebab, "Available in POS").GetString(), Cell(kebab, "Available in Delivery").GetString(),
                Cell(kebab, "Status").GetString()));

            var kilo = rows.Single(r => Cell(r, "Code").GetValue<int>() == 301 && Cell(r, "Size").GetString() == "Kilo");
            Assert.StartsWith("301-", Cell(kilo, "Size code").GetString());
            Assert.Equal((301, "كيلو", 220m), (Cell(kilo, "Code").GetValue<int>(), Cell(kilo, "Size (AR)").GetString(), Cell(kilo, "Selling price").GetValue<decimal>()));
            Assert.True(Cell(kilo, "Recipe cost").IsEmpty());

            var addOns = book.Worksheet("Add-ons");
            var addOnColumns = addOns.Row(header).CellsUsed().ToDictionary(c => c.GetString().Split(" · ")[0], c => c.Address.ColumnNumber);
            var cheeseRow = addOns.RowsUsed().Single(r => r.RowNumber() > header && r.Cell(1).GetString() == $"A{id}");
            Assert.Equal(("جبنة إضافية", "Extra cheese", 12.5m, 25m, 0.5m), (cheeseRow.Cell(addOnColumns["Name (AR)"]).GetString(),
                cheeseRow.Cell(addOnColumns["Linked recipe"]).GetString(), cheeseRow.Cell(addOnColumns["Recipe cost"]).GetValue<decimal>(),
                cheeseRow.Cell(addOnColumns["Selling price"]).GetValue<decimal>(), cheeseRow.Cell(addOnColumns["Food cost %"]).GetValue<decimal>()));
            Assert.Equal("Kebab plate (302)", cheeseRow.Cell(addOnColumns["Sold on"]).GetString());
        }

        // Categories: Sandwiches renamed in both languages; Grill deleted only once its items move, with their recipes.
        await Json(await manager.PutAsJsonAsync($"/api/menu/categories/{sandwiches}", new { name = "Sandwiches & wraps", nameAr = "ساندوتشات ورابس", displayOrder = 3 }, Cancel));
        var usage = await Json(await manager.GetAsync($"/api/menu/categories/{grill}/usage", Cancel));
        Assert.Equal((2, 0, 1), (usage.GetProperty("items").GetInt32(), usage.GetProperty("deletedItems").GetInt32(), usage.GetProperty("recipes").GetInt32()));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, (await manager.DeleteAsync($"/api/menu/categories/{grill}", Cancel)).StatusCode);
        var after = await Json(await manager.DeleteAsync($"/api/menu/categories/{grill}?moveTo={sandwiches}", Cancel));
        Assert.DoesNotContain(after.GetProperty("categories").EnumerateArray(), c => c.GetProperty("id").GetInt32() == grill);
        Assert.Equal(3, after.GetProperty("categories").EnumerateArray().Single(c => c.GetProperty("id").GetInt32() == sandwiches).GetProperty("items").GetInt32());
        var moved = (await Json(await manager.GetAsync("/api/costing/menu?summary=true", Cancel))).EnumerateArray().Single(c => c.GetProperty("itemCode").GetString() == "302");
        Assert.Equal(("Sandwiches & wraps", true), (moved.GetProperty("category").GetString(), moved.GetProperty("hasRecipe").GetBoolean()));
    }
}
