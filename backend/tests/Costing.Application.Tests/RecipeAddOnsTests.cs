using Costing.Application.Menu;
using Costing.Application.RawMaterials;
using Costing.Application.Recipes;
using Costing.Domain.Common;
using Costing.Domain.RawMaterials;
using Costing.Domain.Recipes;

namespace Costing.Application.Tests;

// An add-on made from a recipe (the Add-on dialog): the recipe it sells by linked to it, so each one
// sold takes its stock by it, offered on the categories and items chosen, and never a menu item of
// its own. And a menu category managed safely: deleted only empty, or with every item moved first.
public class RecipeAddOnsTests
{
    private readonly TestCosting _costing = new();

    private async Task<(Guid Fries, Guid Sauce, int Mains)> SeedAsync()
    {
        var potato = (await _costing.Send(new CreateRawMaterialCommand("Potato", UnitOfMeasure.Gram, CostPerPurchaseUnit: 20))).Id;
        var kitchen = Guid.NewGuid();
        await _costing.Send(new SaveRecipeCategoryCommand(kitchen, "Sides"));
        var fries = await _costing.Send(new SaveRecipeCommand(null, "Extra fries", null, null, null, 1, [new RecipeIngredientDto(potato, 200)], kitchen));
        var sauce = await _costing.Send(new SaveRecipeCommand(null, "Garlic sauce", null, null, null, 1, [new RecipeIngredientDto(potato, 10)], kitchen));
        var mains = (await _costing.Send(new GetMenuQuery())).Categories.Single(c => c.Name == "Mains").Id;
        return (fries.Id, sauce.Id, mains);
    }

    private async Task<Recipe> RecipeOf(Guid id) => (await _costing.Inventory.Recipes.GetByIdAsync(id, TestContext.Current.CancellationToken))!;

    [Fact]
    public async Task A_recipe_off_the_menu_becomes_an_add_ons_sold_on_the_items_chosen_and_never_a_menu_item()
    {
        var (fries, sauce, mains) = await SeedAsync();
        var itemsBefore = (await _costing.Send(new GetMenuQuery())).Items.Count;

        var addOn = await _costing.Send(new SaveAddOnCommand(null, "Extra fries", "بطاطس إضافية", 20,
            Recipe: new AddOnRecipeChoice(fries), SoldOn: new AddOnScopeInput(false, [mains], null)));

        // Linked: its recipe sells it now, off the menu no longer.
        Assert.Equal(RecipeTarget.ForAddOn(addOn.Id), (await RecipeOf(fries)).Target);
        var menu = await _costing.Send(new GetMenuQuery());
        Assert.All(menu.Items, i => Assert.Contains(addOn.Id, i.AddOnIds));
        Assert.Equal(itemsBefore, menu.Items.Count);
        Assert.DoesNotContain(menu.Items, i => i.Name == "Extra fries");
        var soldOn = menu.AddOns.Single(a => a.Id == addOn.Id).SoldOn!;
        Assert.True(soldOn.AllItems);
        // The burger's cheese stays where it was, first.
        Assert.Equal([TestCosting.Cheese, addOn.Id], menu.Items.Single(i => i.Id == TestCosting.Burger).AddOnIds);

        // Another recipe for it: the first goes back off the menu, kept with its name; on the burger only.
        addOn = await _costing.Send(new SaveAddOnCommand(addOn.Id, "Extra fries", "بطاطس إضافية", 25,
            Recipe: new AddOnRecipeChoice(sauce), SoldOn: new AddOnScopeInput(false, null, [TestCosting.Burger])));
        Assert.Equal((null, "Extra fries"), ((await RecipeOf(fries)).Target, (await RecipeOf(fries)).Name));
        Assert.Equal(RecipeTarget.ForAddOn(addOn.Id), (await RecipeOf(sauce)).Target);
        Assert.Equal([TestCosting.Burger], addOn.SoldOn!.ItemIds);
        Assert.Equal((1, 25m), (addOn.SoldOn.Items, addOn.Price));
        menu = await _costing.Send(new GetMenuQuery());
        Assert.DoesNotContain(addOn.Id, menu.Items.Single(i => i.Id == TestCosting.Shawarma).AddOnIds);

        // A flag flipped (no recipe, no scope given): both as they are.
        await _costing.Send(new SaveAddOnCommand(addOn.Id, "Extra fries", "بطاطس إضافية", 25, IsAvailable: false));
        Assert.Equal(RecipeTarget.ForAddOn(addOn.Id), (await RecipeOf(sauce)).Target);
        Assert.Contains(addOn.Id, (await _costing.Send(new GetMenuQuery())).Items.Single(i => i.Id == TestCosting.Burger).AddOnIds);
    }

