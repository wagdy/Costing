using MediatR;
using Costing.Application.Common;
using Costing.Application.RawMaterials;
using Costing.Domain.Common;
using Costing.Domain.Approvals;
using Costing.Domain.Menu;
using Costing.Domain.Recipes;

namespace Costing.Application.Menu;

// The menu (قائمة الطعام): its categories, items and their sizes, and the add-ons, what the
// recipes sell by and the sales name. Kept here, or imported from a sheet, so the costs need no
// point of sale. An item's number is its code on the reports: given, or the next one after the
// highest.

public sealed record MenuCategoryDto(int Id, string Name, string? NameAr, int DisplayOrder, int Items);

public sealed record MenuSizeDto(int Id, string Name, string? NameAr, decimal Price);

// ComboOfferId: a combo offer sold under this number, changed on Recipes → Combos & offers only.
public sealed record MenuItemDto(
    int Id, string Name, string? NameAr, string Category, decimal Price, bool IsPriceBasedOnAddons, bool IsAvailable, bool IsDeleted,
    IReadOnlyList<MenuSizeDto> Sizes, IReadOnlyList<int> AddOnIds, Guid? ComboOfferId = null, bool AvailableInPos = true, bool AvailableInDelivery = true,
    bool AddOnsRequired = false, bool AddOnsSingleChoice = false)
{
    public static MenuItemDto From(MenuItem item) => new(
        item.Id, item.Name, item.NameAr, item.Category, item.Price, item.IsPriceBasedOnAddons, item.IsAvailable, item.IsDeleted,
        item.Variants.OrderBy(v => v.DisplayOrder).ThenBy(v => v.Id).Select(v => new MenuSizeDto(v.Id, v.Name, v.NameAr, v.Price)).ToList(),
        item.AddOnIds, item.ComboOfferId, item.AvailableInPos, item.AvailableInDelivery, item.AddOnsRequired, item.AddOnsSingleChoice);
}

// SoldOn: the items it is offered with, as the Menu screen says it (AddOnScope).
public sealed record AddOnDto(int Id, string Name, string? NameAr, decimal Price, bool IsDeleted, bool IsAvailable = true, bool AvailableInPos = true,
    bool AvailableInDelivery = true, AddOnScopeDto? SoldOn = null)
{
    public static AddOnDto From(AddOn addOn, AddOnScopeDto? soldOn = null) =>
        new(addOn.Id, addOn.Name, addOn.NameAr, addOn.Price, addOn.IsDeleted, addOn.IsAvailable, addOn.AvailableInPos, addOn.AvailableInDelivery, soldOn);
}

// Where an add-on is offered, as the items that carry it (MenuItem.AddOnIds, what the POS and the
// delivery app read): every item on the menu (AllItems), the categories whose every item has it,
// and the items besides those. Items: how many in all. Deleted items and combos are not counted.
public sealed record AddOnScopeDto(bool AllItems, IReadOnlyList<int> CategoryIds, IReadOnlyList<string> Categories, IReadOnlyList<int> ItemIds, int Items);

public static class AddOnScope
{
    // The items an add-on can be offered with: on the menu, and not a combo (a combo's are its dishes').
    public static bool Offers(MenuItem item) => !item.IsDeleted && !item.IsCombo;

    public static AddOnScopeDto Of(int addOnId, IReadOnlyList<MenuItem> items, IReadOnlyList<MenuCategory> categories)
    {
        var live = items.Where(Offers).ToList();
        var carrying = live.Where(i => i.AddOnIds.Contains(addOnId)).ToList();
        if (carrying.Count == 0)
            return new AddOnScopeDto(false, [], [], [], 0);
        if (carrying.Count == live.Count)
            return new AddOnScopeDto(true, [], [], [], carrying.Count);

        var byCategory = live.GroupBy(i => i.Category, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.ToList(), StringComparer.OrdinalIgnoreCase);
        var whole = categories
            .Where(c => byCategory.TryGetValue(c.Name, out var inIt) && inIt.All(i => i.AddOnIds.Contains(addOnId)))
            .ToList();
        var covered = whole.Select(c => c.Name).ToHashSet(StringComparer.OrdinalIgnoreCase);
        return new AddOnScopeDto(
            false, whole.Select(c => c.Id).ToList(), whole.Select(c => c.Name).ToList(),
            carrying.Where(i => !covered.Contains(i.Category)).Select(i => i.Id).ToList(), carrying.Count);
    }
}

