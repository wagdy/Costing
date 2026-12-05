using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Costing.Application.Pos;
using Costing.Domain.Access;
using Costing.Domain.Pos;

namespace Costing.Api.Tests;

// POS (نقطة البيع) in Costing: its named discounts and its staff kept here and pulled by the POS
// (GET api/integrations/pos/config), the PINs only as salted hashes, never the last active manager
// demoted or deactivated; and what POS → Menu visibility hides left off the POS's menu alone, the
// delivery app's and the menu's names and prices as they were.
public class PosManagementApiTests
{
    private const string MenuKey = "test-costing-menu-key-pos-abcdefghijk";

    private static CancellationToken Cancel => TestContext.Current.CancellationToken;

    private static async Task<JsonElement> Json(HttpResponseMessage response)
    {
        Assert.True(response.IsSuccessStatusCode, $"{(int)response.StatusCode}: {await response.Content.ReadAsStringAsync(Cancel)}");
        return await response.Content.ReadFromJsonAsync<JsonElement>(Cancel);
    }

    private static async Task Refused(HttpResponseMessage response, string said)
    {
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        Assert.Contains(said, await response.Content.ReadAsStringAsync(Cancel));
    }

    // Pizza (61 Margherita 120, 62 Pepperoni 140) and Drinks (71 Cola 20): the categories' ids by name.
    private static async Task<Dictionary<string, int>> MenuAsync(HttpClient manager)
    {
        await Json(await manager.PostAsJsonAsync("/api/menu/categories", new { name = "Pizza", nameAr = "بيتزا" }, Cancel));
        await Json(await manager.PostAsJsonAsync("/api/menu/categories", new { name = "Drinks", nameAr = "مشروبات" }, Cancel));
        foreach (var (number, name, category, price) in new[] { (61, "Margherita", "Pizza", 120), (62, "Pepperoni", "Pizza", 140), (71, "Cola", "Drinks", 20) })
            await Json(await manager.PostAsJsonAsync("/api/menu/items", new
            {
                number, name, category, price, isPriceBasedOnAddons = false, isAvailable = true, sizes = Array.Empty<object>(), addOnIds = Array.Empty<int>(),
            }, Cancel));
        var menu = await Json(await manager.GetAsync("/api/menu", Cancel));
        return menu.GetProperty("categories").EnumerateArray().ToDictionary(c => c.GetProperty("name").GetString()!, c => c.GetProperty("id").GetInt32());
    }

    private static async Task<HttpClient> PosAsync(TestApi api, HttpClient manager)
    {
        var key = (await Json(await manager.PostAsync("/api/settings/pos-integration/key", null, Cancel))).GetProperty("key").GetString()!;
        var pos = api.Anonymous();
        pos.DefaultRequestHeaders.Add("X-Api-Key", key);
        return pos;
    }

