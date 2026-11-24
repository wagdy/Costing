using Microsoft.EntityFrameworkCore;
using Costing.Application.Common;
using Costing.Application.Menu;
using Costing.Domain.Recipes;
using Costing.Infrastructure.Excel;
using Costing.Infrastructure.Persistence;

namespace Costing.Infrastructure.Reports;

// The menu as it is, to read and work with in Excel (Export Excel · تصدير إلى إكسل), apart from the
// blank import template: every item (a row each, or a row a size), with its price, the recipe it
// sells by, what a portion costs, its food cost and its gross profit; then the add-ons, each with its
// recipe and where it is sold. Deleted items too only when asked for. Numbers are numbers, and food
// cost a percentage, so a manager filters, sums and sorts them in Excel.
public sealed class MenuExportService(CostingDbContext db, CostingService costing, IBusinessCalendar clock)
{
    public const string FileName = "menu.xlsx";

    public async Task<Stream> BuildAsync(bool includeDeleted, CancellationToken cancellationToken)
    {
        var categories = await db.MenuCategories.AsNoTracking().OrderBy(c => c.DisplayOrder).ThenBy(c => c.Name).ToListAsync(cancellationToken);
        var items = await db.MenuItems.AsNoTracking().Where(i => includeDeleted || !i.IsDeleted).ToListAsync(cancellationToken);
        var everyItem = await db.MenuItems.AsNoTracking().ToListAsync(cancellationToken);
        var addOns = await db.AddOns.AsNoTracking().Where(a => includeDeleted || !a.IsDeleted).OrderBy(a => a.Id).ToListAsync(cancellationToken);
        var stations = await db.KitchenStations.AsNoTracking().ToDictionaryAsync(s => s.Id, cancellationToken);
        var cards = (await costing.GetMenuCostsAsync(cancellationToken))
            .Where(c => c.TargetKind is not null && c.CatalogItemId is not null)
            .ToDictionary(c => (c.TargetKind!.Value, c.CatalogItemId!.Value, c.VariantId));

        var place = categories.Select((c, i) => (c.Name, i)).ToDictionary(x => x.Name, x => x.i, StringComparer.OrdinalIgnoreCase);
        var arabic = categories.ToDictionary(c => c.Name, c => c.NameAr, StringComparer.OrdinalIgnoreCase);
        string? Station(RecipeCostCard? card) =>
            card?.KitchenStationId is { } id && stations.TryGetValue(id, out var station)
                ? station.NameAr is null ? station.Name : $"{station.Name} · {station.NameAr}"
                : null;

        var rows = new List<ReportRow>();
        foreach (var item in items.OrderBy(i => place.GetValueOrDefault(i.Category, int.MaxValue)).ThenBy(i => i.Category).ThenBy(i => i.Id))
        {
            var status = item.IsDeleted ? "Deleted · محذوف" : item.IsAvailable ? "Active · متاح" : "Not on sale · غير متاح";
            var dish = cards.GetValueOrDefault((RecipeTargetKind.MenuItem, item.Id, null));
            var sizes = item.Variants.OrderBy(v => v.DisplayOrder).ThenBy(v => v.Id).ToList();
            if (sizes.Count == 0)
            {
                rows.Add(Row(item, null, null, null, item.IsPriceBasedOnAddons ? null : item.Price, dish, RecipeName(dish, null), Station(dish), status));
                continue;
            }
            foreach (var size in sizes)
            {
                var card = cards.GetValueOrDefault((RecipeTargetKind.MenuItem, item.Id, size.Id));
                rows.Add(Row(item, $"{item.Id}-{size.Id}", size.Name, size.NameAr, size.Price, card, RecipeName(card, dish),
                    Station(card?.UsesBaseRecipe == true ? dish : card), status));
            }
        }

        ReportRow Row(Domain.Menu.MenuItem item, string? sizeCode, string? size, string? sizeAr, decimal? price, RecipeCostCard? card, string? recipe,
            string? station, string status)
        {
            var cost = card is { HasRecipe: true } ? card.CostPerPortion : (decimal?)null;
            return new ReportRow(
            [
                item.Id, item.Category, arabic.GetValueOrDefault(item.Category), item.Name, item.NameAr, sizeCode, size, sizeAr, price, recipe, cost,
                Share(cost, price), price is { } p && cost is { } c ? p - c : null, station, YesNo(item.AvailableInPos), YesNo(item.AvailableInDelivery), status,
            ], Flagged: card?.Status == CostStatus.AboveTarget);
        }

        var addOnRows = addOns.Select(a =>
        {
            var card = cards.GetValueOrDefault((RecipeTargetKind.AddOn, a.Id, null));
            var cost = card is { HasRecipe: true } ? card.CostPerPortion : (decimal?)null;
            var status = a.IsDeleted ? "Deleted · محذوف" : a.IsAvailable ? "Active · متاح" : "Not on sale · غير متاح";
            return new ReportRow(
            [
                $"A{a.Id}", a.Name, a.NameAr, RecipeName(card, null), cost, a.Price, Share(cost, a.Price), cost is { } c ? a.Price - c : null,
                SoldOn(AddOnScope.Of(a.Id, everyItem, categories), everyItem), YesNo(a.AvailableInPos), YesNo(a.AvailableInDelivery), status,
            ], Flagged: card?.Status == CostStatus.AboveTarget);
        }).ToList();

        var day = clock.BusinessDateOf(DateTime.UtcNow);
        var shown = includeDeleted ? "deleted items and add-ons included" : "on the menu now";
        return ReportWorkbook.Build(
        [
            new ReportSheet("Menu Items", "The menu · المنيو", $"{day:d MMM yyyy} · {items.Count} items, {shown}; red: food cost above the target",
            [
                new("Code · الكود"), new("Category · القسم"), new("Category (AR) · القسم بالعربي"), new("Item name · اسم الصنف"),
                new("Item name (AR) · الاسم بالعربي"), new("Size code · كود الحجم"), new("Size · الحجم"), new("Size (AR) · الحجم بالعربي"),
                new("Selling price · سعر البيع", ReportWorkbook.Money), new("Linked recipe · الوصفة"), new("Recipe cost · تكلفة الوصفة", ReportWorkbook.Money),
                new("Food cost % · نسبة التكلفة", ReportWorkbook.Share), new("Gross profit · مجمل الربح", ReportWorkbook.Money),
                new("Kitchen station · قسم التشغيل"), new("Available in POS · نقطة البيع"), new("Available in Delivery · التوصيل"), new("Status · الحالة"),
            ], rows),
            new ReportSheet("Add-ons", "The add-ons · الإضافات", $"{day:d MMM yyyy} · {addOns.Count} add-ons, {shown}; sold on the items listed",
            [
                new("Add-on code · كود الإضافة"), new("Name · الاسم"), new("Name (AR) · الاسم بالعربي"), new("Linked recipe · الوصفة"),
                new("Recipe cost · تكلفة الوصفة", ReportWorkbook.Money), new("Selling price · سعر البيع", ReportWorkbook.Money),
                new("Food cost % · نسبة التكلفة", ReportWorkbook.Share), new("Gross profit · مجمل الربح", ReportWorkbook.Money),
                new("Sold on · متاح على"), new("Available in POS · نقطة البيع"), new("Available in Delivery · التوصيل"), new("Status · الحالة"),
            ], addOnRows),
        ]);
    }

    // The recipe it sells by: its own, or for a size without one, its dish's.
    private static string? RecipeName(RecipeCostCard? card, RecipeCostCard? dish) =>
        card is not { HasRecipe: true } ? null
        : card.UsesBaseRecipe ? $"{dish?.RecipeName ?? dish?.Recipe ?? card.Recipe} (the dish's)"
        : card.RecipeName ?? card.Recipe;

    // Food cost as a share of the price (0.32 shows as 32.0%).
    private static decimal? Share(decimal? cost, decimal? price) =>
        cost is { } c && price is > 0 ? Math.Round(c / price.Value, 4, MidpointRounding.AwayFromZero) : null;

    private static string YesNo(bool yes) => yes ? "Yes" : "No";

    private static string SoldOn(AddOnScopeDto scope, IReadOnlyList<Domain.Menu.MenuItem> items)
    {
        if (scope.AllItems)
            return "All items · كل الأصناف";
        var names = items.ToDictionary(i => i.Id, i => i.Name);
        var parts = scope.Categories.Select(c => $"{c} (all)").Concat(scope.ItemIds.Select(id => $"{names.GetValueOrDefault(id, "?")} ({id})"));
        return string.Join("; ", parts) is { Length: > 0 } text ? text : "—";
    }
}