public sealed record MenuDto(IReadOnlyList<MenuCategoryDto> Categories, IReadOnlyList<MenuItemDto> Items, IReadOnlyList<AddOnDto> AddOns);

// Deleted items and add-ons too, marked: a recipe or a sale may name one. Without its items
// (IncludeItems false): the categories with their counts and the add-ons, for a screen that pages
// the items (GetMenuItemsPageQuery).
public sealed record GetMenuQuery(bool IncludeItems = true) : IRequest<MenuDto>;

internal sealed class GetMenuHandler(IMenuRepository menu) : IRequestHandler<GetMenuQuery, MenuDto>
{
    public async Task<MenuDto> Handle(GetMenuQuery request, CancellationToken cancellationToken) =>
        await MenuReader.ReadAsync(menu, cancellationToken, request.IncludeItems);
}

internal static class MenuReader
{
    public static async Task<MenuDto> ReadAsync(IMenuRepository menu, CancellationToken cancellationToken, bool includeItems = true)
    {
        var items = await menu.GetItemsAsync(cancellationToken);
        var counts = items.Where(i => !i.IsDeleted).GroupBy(i => i.Category, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.Count(), StringComparer.OrdinalIgnoreCase);
        var everyCategory = await menu.GetCategoriesAsync(cancellationToken);
        var categories = everyCategory
            .Select(c => new MenuCategoryDto(c.Id, c.Name, c.NameAr, c.DisplayOrder, counts.GetValueOrDefault(c.Name)))
            .ToList();
        return new MenuDto(
            categories, includeItems ? items.Select(MenuItemDto.From).ToList() : [],
            (await menu.GetAddOnsAsync(cancellationToken)).Select(a => AddOnDto.From(a, AddOnScope.Of(a.Id, items, everyCategory))).ToList());
    }
}

// The menu's items a page at a time (the Menu screen): of a category (none: all), matching a search
// (name, Arabic name, number or category), the deleted ones only when asked for (Deleted), sorted as
// the menu lists them or by name, category, price or number. Deleted: how many are deleted in all,
// for the screen's "Show deleted".
public sealed record MenuItemsPage(IReadOnlyList<MenuItemDto> Items, int Total, int Page, int PageSize, int Deleted);

public sealed record GetMenuItemsPageQuery(
    string? Category, string? Search, bool Deleted, string? Sort, bool Descending, int? Page, int? PageSize) : IRequest<MenuItemsPage>;

internal sealed class GetMenuItemsPageHandler(IMenuRepository menu) : IRequestHandler<GetMenuItemsPageQuery, MenuItemsPage>
{
    public async Task<MenuItemsPage> Handle(GetMenuItemsPageQuery request, CancellationToken cancellationToken)
    {
        var all = await menu.GetItemsAsync(cancellationToken);
        var place = all.Select((item, index) => (item.Id, index)).ToDictionary(x => x.Id, x => x.index);
        var category = request.Category?.Trim();
        var found = all.Where(i => i.IsDeleted == request.Deleted
            && (string.IsNullOrEmpty(category) || string.Equals(i.Category, category, StringComparison.OrdinalIgnoreCase))
            && SmartSearch.Matches(request.Search, i.Name, i.NameAr, i.Id, i.Category));
        var sorted = ListOrder.Sort(found, i => request.Sort switch
        {
            "name" => i.Name,
            "category" => i.Category,
            // Sold by size: by its lowest.
            "price" => i.Variants.Count > 0 ? i.Variants.Min(v => v.Price) : i.Price,
            "code" => i.Id,
            _ => (IComparable)place[i.Id],
        }, request.Descending, i => i.Name);
        var page = Paging.Of(sorted, request.Page, request.PageSize);
        return new MenuItemsPage(page.Items.Select(MenuItemDto.From).ToList(), page.Total, page.Page, page.PageSize, all.Count(i => i.IsDeleted));
    }
}

// ---- Categories ----

// Added (no Id) or renamed; a rename moves its items with it.
public sealed record SaveMenuCategoryCommand(int? Id, string Name, string? NameAr, int? DisplayOrder) : IRequest<MenuDto>, IRetryOnConflict;