    [Fact]
    public async Task Named_discounts_and_staff_made_here_reach_the_POS_with_PINs_only_as_salted_hashes_and_a_manager_always_left()
    {
        await using var api = await TestApi.StartAsync();
        var manager = await api.ManagerAsync();
        var categories = await MenuAsync(manager);
        var storekeeper = await api.UserAsync(manager, "Samir", UserRole.Storekeeper);
        Assert.Equal(HttpStatusCode.Forbidden, (await storekeeper.GetAsync("/api/pos/discounts", Cancel)).StatusCode);

        // أونر 100% on the check, a manager's PIN always; عرض 20% on the pizzas, the VAT on their price before it.
        var (owner, promo) = (Guid.NewGuid(), Guid.NewGuid());
        await Json(await manager.PutAsJsonAsync($"/api/pos/discounts/{owner}", new
        {
            code = "owner", nameEn = "Owner", nameAr = "أونر", type = "Percentage", value = 100, scope = "EntireCheck", requiresManagerPin = true,
            vatOnOriginalPrice = false, isActive = true, sortOrder = 1,
        }, Cancel));
        var saved = await Json(await manager.PutAsJsonAsync($"/api/pos/discounts/{promo}", new
        {
            code = "PROMO", nameEn = "Promo", nameAr = "عرض", type = "Percentage", value = 20, scope = "Categories", categoryIds = new[] { categories["Pizza"] },
            requiresManagerPin = false, vatOnOriginalPrice = true, isActive = true, sortOrder = 2,
        }, Cancel));
        Assert.Equal(["Pizza"], saved.GetProperty("targets").EnumerateArray().Select(t => t.GetString()));
        await Refused(await manager.PutAsJsonAsync($"/api/pos/discounts/{Guid.NewGuid()}", new
        {
            code = "promo", nameEn = "Promo again", type = "Percentage", value = 10, scope = "EntireCheck", isActive = true,
        }, Cancel), "The code PROMO is another discount's");
        await Refused(await manager.PutAsJsonAsync($"/api/pos/discounts/{Guid.NewGuid()}", new
        {
            code = "GHOST", nameEn = "Ghost", type = "Percentage", value = 10, scope = "Items", itemIds = new[] { 999 }, isActive = true,
        }, Cancel), "Item 999 is not on the menu");
        await Json(await manager.PutAsJsonAsync($"/api/pos/discounts/{Guid.NewGuid()}", new
        {
            code = "OLD", nameEn = "Old", type = "FixedAmount", value = 15, scope = "Items", itemIds = new[] { 71 }, isActive = false, sortOrder = 3,
        }, Cancel));
        Assert.Equal(["OWNER", "PROMO", "OLD"], (await Json(await manager.GetAsync("/api/pos/discounts", Cancel))).EnumerateArray().Select(d => d.GetProperty("code").GetString()));

        // Staff: a manager, a cashier who may take 10% off; each PIN their own, never shown again.
        var (omar, sara, hany) = (Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
        await Json(await manager.PutAsJsonAsync($"/api/pos/users/{omar}", new { name = "Omar", role = "Manager", pin = "4826", isActive = true }, Cancel));
        var cashier = await Json(await manager.PutAsJsonAsync($"/api/pos/users/{sara}", new
        {
            name = "Sara", role = "Cashier", permissions = new[] { "service.terminal", "action.settle", "action.discount" }, maxDiscountPercent = 10,
            pin = "1357", isActive = true,
        }, Cancel));
        Assert.Equal((true, 10m), (cashier.GetProperty("hasPin").GetBoolean(), cashier.GetProperty("maxDiscountPercent").GetDecimal()));
        await Refused(await manager.PutAsJsonAsync($"/api/pos/users/{Guid.NewGuid()}", new { name = "Mona", role = "Cashier", pin = "1357", isActive = true }, Cancel),
            PosUserRules.PinTaken);
        await Refused(await manager.PutAsJsonAsync($"/api/pos/users/{Guid.NewGuid()}", new { name = "Mona", role = "Cashier", isActive = true }, Cancel),
            "Give them a PIN");
        Assert.Equal(HttpStatusCode.Forbidden,
            (await storekeeper.PutAsJsonAsync($"/api/pos/users/{Guid.NewGuid()}", new { name = "Mona", role = "Cashier", pin = "9999", isActive = true }, Cancel)).StatusCode);
        var listed = await (await manager.GetAsync("/api/pos/users", Cancel)).Content.ReadAsStringAsync(Cancel);
        Assert.DoesNotContain("4826", listed);
        Assert.DoesNotContain("1357", listed);
        Assert.DoesNotContain("pbkdf2", listed);

        // The only active manager: never made a cashier nor deactivated; with another, either.
        await Refused(await manager.PutAsJsonAsync($"/api/pos/users/{omar}", new { name = "Omar", role = "Cashier", isActive = true }, Cancel), PosUserRules.LastManager);
        await Refused(await manager.PutAsJsonAsync($"/api/pos/users/{omar}", new { name = "Omar", role = "Manager", isActive = false }, Cancel), PosUserRules.LastManager);
        await Json(await manager.PutAsJsonAsync($"/api/pos/users/{hany}", new { name = "Hany", role = "Manager", pin = "2468", isActive = true }, Cancel));
        Assert.False((await Json(await manager.PutAsJsonAsync($"/api/pos/users/{omar}", new { name = "Omar", role = "Manager", isActive = false }, Cancel)))
            .GetProperty("isActive").GetBoolean());

        // The POS pulls it: the active discounts, the categories by code and name; every member of staff
        // with their PIN's salted hash alone.
        var pos = await PosAsync(api, manager);
        using var first = await pos.GetAsync("/api/integrations/pos/config", Cancel);
        var raw = await first.Content.ReadAsStringAsync(Cancel);
        var config = JsonSerializer.Deserialize<JsonElement>(raw);
        Assert.True(first.IsSuccessStatusCode, raw);
        foreach (var pin in new[] { "4826", "1357", "2468" })
            Assert.DoesNotContain($"\"{pin}\"", raw);
        Assert.True(config.GetProperty("managesUsers").GetBoolean() && config.GetProperty("managesDiscounts").GetBoolean());
        var discounts = config.GetProperty("discounts").EnumerateArray().ToDictionary(d => d.GetProperty("code").GetString()!);
        Assert.Equal(["OWNER", "PROMO"], discounts.Keys);
        Assert.Equal([$"C{categories["Pizza"]}"], discounts["PROMO"].GetProperty("categoryCodes").EnumerateArray().Select(c => c.GetString()));
        Assert.Equal(["Pizza"], discounts["PROMO"].GetProperty("categoryNames").EnumerateArray().Select(c => c.GetString()));
        Assert.True(discounts["PROMO"].GetProperty("vatOnOriginalPrice").GetBoolean());
        Assert.Equal(("Percentage", 100m, "EntireCheck", true), (discounts["OWNER"].GetProperty("type").GetString(), discounts["OWNER"].GetProperty("value").GetDecimal(),
            discounts["OWNER"].GetProperty("scope").GetString(), discounts["OWNER"].GetProperty("requiresManagerPin").GetBoolean()));
        var staff = config.GetProperty("users").EnumerateArray().ToDictionary(u => u.GetProperty("name").GetString()!);
        Assert.Equal(["Hany", "Omar", "Sara"], staff.Keys.Order());
        Assert.False(staff["Omar"].GetProperty("isActive").GetBoolean());
        Assert.True(PosPinHash.Verify("1357", staff["Sara"].GetProperty("pinHash").GetString()));
        Assert.False(PosPinHash.Verify("4826", staff["Sara"].GetProperty("pinHash").GetString()));
        Assert.Equal(["service.terminal", "action.settle", "action.discount"], staff["Sara"].GetProperty("permissions").EnumerateArray().Select(p => p.GetString()));

        // Unchanged since: 304, nothing sent. Changed: a new version.
        var etag = first.Headers.ETag!;
        using var same = new HttpRequestMessage(HttpMethod.Get, "/api/integrations/pos/config");
        same.Headers.IfNoneMatch.Add(etag);
        Assert.Equal(HttpStatusCode.NotModified, (await pos.SendAsync(same, Cancel)).StatusCode);
        await Json(await manager.PutAsJsonAsync($"/api/pos/users/{sara}", new { name = "Sara", role = "Cashier", maxDiscountPercent = 15, isActive = true }, Cancel));
        using var changed = new HttpRequestMessage(HttpMethod.Get, "/api/integrations/pos/config");
        changed.Headers.IfNoneMatch.Add(etag);
        var after = await Json(await pos.SendAsync(changed, Cancel));
        Assert.NotEqual(config.GetProperty("version").GetString(), after.GetProperty("version").GetString());
        Assert.Equal(15m, after.GetProperty("users").EnumerateArray().Single(u => u.GetProperty("name").GetString() == "Sara").GetProperty("maxDiscountPercent").GetDecimal());
        Assert.Equal(HttpStatusCode.Unauthorized, (await api.Anonymous().GetAsync("/api/integrations/pos/config", Cancel)).StatusCode);
    }

    [Fact]
    public async Task What_menu_visibility_hides_is_left_off_the_POSs_menu_alone_never_the_delivery_apps_nor_the_names_or_prices()
    {
        await using var api = await TestApi.StartAsync(new Dictionary<string, string> { ["COSTING_MENU_API_KEY"] = MenuKey });
        var manager = await api.ManagerAsync();
        var categories = await MenuAsync(manager);
        var pos = await PosAsync(api, manager);
        using var delivery = api.Anonymous();
        delivery.DefaultRequestHeaders.Add("X-Api-Key", MenuKey);

        var tree = (await Json(await manager.GetAsync("/api/pos/menu-visibility", Cancel))).EnumerateArray().ToList();
        Assert.Equal(["Pizza", "Drinks"], tree.Select(c => c.GetProperty("name").GetString()));
        Assert.Equal([(61, "Margherita", 120m, true), (62, "Pepperoni", 140m, true)], tree[0].GetProperty("items").EnumerateArray()
            .Select(i => (i.GetProperty("code").GetInt32(), i.GetProperty("name").GetString(), i.GetProperty("price").GetDecimal(), i.GetProperty("showOnPos").GetBoolean())));

        // Drinks off the POS, and the pepperoni.
        Assert.False((await Json(await manager.PutAsJsonAsync($"/api/pos/menu-visibility/categories/{categories["Drinks"]}", new { show = false }, Cancel)))
            .GetProperty("showOnPos").GetBoolean());
        Assert.False((await Json(await manager.PutAsJsonAsync("/api/pos/menu-visibility/items/62", new { show = false }, Cancel))).GetProperty("showOnPos").GetBoolean());
        var storekeeper = await api.UserAsync(manager, "Samir", UserRole.Storekeeper);
        Assert.Equal(HttpStatusCode.Forbidden, (await storekeeper.PutAsJsonAsync("/api/pos/menu-visibility/items/61", new { show = false }, Cancel)).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await manager.PutAsJsonAsync("/api/pos/menu-visibility/items/999", new { show = false }, Cancel)).StatusCode);

        // The menu's item codes and its categories, as one line to compare.
        static string Of(JsonElement menu) =>
            string.Join(",", menu.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("code").GetInt32()).Order()) + " | " +
            string.Join(",", menu.GetProperty("categories").EnumerateArray().Select(c => c.GetProperty("name").GetString()));
        Assert.Equal("61 | Pizza", Of(await Json(await pos.GetAsync("/api/integrations/pos/menu", Cancel))));

