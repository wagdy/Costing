using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Costing.Api.Auth;
using Costing.Application.Access;
using Costing.Application.Common;
using Costing.Application.Menu;
using Costing.Application.Recipes;
using Costing.Application.Sales;
using Costing.Application.Staff;
using Costing.Application.Waste;
using Costing.Domain.Access;
using Costing.Domain.Common;
using Costing.Infrastructure.Excel;
using Costing.Infrastructure.Identity;
using Costing.Infrastructure.Reports;

namespace Costing.Api.Controllers;

// The menu (قائمة الطعام): categories, items and sizes, add-ons. Read wherever recipes and sales
// are worked; changed on Menu.
[ApiController]
[Route("api/menu")]
[Authorize(Policy = Permissions.InventoryView)]
public sealed class MenuController(ISender sender, Costing.Infrastructure.Reports.MenuExportService export) : ControllerBase
{
    private const int MaxImportBytes = 5 * 1024 * 1024;

    [HttpGet]
    [CostingTab(CostingTabs.Menu | CostingTabs.Recipes | CostingTabs.Sales | CostingTabs.Reports | CostingTabs.CostSettings)]
    public Task<MenuDto> GetMenu([FromQuery] bool items = true, CancellationToken cancellationToken = default) =>
        sender.Send(new GetMenuQuery(items), cancellationToken);

    // The menu's items a page at a time, for the Menu screen.
    [HttpGet("items")]
    [CostingTab(CostingTabs.Menu)]
    public Task<MenuItemsPage> GetMenuItems(
        [FromQuery] string? category, [FromQuery] string? search, [FromQuery] bool deleted, [FromQuery] string? sort, [FromQuery] bool descending,
        [FromQuery] int? page, [FromQuery] int? pageSize, CancellationToken cancellationToken) =>
        sender.Send(new GetMenuItemsPageQuery(category, search, deleted, sort, descending, page, pageSize), cancellationToken);