internal sealed class SaveMenuCategoryHandler(IMenuRepository menu, IUnitOfWork unitOfWork) : IRequestHandler<SaveMenuCategoryCommand, MenuDto>
{
    public async Task<MenuDto> Handle(SaveMenuCategoryCommand request, CancellationToken cancellationToken)
    {
        var categories = await menu.GetCategoriesAsync(cancellationToken);
        var name = request.Name?.Trim() ?? string.Empty;
        if (categories.Any(c => c.Id != request.Id && string.Equals(c.Name, name, StringComparison.OrdinalIgnoreCase)))
            throw new DomainException($"There is a category called {name} already.");

        if (request.Id is { } id)
        {
            var category = await menu.GetCategoryAsync(id, cancellationToken) ?? throw new NotFoundException("Menu category", id);
            var before = category.Name;
            category.Rename(name, request.NameAr);
            if (request.DisplayOrder is { } order)
                category.MoveTo(order);
            if (!string.Equals(before, category.Name, StringComparison.Ordinal))
            {
                foreach (var item in (await menu.GetItemsAsync(cancellationToken)).Where(i => string.Equals(i.Category, before, StringComparison.OrdinalIgnoreCase)))
                    item.MoveToCategory(category.Name);
            }
        }
        else
        {
            menu.AddCategory(new MenuCategory(name, request.NameAr, request.DisplayOrder ?? (categories.Count == 0 ? 1 : categories.Max(c => c.DisplayOrder) + 1)));
        }

        await unitOfWork.SaveChangesAsync(cancellationToken);
        return await MenuReader.ReadAsync(menu, cancellationToken);
    }
}

// What deleting a category would leave without one (the Manage categories dialog asks it first): its
// items on the menu, its deleted ones (past sales and recipes still name them), and the recipes the
// items sell by. A system category (the combo offers') is never deleted while it holds them.
public sealed record MenuCategoryUsage(int Id, string Name, string? NameAr, int Items, int DeletedItems, int Recipes, bool IsSystem);

public sealed record GetMenuCategoryUsageQuery(int Id) : IRequest<MenuCategoryUsage>;

internal sealed class GetMenuCategoryUsageHandler(IMenuRepository menu, IRecipeRepository recipes)
    : IRequestHandler<GetMenuCategoryUsageQuery, MenuCategoryUsage>
{
    public async Task<MenuCategoryUsage> Handle(GetMenuCategoryUsageQuery request, CancellationToken cancellationToken)
    {
        var category = await menu.GetCategoryAsync(request.Id, cancellationToken) ?? throw new NotFoundException("Menu category", request.Id);
        return await MenuCategoryUsages.OfAsync(category, menu, recipes, cancellationToken);
    }
}

internal static class MenuCategoryUsages
{
    public static IReadOnlyList<MenuItem> In(MenuCategory category, IReadOnlyList<MenuItem> items) =>
        items.Where(i => string.Equals(i.Category, category.Name, StringComparison.OrdinalIgnoreCase)).ToList();

    public static bool IsSystem(MenuCategory category) => string.Equals(category.Name, ComboOffer.MenuCategory, StringComparison.OrdinalIgnoreCase);

    public static async Task<MenuCategoryUsage> OfAsync(
        MenuCategory category, IMenuRepository menu, IRecipeRepository recipes, CancellationToken cancellationToken)
    {
        var inIt = In(category, await menu.GetItemsAsync(cancellationToken));
        // Each item's recipe, and each of its sizes' own.
        var targets = inIt.SelectMany(i => i.Variants.Select(v => RecipeTarget.ForVariant(i.Id, v.Id))
            .Prepend(RecipeTarget.ForMenuItem(i.Id))).ToList();
        var linked = targets.Count == 0 ? 0 : (await recipes.GetByTargetsAsync(targets, cancellationToken)).Count(r => !r.IsDeleted);
        return new MenuCategoryUsage(category.Id, category.Name, category.NameAr, inIt.Count(i => !i.IsDeleted), inIt.Count(i => i.IsDeleted), linked, IsSystem(category));
    }
}

// Deleted: an empty one at once; one holding items only with MoveToId, every item of it (deleted
// ones too) moved into that category first, and with them the recipes they sell by. Never one left
// naming a category that is gone. The combo offers' category, while it holds them, is not deleted.
public sealed record DeleteMenuCategoryCommand(int Id, int? MoveToId = null) : IRequest<MenuDto>;