    [Fact]
    public async Task A_dishs_recipe_or_another_add_ons_is_never_taken_and_nothing_is_saved()
    {
        var (fries, _, _) = await SeedAsync();
        var beef = _costing.Inventory.Stock("Beef", UnitOfMeasure.Gram, 1_000);
        await _costing.Send(new SetRecipeCommand(RecipeTargetKind.MenuItem, TestCosting.Burger, null, [new(beef.Id, 150)]));
        var burgerRecipe = (await _costing.Inventory.Recipes.GetByTargetAsync(RecipeTarget.ForMenuItem(TestCosting.Burger), TestContext.Current.CancellationToken))!;
        var addOnsBefore = (await _costing.Send(new GetMenuQuery())).AddOns.Count;

        var refused = await Assert.ThrowsAsync<DomainException>(() =>
            _costing.Send(new SaveAddOnCommand(null, "Beef patty", null, 40, Recipe: new AddOnRecipeChoice(burgerRecipe.Id))));
        Assert.Contains($"already sells {TestCosting.Burger}", refused.Message);
        Assert.Equal(addOnsBefore, (await _costing.Send(new GetMenuQuery())).AddOns.Count);
        Assert.Equal(RecipeTarget.ForMenuItem(TestCosting.Burger), (await RecipeOf(burgerRecipe.Id)).Target);

        var first = await _costing.Send(new SaveAddOnCommand(null, "Extra fries", null, 20, Recipe: new AddOnRecipeChoice(fries)));
        Assert.Contains($"already sells A{first.Id}", (await Assert.ThrowsAsync<DomainException>(() =>
            _costing.Send(new SaveAddOnCommand(null, "Fries again", null, 20, Recipe: new AddOnRecipeChoice(fries))))).Message);
    }

    [Fact]
    public async Task An_item_that_cannot_be_without_an_add_on_keeps_its_only_one()
    {
        var (fries, _, _) = await SeedAsync();
        var addOn = await _costing.Send(new SaveAddOnCommand(null, "Extra fries", null, 20, Recipe: new AddOnRecipeChoice(fries),
            SoldOn: new AddOnScopeInput(true, null, null)));
        // A kilo of grill priced by its add-ons, the fries its only one.
        await _costing.Send(new SaveMenuItemCommand(null, 500, "Grill by the kilo", null, "Mains", 0, true, true, null, [addOn.Id]));

        var refused = await Assert.ThrowsAsync<DomainException>(() => _costing.Send(new SaveAddOnCommand(addOn.Id, "Extra fries", null, 20,
            SoldOn: new AddOnScopeInput(false, null, [TestCosting.Burger]))));
        Assert.Contains("Grill by the kilo (500) is priced by its add-ons", refused.Message);
        Assert.Contains(addOn.Id, (await _costing.Send(new GetMenuQuery())).Items.Single(i => i.Id == 500).AddOnIds);
        Assert.True((await _costing.Send(new GetMenuQuery())).AddOns.Single(a => a.Id == addOn.Id).SoldOn!.AllItems);
    }

    [Fact]
    public async Task A_category_holding_items_is_deleted_only_once_every_item_deleted_or_not_has_moved_with_its_recipe()
    {
        var beef = _costing.Inventory.Stock("Beef", UnitOfMeasure.Gram, 1_000);
        await _costing.Send(new SetRecipeCommand(RecipeTargetKind.MenuItem, TestCosting.Burger, null, [new(beef.Id, 150)]));
        var menu = await _costing.Send(new SaveMenuCategoryCommand(null, "Grill", "مشويات", 5));
        var grill = menu.Categories.Single(c => c.Name == "Grill");
        Assert.Equal(("مشويات", 5), (grill.NameAr, grill.DisplayOrder));
        // Renamed in both languages and moved: its items keep up.
        menu = await _costing.Send(new SaveMenuCategoryCommand(grill.Id, "Grills", "المشويات", 2));
        Assert.Equal(("Grills", "المشويات", 2), (menu.Categories.Single(c => c.Id == grill.Id).Name, menu.Categories.Single(c => c.Id == grill.Id).NameAr,
            menu.Categories.Single(c => c.Id == grill.Id).DisplayOrder));

        var mains = menu.Categories.Single(c => c.Name == "Mains");
        await _costing.Send(new SetMenuItemDeletedCommand(TestCosting.Shawarma, true));
        var usage = await _costing.Send(new GetMenuCategoryUsageQuery(mains.Id));
        Assert.Equal((1, 1, 1, false), (usage.Items, usage.DeletedItems, usage.Recipes, usage.IsSystem));

        var refused = await Assert.ThrowsAsync<DomainException>(() => _costing.Send(new DeleteMenuCategoryCommand(mains.Id)));
        Assert.Contains("Mains has 1 item (and 1 deleted) and 1 recipe: choose the category they move to", refused.Message);
        await Assert.ThrowsAsync<DomainException>(() => _costing.Send(new DeleteMenuCategoryCommand(mains.Id, mains.Id)));

        menu = await _costing.Send(new DeleteMenuCategoryCommand(mains.Id, grill.Id));
        Assert.DoesNotContain(menu.Categories, c => c.Name == "Mains");
        Assert.All(menu.Items, i => Assert.Equal("Grills", i.Category));
        Assert.Equal(1, menu.Categories.Single(c => c.Id == grill.Id).Items);
        // The burger's recipe still sells it, in its new category.
        Assert.NotNull(await _costing.Inventory.Recipes.GetByTargetAsync(RecipeTarget.ForMenuItem(TestCosting.Burger), TestContext.Current.CancellationToken));

        // Empty: deleted at once.
        menu = await _costing.Send(new SaveMenuCategoryCommand(null, "Desserts", null, null));
        menu = await _costing.Send(new DeleteMenuCategoryCommand(menu.Categories.Single(c => c.Name == "Desserts").Id));
        Assert.DoesNotContain(menu.Categories, c => c.Name == "Desserts");
    }
}