    // Categories are managed from Menu and from Recipes (whose cards are the menu's categories).
    [HttpPost("categories")]
    [CostingTab(CostingTabs.Menu | CostingTabs.Recipes)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<MenuDto> AddCategory(MenuCategoryRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SaveMenuCategoryCommand(null, request.Name, request.NameAr, request.DisplayOrder), cancellationToken);

    [HttpPut("categories/{categoryId:int}")]
    [CostingTab(CostingTabs.Menu | CostingTabs.Recipes)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<MenuDto> UpdateCategory(int categoryId, MenuCategoryRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SaveMenuCategoryCommand(categoryId, request.Name, request.NameAr, request.DisplayOrder), cancellationToken);

    // What deleting it would move: its items (and deleted ones) and the recipes they sell by.
    [HttpGet("categories/{categoryId:int}/usage")]
    [CostingTab(CostingTabs.Menu | CostingTabs.Recipes)]
    public Task<MenuCategoryUsage> CategoryUsage(int categoryId, CancellationToken cancellationToken) =>
        sender.Send(new GetMenuCategoryUsageQuery(categoryId), cancellationToken);

    // moveTo: the category its items (and so their recipes) go to; required while it holds any.
    [HttpDelete("categories/{categoryId:int}")]
    [CostingTab(CostingTabs.Menu | CostingTabs.Recipes)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<MenuDto> DeleteCategory(int categoryId, [FromQuery] int? moveTo, CancellationToken cancellationToken) =>
        sender.Send(new DeleteMenuCategoryCommand(categoryId, moveTo), cancellationToken);

    // A new item: Number, or the next one after the highest.
    [HttpPost("items")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<MenuItemDto> AddItem(MenuItemRequest request, CancellationToken cancellationToken) =>
        sender.Send(request.Command(null), cancellationToken);

    // Recipes off the menu put on it, each a menu item of its name linked to it: sold on Sales from
    // then on, taking its stock by the recipe. The Menu tab's, as it adds items.
    [HttpPost("from-recipes")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<RecipesToMenuResult> AddRecipesToMenu(AddRecipesToMenuRequest request, CancellationToken cancellationToken) =>
        sender.Send(new AddRecipesToMenuCommand(request.Recipes ?? []), cancellationToken);

    [HttpPut("items/{itemId:int}")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<MenuItemDto> UpdateItem(int itemId, MenuItemRequest request, CancellationToken cancellationToken) =>
        sender.Send(request.Command(itemId), cancellationToken);

    [HttpDelete("items/{itemId:int}")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<MenuItemDto> DeleteItem(int itemId, CancellationToken cancellationToken) =>
        sender.Send(new SetMenuItemDeletedCommand(itemId, true), cancellationToken);

    [HttpPost("items/{itemId:int}/restore")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<MenuItemDto> RestoreItem(int itemId, CancellationToken cancellationToken) =>
        sender.Send(new SetMenuItemDeletedCommand(itemId, false), cancellationToken);

    [HttpPost("add-ons")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<AddOnDto> AddAddOn(AddOnRequest request, CancellationToken cancellationToken) =>
        sender.Send(request.Command(null), cancellationToken);

    [HttpPut("add-ons/{addOnId:int}")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<AddOnDto> UpdateAddOn(int addOnId, AddOnRequest request, CancellationToken cancellationToken) =>
        sender.Send(request.Command(addOnId), cancellationToken);

    [HttpDelete("add-ons/{addOnId:int}")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<AddOnDto> DeleteAddOn(int addOnId, CancellationToken cancellationToken) =>
        sender.Send(new SetAddOnDeletedCommand(addOnId, true), cancellationToken);

    [HttpPost("add-ons/{addOnId:int}/restore")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<AddOnDto> RestoreAddOn(int addOnId, CancellationToken cancellationToken) =>
        sender.Send(new SetAddOnDeletedCommand(addOnId, false), cancellationToken);

    [HttpGet("template")]
    [CostingTab(CostingTabs.Menu)]
    public IActionResult Template() => File(MenuWorkbook.Build(), SheetFiles.ContentType, MenuWorkbook.FileName);

    // The menu as it is (not the blank template): items, sizes, prices, recipes, costs, add-ons.
    // deleted: the deleted items and add-ons too.
    [HttpGet("export")]
    [CostingTab(CostingTabs.Menu)]
    public async Task<IActionResult> Export([FromQuery] bool deleted, CancellationToken cancellationToken) =>
        File(await export.BuildAsync(deleted, cancellationToken), ReportWorkbook.ContentType, Costing.Infrastructure.Reports.MenuExportService.FileName);

    [HttpPost("import")]
    [CostingTab(CostingTabs.Menu)]
    [Authorize(Policy = Permissions.InventoryManage)]
    [RequestSizeLimit(MaxImportBytes + 64 * 1024)]
    public async Task<MenuImportResult> Import(IFormFile file, CancellationToken cancellationToken)
    {
        if (file.Length > MaxImportBytes)
            throw new DomainException("The file is larger than 5 MB: a menu's sheet is far smaller. Is it the right file?");
        await using var stream = file.OpenReadStream();
        return await sender.Send(new ImportMenuCommand(MenuWorkbook.Read(stream)), cancellationToken);
    }
}

public sealed record MenuCategoryRequest(string Name, string? NameAr, int? DisplayOrder);

public sealed record MenuItemRequest(
    int? Number, string Name, string? NameAr, string Category, decimal Price, bool IsPriceBasedOnAddons, bool IsAvailable = true,
    IReadOnlyList<MenuSizeInput>? Sizes = null, IReadOnlyList<int>? AddOnIds = null, bool AvailableInPos = true, bool AvailableInDelivery = true,
    bool AddOnsRequired = false, bool AddOnsSingleChoice = false)
{
    public SaveMenuItemCommand Command(int? id) =>
        new(id, Number, Name, NameAr, Category, Price, IsPriceBasedOnAddons, IsAvailable, Sizes, AddOnIds, AvailableInPos, AvailableInDelivery,
            AddOnsRequired, AddOnsSingleChoice);
}

// Recipe and SoldOn: set when given (the add-on dialog), as they are when not (a flag flipped).
public sealed record AddOnRequest(string Name, string? NameAr, decimal Price, bool IsAvailable = true, bool AvailableInPos = true, bool AvailableInDelivery = true,
    AddOnRecipeChoice? Recipe = null, AddOnScopeInput? SoldOn = null)
{
    public SaveAddOnCommand Command(int? id) => new(id, Name, NameAr, Price, IsAvailable, AvailableInPos, AvailableInDelivery, Recipe, SoldOn);
}

public sealed record AddRecipesToMenuRequest(IReadOnlyList<RecipeToMenu>? Recipes);

// Sales (المبيعات): what the menu sold, entered or imported. A void is asked through the
// approvals (deletion-requests, module Sale), as the other voids are.
[ApiController]
[Route("api/sales")]
[Authorize(Policy = Permissions.InventoryView)]
[CostingTab(CostingTabs.Sales)]
public sealed class SalesController(ISender sender, IBusinessCalendar calendar, SalesAnalyticsService analytics) : ControllerBase
{
    private const int MaxImportBytes = 10 * 1024 * 1024;

    // A period's sales, a week to today unless asked.
    [HttpGet]
    public Task<SalesReport> GetSales(
        [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to,
        [FromQuery] Guid? branchId,
        [FromQuery] bool allBranches,
        CancellationToken cancellationToken)
    {
        var today = calendar.BusinessDateOf(DateTime.UtcNow);
        return sender.Send(new GetSalesQuery(from ?? today.AddDays(-6), to ?? today, branchId, allBranches), cancellationToken);
    }

    // ---- Sales Intelligence Hub analytics (read-only) ----

    [HttpGet("analytics/overview")]
    public Task<SalesOverviewAnalytics> GetOverviewAnalytics(
        [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to,
        [FromQuery] Guid? branchId,
        [FromQuery] int? categoryId,
        [FromQuery] string? search,
        CancellationToken cancellationToken)
    {
        var (start, end) = DefaultRange(from, to);
        return analytics.GetOverviewAsync(start, end, branchId, categoryId, search, cancellationToken);
    }

    [HttpGet("analytics/categories")]
    public Task<CategorySalesAnalytics> GetCategoryAnalytics(
        [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to,
        [FromQuery] Guid? branchId,
        [FromQuery] string? search,
        CancellationToken cancellationToken)
    {
        var (start, end) = DefaultRange(from, to);
        return analytics.GetCategoriesAsync(start, end, branchId, search, cancellationToken);
    }

    [HttpGet("analytics/items")]
    public Task<ItemSalesAnalytics> GetItemAnalytics(
        [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to,
        [FromQuery] Guid? branchId,
        [FromQuery] int? categoryId,
        [FromQuery] string? search,
        [FromQuery] string? quadrant,
        [FromQuery] string? abcClass,
        [FromQuery] bool highFoodCostOnly,
        [FromQuery] bool missingRecipeOnly,
        [FromQuery] string? sort,
        [FromQuery] bool descending = true,
        CancellationToken cancellationToken = default)
    {
        var (start, end) = DefaultRange(from, to);
        return analytics.GetItemsAsync(
            start,
            end,
            new SalesItemsFilter(branchId, categoryId, search, quadrant, abcClass, highFoodCostOnly, missingRecipeOnly, sort, descending),
            cancellationToken);
    }

    [HttpGet("analytics/branches")]
    public Task<BranchSalesAnalytics> GetBranchAnalytics(
        [FromQuery] DateOnly? from,
        [FromQuery] DateOnly? to,
        [FromQuery] Guid? branchId,
        CancellationToken cancellationToken)
    {
        var (start, end) = DefaultRange(from, to);
        return analytics.GetBranchesAsync(start, end, branchId, cancellationToken);
    }

    private (DateOnly From, DateOnly To) DefaultRange(DateOnly? from, DateOnly? to)
    {
        var today = calendar.BusinessDateOf(DateTime.UtcNow);
        return (from ?? today.AddDays(-6), to ?? today);
    }

    // Its id is made by the app: a retry after a lost answer records it once.
    [HttpPost]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<SalesReceiptDto> Record(SaleInput sale, CancellationToken cancellationToken) =>
        sender.Send(new RecordSaleCommand(sale, UserClaims.NameOf(User)), cancellationToken);

    // Handed back after it was paid: a line's quantity, or the whole sale with no line named.
    [HttpPost("{saleId:guid}/refund")]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<SalesReceiptDto> Refund(Guid saleId, RefundRequest request, CancellationToken cancellationToken) =>
        sender.Send(new RefundSaleCommand(saleId, request.LinePublicId, request.Quantity, UserClaims.NameOf(User)), cancellationToken);

    // The day's sales summary: each item sold and how many, for its stock. One a day.
    [HttpPost("daily")]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<SalesReceiptDto> RecordDaily(DailySalesRequest request, CancellationToken cancellationToken) =>
        sender.Send(new RecordDailySalesCommand(request.Id, request.Date, request.Lines ?? [], UserClaims.NameOf(User)), cancellationToken);

    // Two columns, the item (from the menu's list) and how many sold, for the day chosen on import.
    [HttpGet("daily/template")]
    public async Task<IActionResult> DailyTemplate(CancellationToken cancellationToken) =>
        File(DailySalesWorkbook.Build(await sender.Send(new GetDailySalesSheetQuery(), cancellationToken)), SheetFiles.ContentType,
            DailySalesWorkbook.FileName);

    [HttpPost("daily/import")]
    [Authorize(Policy = Permissions.InventoryManage)]
    [RequestSizeLimit(MaxImportBytes + 64 * 1024)]
    public async Task<DailySalesImportResult> ImportDaily([FromQuery] DateOnly date, IFormFile file, CancellationToken cancellationToken) =>
        await sender.Send(new ImportDailySalesCommand(date, await ReadAsync(file), UserClaims.NameOf(User)), cancellationToken);

    // Several days in one sheet (استيراد مبيعات متعدد الأيام), each row with its Date: read and checked
    // against the days' order, nothing recorded.
    [HttpPost("daily/bulk-import/preview")]
    [HttpPost("/api/costing/sales/bulk-import-pos/preview")]
    [Authorize(Policy = Permissions.InventoryManage)]
    [RequestSizeLimit(MaxImportBytes + 64 * 1024)]
    public async Task<BulkSalesImport> PreviewBulk(IFormFile file, CancellationToken cancellationToken) =>
        await sender.Send(new PreviewBulkSalesImportQuery(await ReadAsync(file)), cancellationToken);

    // Recorded oldest day first, all of them or none (422 naming what stops it): each day's sales
    // summary and, for a day not started, its end of day as an empty draft.
    [HttpPost("daily/bulk-import")]
    [HttpPost("/api/costing/sales/bulk-import-pos")]
    [Authorize(Policy = Permissions.InventoryManage)]
    [RequestSizeLimit(MaxImportBytes + 64 * 1024)]
    public async Task<BulkSalesImport> ImportBulk(IFormFile file, CancellationToken cancellationToken) =>
        await sender.Send(new BulkImportSalesCommand(await ReadAsync(file), UserClaims.NameOf(User)), cancellationToken);

    private static async Task<IReadOnlyList<DailySaleRow>> ReadAsync(IFormFile file)
    {
        if (file.Length > MaxImportBytes)
            throw new DomainException("The file is larger than 10 MB. · الملف أكبر من 10 ميجابايت.");
        await using var stream = file.OpenReadStream();
        return DailySalesWorkbook.Read(stream);
    }
}

public sealed record DailySalesRequest(Guid Id, DateOnly Date, IReadOnlyList<DailySaleLine>? Lines);

public sealed record RefundRequest(Guid? LinePublicId, int? Quantity);

// Staff (الموظفين): who the safe pays advances and salaries to.
[ApiController]
[Route("api/staff")]
[Authorize(Policy = Permissions.InventoryView)]
public sealed class StaffController(ISender sender) : ControllerBase
{
    // Read where an advance is given: the safe, the daily batch, waste, and the end of the day.
    [HttpGet]
    [CostingTab(CostingTabs.Financials | CostingTabs.Purchases | CostingTabs.Waste | CostingTabs.EndOfDay)]
    public Task<IReadOnlyList<StaffMemberDto>> GetStaff(CancellationToken cancellationToken) => sender.Send(new GetStaffQuery(), cancellationToken);

    [HttpPut("{staffId:guid}")]
    [CostingTab(CostingTabs.Financials)]
    [Authorize(Policy = Permissions.InventoryManage)]
    public Task<StaffMemberDto> Save(Guid staffId, StaffMemberRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SaveStaffMemberCommand(staffId, request.Name, request.JobTitle, request.IsActive), cancellationToken);
}

public sealed record StaffMemberRequest(string Name, string? JobTitle, bool IsActive = true);

// Permissions (الصلاحيات): the sections each user works, a manager's to give.
[ApiController]
[Route("api/access")]
[Authorize(Policy = Permissions.UsersManage)]
public sealed class AccessController(ISender sender, UserDirectory users) : ControllerBase
{
    [HttpGet]
    public async Task<IReadOnlyList<UserTabsDto>> GetAll(CancellationToken cancellationToken) =>
        await sender.Send(new GetUserTabsQuery(await AccountsAsync(cancellationToken)), cancellationToken);

    // Tabs: the sections, by name; none sent (null), back to the role's own.
    [HttpPut("{userId}")]
    public async Task<UserTabsDto> Set(string userId, SetTabsRequest request, CancellationToken cancellationToken)
    {
        var user = (await AccountsAsync(cancellationToken)).SingleOrDefault(u => u.Id == userId) ?? throw new NotFoundException("User", userId);
        return await sender.Send(new SetUserTabsCommand(user, request.Tabs is null ? null : CostingTabSet.Join(request.Tabs), UserClaims.NameOf(User)),
            cancellationToken);
    }

    private async Task<IReadOnlyList<UserAccountRef>> AccountsAsync(CancellationToken cancellationToken) =>
        (await users.GetAllAsync(cancellationToken)).Where(u => u.IsActive).Select(u => new UserAccountRef(u.Id, u.FullName, u.Role)).ToList();
}

public sealed record SetTabsRequest(IReadOnlyList<CostingTabs>? Tabs);

// Breakage (كسر) entered on Waste. Its void is asked through the approvals (module Breakage).
[ApiController]
[Route("api/costing/breakage")]
[Authorize(Policy = Permissions.InventoryManage)]
[CostingTab(CostingTabs.Waste)]
public sealed class BreakageController(ISender sender) : ControllerBase
{
    [HttpPost]
    public Task<BreakageEntryDto> Record(BreakageRequest request, CancellationToken cancellationToken) =>
        sender.Send(new RecordBreakageCommand(
            request.Id, request.Date, request.Description, request.Quantity, request.UnitCost, request.EmployeeId, request.Notes, UserClaims.NameOf(User)),
            cancellationToken);
}

public sealed record BreakageRequest(Guid Id, DateOnly Date, string Description, int Quantity, decimal? UnitCost, Guid? EmployeeId, string? Notes);

internal static class SheetFiles
{
    public const string ContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
}