internal sealed class DeleteMenuCategoryHandler(IMenuRepository menu, IRecipeRepository recipes, IUnitOfWork unitOfWork)
    : IRequestHandler<DeleteMenuCategoryCommand, MenuDto>
{
    public async Task<MenuDto> Handle(DeleteMenuCategoryCommand request, CancellationToken cancellationToken)
    {
        var category = await menu.GetCategoryAsync(request.Id, cancellationToken) ?? throw new NotFoundException("Menu category", request.Id);
        var inIt = MenuCategoryUsages.In(category, await menu.GetItemsAsync(cancellationToken));
        if (inIt.Count > 0)
        {
            if (MenuCategoryUsages.IsSystem(category) || inIt.Any(i => i.IsCombo))
                throw new DomainException(
                    $"{category.Name} holds the combo offers: they are changed on Recipes → Combos & offers, and stay in it. · قسم العروض المجمعة لا يُحذف وفيه عروض.");
            if (request.MoveToId is not { } moveToId)
            {
                var usage = await MenuCategoryUsages.OfAsync(category, menu, recipes, cancellationToken);
                throw new DomainException(
                    $"{category.Name} has {Count(usage.Items, "item")}{(usage.DeletedItems > 0 ? $" (and {usage.DeletedItems} deleted)" : "")} and {Count(usage.Recipes, "recipe")}: choose the category they move to. · اختر القسم الذي تنتقل إليه أصنافه.");
            }
            if (moveToId == category.Id)
                throw new DomainException("Move its items to another category, not to itself. · اختر قسمًا آخر.");
            var target = await menu.GetCategoryAsync(moveToId, cancellationToken)
                ?? throw new DomainException("The category to move them to is no longer there: choose another. · القسم المختار غير موجود.");
            if (MenuCategoryUsages.IsSystem(target))
                throw new DomainException($"{target.Name} is the combo offers' own: choose another. · اختر قسمًا آخر.");
            foreach (var item in inIt)
                item.MoveToCategory(target.Name);
        }

        menu.RemoveCategory(category);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return await MenuReader.ReadAsync(menu, cancellationToken);
    }

    private static string Count(int n, string what) => $"{n} {what}{(n == 1 ? "" : "s")}";
}

// ---- Items ----

public sealed record MenuSizeInput(string Name, string? NameAr, decimal Price);

// Added (no Id: Number, or the next one) or changed. Its category is one on the menu, by name. Its
// add-ons in the order they are offered; sold on the POS and the delivery app unless taken off one;
// its add-ons optional and any number of them unless Required (one at least) or SingleChoice (one
// at most).
public sealed record SaveMenuItemCommand(
    int? Id, int? Number, string Name, string? NameAr, string Category, decimal Price, bool IsPriceBasedOnAddons, bool IsAvailable,
    IReadOnlyList<MenuSizeInput>? Sizes, IReadOnlyList<int>? AddOnIds, bool AvailableInPos = true, bool AvailableInDelivery = true,
    bool AddOnsRequired = false, bool AddOnsSingleChoice = false) : IRequest<MenuItemDto>, IRetryOnConflict;

internal sealed class SaveMenuItemHandler(IMenuRepository menu, IUnitOfWork unitOfWork) : IRequestHandler<SaveMenuItemCommand, MenuItemDto>
{
    public async Task<MenuItemDto> Handle(SaveMenuItemCommand request, CancellationToken cancellationToken)
    {
        var category = await MenuChecks.CategoryAsync(menu, request.Category, cancellationToken);
        await MenuChecks.AddOnsAsync(menu, request.AddOnIds ?? [], cancellationToken);
        if (request.IsPriceBasedOnAddons && (request.AddOnIds ?? []).Count == 0)
            throw new DomainException("An item priced by its add-ons has at least one add-on.");
        if (request.AddOnsRequired && (request.AddOnIds ?? []).Count == 0)
            throw new DomainException("An item whose add-ons are required has at least one add-on.");

        MenuItem item;
        if (request.Id is { } id)
        {
            item = await menu.GetItemAsync(id, cancellationToken) ?? throw new NotFoundException("Menu item", id);
            if (item.IsCombo)
                throw new DomainException(ComboRules.ComboOnMenu);
            item.Change(request.Name, request.NameAr, category.Name, request.Price, request.IsPriceBasedOnAddons);
        }
        else
        {
            var number = request.Number ?? await menu.NextItemNumberAsync(cancellationToken);
            if (await menu.GetItemAsync(number, cancellationToken) is { } taken)
                throw new DomainException($"Number {number} is {taken.Name}'s: choose another, or leave it for the next one.");
            item = new MenuItem(number, request.Name, request.NameAr, category.Name, request.Price, request.IsPriceBasedOnAddons);
            menu.AddItem(item);
        }

        item.SetVariants((request.Sizes ?? []).Select(s => (s.Name, s.NameAr, s.Price)).ToList());
        item.SetAddOns(request.AddOnIds ?? []);
        item.SetAvailable(request.IsAvailable);
        item.SetChannels(request.AvailableInPos, request.AvailableInDelivery);
        item.SetAddOnRule(request.AddOnsRequired, request.AddOnsSingleChoice);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return MenuItemDto.From(item);
    }
}