        // The delivery app's menu: everything, the pepperoni off the POS by its channel.
        var forDelivery = await Json(await delivery.GetAsync("/api/integrations/menu", Cancel));
        Assert.Equal("61,62,71 | Pizza,Drinks", Of(forDelivery));
        Assert.False(forDelivery.GetProperty("items").EnumerateArray().Single(i => i.GetProperty("code").GetInt32() == 62).GetProperty("availableInPos").GetBoolean());

        // The menu itself: its names and prices as they were.
        var items = (await Json(await manager.GetAsync("/api/menu", Cancel))).GetProperty("items").EnumerateArray().ToDictionary(i => i.GetProperty("id").GetInt32());
        Assert.Equal([("Pepperoni", 140m, "Pizza"), ("Cola", 20m, "Drinks")], new[] { items[62], items[71] }
            .Select(i => (i.GetProperty("name").GetString(), i.GetProperty("price").GetDecimal(), i.GetProperty("category").GetString())));

        // Shown again: back on the POS's menu.
        await Json(await manager.PutAsJsonAsync($"/api/pos/menu-visibility/categories/{categories["Drinks"]}", new { show = true }, Cancel));
        await Json(await manager.PutAsJsonAsync("/api/pos/menu-visibility/items/62", new { show = true }, Cancel));
        Assert.Equal("61,62,71 | Pizza,Drinks", Of(await Json(await pos.GetAsync("/api/integrations/pos/menu", Cancel))));
    }

    [Fact]
    public async Task Pos_user_schema_hr_lookup_and_hr_required_post_endpoint_work_as_contracted()
    {
        await using var api = await TestApi.StartAsync();
        var manager = await api.ManagerAsync();

        var schema = await Json(await manager.GetAsync("/api/pos/users/permission-schema", Cancel));
        Assert.Equal(5, schema.GetProperty("groups").GetArrayLength());
        Assert.Equal(13, schema.GetProperty("roleDefaults").GetProperty("Cashier").GetArrayLength());

        var hr = await Json(await manager.GetAsync("/api/pos/users/hr-employees", Cancel));
        Assert.Equal("NotLinked", hr.GetProperty("source").GetString());
        Assert.Equal(0, hr.GetProperty("employees").GetArrayLength());

        // POST /api/pos/users requires a valid non-empty HrEmployeeId (400 Bad Request).
        var missingHr = await manager.PostAsJsonAsync("/api/pos/users", new
        {
            hrEmployeeId = Guid.Empty, role = "Cashier", pin = "1234", isActive = true,
        }, Cancel);
        Assert.Equal(HttpStatusCode.BadRequest, missingHr.StatusCode);
        Assert.Contains(PosUserRules.HrEmployeeRequired, await missingHr.Content.ReadAsStringAsync(Cancel));
    }
}