// Off the menu, or back on it. Its recipe and its sales stay.
public sealed record SetMenuItemDeletedCommand(int Id, bool Deleted) : IRequest<MenuItemDto>;

internal sealed class SetMenuItemDeletedHandler(IMenuRepository menu, IUnitOfWork unitOfWork) : IRequestHandler<SetMenuItemDeletedCommand, MenuItemDto>
{
    public async Task<MenuItemDto> Handle(SetMenuItemDeletedCommand request, CancellationToken cancellationToken)
    {
        var item = await menu.GetItemAsync(request.Id, cancellationToken) ?? throw new NotFoundException("Menu item", request.Id);
        if (item.IsCombo)
            throw new DomainException(ComboRules.ComboOnMenu);
        if (request.Deleted)
            item.Delete();
        else
            item.Restore();
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return MenuItemDto.From(item);
    }
}

// ---- Add-ons ----

// Offered (IsAvailable) or off for a while, and where: the POS, the delivery app.
//
// Recipe: the recipe it sells by (its stock taken by it, its cost its food cost), chosen when given:
// one off the menu, or its own already; another's add-on or dish is refused, never taken from it.
// Null: as it is. Recipe.RecipeId null: none (its old one goes back off the menu, kept).
// SoldOn: the items it is offered with, set on them as given (every item, the categories' items, and
// items by number), and taken off the rest; null: as it is. An item that cannot be without an add-on
// (priced by them, or one required) keeps it, and is named. Never a menu item itself: an add-on is
// sold on the items, by its code A{Id}.
public sealed record SaveAddOnCommand(int? Id, string Name, string? NameAr, decimal Price, bool IsAvailable = true, bool AvailableInPos = true,
    bool AvailableInDelivery = true, AddOnRecipeChoice? Recipe = null, AddOnScopeInput? SoldOn = null) : IRequest<AddOnDto>, IRetryOnConflict;

public sealed record AddOnRecipeChoice(Guid? RecipeId);

public sealed record AddOnScopeInput(bool AllItems, IReadOnlyList<int>? CategoryIds, IReadOnlyList<int>? ItemIds);

internal sealed class SaveAddOnHandler(
    IMenuRepository menu, IRecipeRepository recipes, IApprovalRequestRepository approvals, IUnitOfWork unitOfWork)
    : IRequestHandler<SaveAddOnCommand, AddOnDto>
{
    public async Task<AddOnDto> Handle(SaveAddOnCommand request, CancellationToken cancellationToken)
    {
        var name = request.Name?.Trim() ?? string.Empty;
        if ((await menu.GetAddOnsAsync(cancellationToken)).Any(a => a.Id != request.Id && !a.IsDeleted && string.Equals(a.Name, name, StringComparison.OrdinalIgnoreCase)))
            throw new DomainException($"There is an add-on called {name} already. · توجد إضافة بهذا الاسم.");

        AddOn? existing = null;
        if (request.Id is { } id)
            existing = await menu.GetAddOnAsync(id, cancellationToken) ?? throw new NotFoundException("Add-on", id);

        // Everything checked before anything is saved.
        var chosen = request.Recipe?.RecipeId is { } recipeId ? await ChosenRecipeAsync(recipeId, existing, cancellationToken) : null;
        var items = await menu.GetItemsAsync(cancellationToken);
        var offeredOn = request.SoldOn is { } scope ? await OfferedOnAsync(scope, items, cancellationToken) : null;
        if (existing is not null && offeredOn is not null)
            KeepsWhatItNeeds(existing.Id, offeredOn, items);

        AddOn addOn = existing ?? new AddOn(name, request.NameAr, request.Price);
        await unitOfWork.InTransactionAsync(async () =>
        {
            if (existing is null)
                menu.AddAddOn(addOn);
            else
                addOn.Change(name, request.NameAr, request.Price);
            addOn.SetAvailable(request.IsAvailable);
            addOn.SetChannels(request.AvailableInPos, request.AvailableInDelivery);
            // Saved first: a new one has its number now, which its recipe and its items name it by.
            await unitOfWork.SaveChangesAsync(cancellationToken);

            if (request.Recipe is not null)
                await LinkAsync(addOn, chosen, cancellationToken);
            if (offeredOn is not null)
                Offer(addOn.Id, offeredOn, items);
            await unitOfWork.SaveChangesAsync(cancellationToken);
        }, cancellationToken);

        return AddOnDto.From(addOn, AddOnScope.Of(addOn.Id, items, await menu.GetCategoriesAsync(cancellationToken)));
    }

    // A recipe an add-on can sell by: there, not deleted, not waiting for a manager, and off the menu
    // (or the add-on's own already).
    private async Task<Recipe> ChosenRecipeAsync(Guid recipeId, AddOn? addOn, CancellationToken cancellationToken)
    {
        var recipe = await recipes.GetByIdAsync(recipeId, cancellationToken);
        if (recipe is null || recipe.IsDeleted)
            throw new DomainException("That recipe is no longer there, or was deleted: choose another. · الوصفة غير موجودة أو محذوفة.");
        var own = addOn is not null && recipe.Target == RecipeTarget.ForAddOn(addOn.Id);
        if (recipe.Target is { } target && !own)
        {
            var code = target.Kind == RecipeTargetKind.AddOn ? $"A{target.CatalogItemId}"
                : target.VariantId is { } v ? $"{target.CatalogItemId}-{v}" : $"{target.CatalogItemId}";
            throw new DomainException(
                $"{recipe.Name ?? "That recipe"} already sells {code}: choose a recipe off the menu, or write one for this add-on. · الوصفة مرتبطة بـ {code}: اختر وصفة مستقلة.");
        }
        if (!own && (await approvals.GetPendingAsync(cancellationToken)).Any(r => r.RecordId == recipe.Id))
            throw new DomainException($"{recipe.Name} waits for a manager's approval: link it once that is decided. · الوصفة بانتظار موافقة المدير.");
        return recipe;
    }

    // Its recipe now the one chosen (or none): the one it had goes back off the menu under a name of
    // its own, kept with its ingredients.
    private async Task LinkAsync(AddOn addOn, Recipe? chosen, CancellationToken cancellationToken)
    {
        var target = RecipeTarget.ForAddOn(addOn.Id);
        var current = await recipes.GetByTargetAsync(target, cancellationToken);
        if (current is not null && current.Id == chosen?.Id)
            return;
        if (current is not null)
        {
            current.Unlink(current.Name ?? addOn.Name);
            // Off its target before the chosen one takes it: one active recipe a target.
            await unitOfWork.SaveChangesAsync(cancellationToken);
        }
        chosen?.Define(chosen.Name, chosen.RecipeCategoryId, chosen.PlannedPrice, target);
    }

    // The items it is to be offered with, by number.
    private async Task<HashSet<int>> OfferedOnAsync(AddOnScopeInput scope, IReadOnlyList<MenuItem> items, CancellationToken cancellationToken)
    {
        var live = items.Where(AddOnScope.Offers).ToList();
        if (scope.AllItems)
            return live.Select(i => i.Id).ToHashSet();

        var categories = (await menu.GetCategoriesAsync(cancellationToken)).ToDictionary(c => c.Id);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var categoryId in scope.CategoryIds ?? [])
            names.Add((categories.GetValueOrDefault(categoryId) ?? throw new DomainException($"There is no category {categoryId} on the menu. · القسم غير موجود.")).Name);

        var byId = items.ToDictionary(i => i.Id);
        var chosen = live.Where(i => names.Contains(i.Category)).Select(i => i.Id).ToHashSet();
        foreach (var itemId in scope.ItemIds ?? [])
        {
            var item = byId.GetValueOrDefault(itemId) ?? throw new DomainException($"There is no item {itemId} on the menu. · الصنف {itemId} غير موجود.");
            if (!AddOnScope.Offers(item))
                throw new DomainException($"{item.Name} is {(item.IsCombo ? "a combo: its dishes carry the add-ons" : "deleted")}. · {item.Name} لا يُضاف له.");
            chosen.Add(item.Id);
        }
        return chosen;
    }

    // Taken off an item that cannot be without an add-on (priced by them, or one required) when it is
    // its only one: refused, naming the item, before anything changes.
    private static void KeepsWhatItNeeds(int addOnId, HashSet<int> offeredOn, IReadOnlyList<MenuItem> items)
    {
        var stranded = items.Where(AddOnScope.Offers).FirstOrDefault(i =>
            !offeredOn.Contains(i.Id) && i.AddOnIds.Length == 1 && i.AddOnIds[0] == addOnId && (i.IsPriceBasedOnAddons || i.AddOnsRequired));
        if (stranded is not null)
            throw new DomainException(
                $"{stranded.Name} ({stranded.Id}) {(stranded.IsPriceBasedOnAddons ? "is priced by its add-ons" : "requires an add-on")} and this is its only one: keep it there, or give the item another first. · {stranded.Name} يحتاج إضافة واحدة على الأقل.");
    }

    // On the items chosen (at the end of their list, as the last offered), off the others on the menu.
    private static void Offer(int addOnId, HashSet<int> offeredOn, IReadOnlyList<MenuItem> items)
    {
        KeepsWhatItNeeds(addOnId, offeredOn, items);
        foreach (var item in items.Where(AddOnScope.Offers))
        {
            var has = item.AddOnIds.Contains(addOnId);
            if (offeredOn.Contains(item.Id) && !has)
                item.SetAddOns([.. item.AddOnIds, addOnId]);
            else if (!offeredOn.Contains(item.Id) && has)
                item.SetAddOns(item.AddOnIds.Where(a => a != addOnId));
        }
    }
}

public sealed record SetAddOnDeletedCommand(int Id, bool Deleted) : IRequest<AddOnDto>;

internal sealed class SetAddOnDeletedHandler(IMenuRepository menu, IUnitOfWork unitOfWork) : IRequestHandler<SetAddOnDeletedCommand, AddOnDto>
{
    public async Task<AddOnDto> Handle(SetAddOnDeletedCommand request, CancellationToken cancellationToken)
    {
        var addOn = await menu.GetAddOnAsync(request.Id, cancellationToken) ?? throw new NotFoundException("Add-on", request.Id);
        if (request.Deleted)
            addOn.Delete();
        else
            addOn.Restore();
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return AddOnDto.From(addOn);
    }
}

internal static class MenuChecks
{
    public static async Task<MenuCategory> CategoryAsync(IMenuRepository menu, string? name, CancellationToken cancellationToken)
    {
        var wanted = name?.Trim();
        if (string.IsNullOrEmpty(wanted))
            throw new DomainException("Choose its category.");
        return (await menu.GetCategoriesAsync(cancellationToken)).SingleOrDefault(c => string.Equals(c.Name, wanted, StringComparison.OrdinalIgnoreCase))
            ?? throw new DomainException($"There is no category {wanted}: add it first.");
    }

    public static async Task AddOnsAsync(IMenuRepository menu, IReadOnlyList<int> ids, CancellationToken cancellationToken)
    {
        if (ids.Count == 0)
            return;
        var known = (await menu.GetAddOnsAsync(cancellationToken)).Where(a => !a.IsDeleted).Select(a => a.Id).ToHashSet();
        if (ids.FirstOrDefault(id => !known.Contains(id)) is var missing and not 0)
            throw new DomainException($"There is no add-on {missing}: choose one on the menu.");
    }
}

// ---- Import ----

// A row of a menu sheet: an item, or one of its sizes on a row of its own under the same number
// or name. A category not on the menu is added; an item already there (by its number, or its
// name) is changed; a size is added to it or changed.
public sealed record MenuImportRow(
    int Row, int? Number, string? Name, string? NameAr, string? Category, string? CategoryAr, decimal? Price, string? Size, string? SizeAr,
    decimal? SizePrice);

public sealed record MenuImportResult(int Added, int Updated, int CategoriesAdded, IReadOnlyList<SkippedSheetRow> Skipped);

public sealed record ImportMenuCommand(IReadOnlyList<MenuImportRow> Rows) : IRequest<MenuImportResult>;

internal sealed class ImportMenuHandler(IMenuRepository menu, IUnitOfWork unitOfWork) : IRequestHandler<ImportMenuCommand, MenuImportResult>
{
    public const int MaxRows = 5_000;

    public async Task<MenuImportResult> Handle(ImportMenuCommand request, CancellationToken cancellationToken)
    {
        if (request.Rows.Count == 0)
            throw new DomainException("The sheet has no items on it.");
        if (request.Rows.Count > MaxRows)
            throw new DomainException($"Import {MaxRows:N0} rows at most at a time: split the sheet.");

        var categories = (await menu.GetCategoriesAsync(cancellationToken)).ToDictionary(c => c.Name, StringComparer.OrdinalIgnoreCase);
        var items = (await menu.GetItemsAsync(cancellationToken)).ToDictionary(i => i.Id);
        var byName = items.Values.GroupBy(i => i.Name, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.First(), StringComparer.OrdinalIgnoreCase);
        var nextNumber = await menu.NextItemNumberAsync(cancellationToken);
        var nextOrder = categories.Count == 0 ? 1 : categories.Values.Max(c => c.DisplayOrder) + 1;

        var skipped = new List<SkippedSheetRow>();
        var added = new HashSet<int>();
        var updated = new HashSet<int>();
        var categoriesAdded = 0;
        var sizes = new Dictionary<int, List<(string Name, string? NameAr, decimal Price)>>();

        foreach (var row in request.Rows)
        {
            try
            {
                var name = row.Name?.Trim();
                var item = row.Number is { } number ? items.GetValueOrDefault(number) : null;
                item ??= name is { Length: > 0 } ? byName.GetValueOrDefault(name) : null;
                if (item is { IsCombo: true })
                    throw new DomainException(ComboRules.ComboOnMenu);

                if (item is null)
                {
                    if (string.IsNullOrEmpty(name))
                        throw new DomainException("No item name.");
                    var categoryName = row.Category?.Trim();
                    if (string.IsNullOrEmpty(categoryName))
                        throw new DomainException("No category.");
                    if (!categories.TryGetValue(categoryName, out var category))
                    {
                        category = new MenuCategory(categoryName, row.CategoryAr, nextOrder++);
                        menu.AddCategory(category);
                        categories[category.Name] = category;
                        categoriesAdded++;
                    }

                    var newNumber = row.Number ?? nextNumber;
                    if (row.Number is null)
                        nextNumber++;
                    else if (newNumber >= nextNumber)
                        nextNumber = newNumber + 1;
                    item = new MenuItem(newNumber, name, row.NameAr, category.Name, row.Price ?? 0, false);
                    menu.AddItem(item);
                    items[item.Id] = item;
                    byName[item.Name] = item;
                    added.Add(item.Id);
                }
                else if (!added.Contains(item.Id) && (row.Price is not null || !string.IsNullOrWhiteSpace(row.Category) || !string.IsNullOrWhiteSpace(row.NameAr)))
                {
                    var categoryName = string.IsNullOrWhiteSpace(row.Category) ? item.Category : row.Category.Trim();
                    if (!categories.TryGetValue(categoryName, out var category))
                    {
                        category = new MenuCategory(categoryName, row.CategoryAr, nextOrder++);
                        menu.AddCategory(category);
                        categories[category.Name] = category;
                        categoriesAdded++;
                    }

                    item.Change(name is { Length: > 0 } ? name : item.Name, row.NameAr ?? item.NameAr, category.Name, row.Price ?? item.Price, item.IsPriceBasedOnAddons);
                    updated.Add(item.Id);
                }

                if (!string.IsNullOrWhiteSpace(row.Size))
                {
                    if (!sizes.TryGetValue(item.Id, out var list))
                    {
                        sizes[item.Id] = list = item.Variants.OrderBy(v => v.DisplayOrder).Select(v => (v.Name, v.NameAr, v.Price)).ToList();
                    }
                    var size = (Name: row.Size.Trim(), NameAr: string.IsNullOrWhiteSpace(row.SizeAr) ? null : row.SizeAr.Trim(), Price: row.SizePrice ?? row.Price ?? 0);
                    var at = list.FindIndex(s => string.Equals(s.Name, size.Name, StringComparison.OrdinalIgnoreCase));
                    if (at >= 0)
                        list[at] = size;
                    else
                        list.Add(size);
                    if (!added.Contains(item.Id))
                        updated.Add(item.Id);
                }
            }
            catch (DomainException ex)
            {
                skipped.Add(new SkippedSheetRow(row.Row, row.Name, ex.Message));
            }
        }

        foreach (var (id, list) in sizes)
            items[id].SetVariants(list);

        await unitOfWork.SaveChangesAsync(cancellationToken);
        return new MenuImportResult(added.Count, updated.Count, categoriesAdded, skipped);
    }
}
