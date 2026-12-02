using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using MediatR;
using Costing.Application.Common;
using Costing.Domain.Common;
using Costing.Domain.Menu;
using Costing.Domain.Pos;

namespace Costing.Application.Pos;

// POS (نقطة البيع), in Costing's sidebar: the POS's named discounts, its staff and which of the menu it
// shows, kept here and pulled by the POS (GET api/integrations/pos/config, and its menu) so it works by
// them offline. The menu's names, codes, prices, sizes and add-ons stay the Menu tab's: Menu
// visibility only says what the POS shows.

// ---- Discounts (خصومات نقطة البيع) ----

// Targets: the categories' or items' names, for the list.
public sealed record PosDiscountRuleDto(
    Guid Id, string Code, string NameEn, string? NameAr, PosDiscountType Type, decimal Value, PosDiscountScope Scope, IReadOnlyList<int> CategoryIds,
    IReadOnlyList<int> ItemIds, IReadOnlyList<string> Targets, bool RequiresManagerPin, bool VatOnOriginalPrice, bool IsActive, int SortOrder,
    DateTime UpdatedAtUtc, string UpdatedBy);

public sealed record GetPosDiscountRulesQuery : IRequest<IReadOnlyList<PosDiscountRuleDto>>;

// Added (an id not saved yet) or changed.
public sealed record SavePosDiscountRuleCommand(
    Guid Id, string Code, string NameEn, string? NameAr, PosDiscountType Type, decimal Value, PosDiscountScope Scope, IReadOnlyList<int>? CategoryIds,
    IReadOnlyList<int>? ItemIds, bool RequiresManagerPin, bool VatOnOriginalPrice, bool IsActive, int SortOrder, string By = "")
    : IRequest<PosDiscountRuleDto>, IRetryOnConflict;

// Taken off the list: the POS drops it at its next pull (the checks it was given on keep its name).
public sealed record DeletePosDiscountRuleCommand(Guid Id) : IRequest;

internal sealed class GetPosDiscountRulesHandler(IPosDiscountRuleRepository rules, IMenuRepository menu)
    : IRequestHandler<GetPosDiscountRulesQuery, IReadOnlyList<PosDiscountRuleDto>>
{
    public async Task<IReadOnlyList<PosDiscountRuleDto>> Handle(GetPosDiscountRulesQuery request, CancellationToken cancellationToken)
    {
        var names = await PosMenuNames.LoadAsync(menu, cancellationToken);
        return (await rules.GetAllAsync(cancellationToken)).Select(r => PosDiscountRules.Dto(r, names)).ToList();
    }
}

internal sealed class SavePosDiscountRuleHandler(IPosDiscountRuleRepository rules, IMenuRepository menu, IUnitOfWork unitOfWork)
    : IRequestHandler<SavePosDiscountRuleCommand, PosDiscountRuleDto>
{
    public async Task<PosDiscountRuleDto> Handle(SavePosDiscountRuleCommand request, CancellationToken cancellationToken)
    {
        var names = await PosMenuNames.LoadAsync(menu, cancellationToken);
        var categories = request.Scope == PosDiscountScope.Categories ? (request.CategoryIds ?? []) : [];
        var items = request.Scope == PosDiscountScope.Items ? (request.ItemIds ?? []) : [];
        if (categories.FirstOrDefault(id => !names.Categories.ContainsKey(id)) is var missingCategory and > 0)
            throw new DomainException($"Category {missingCategory} is not on the menu. · القسم غير موجود.");
        if (items.FirstOrDefault(id => !names.Items.ContainsKey(id)) is var missingItem and > 0)
            throw new DomainException($"Item {missingItem} is not on the menu. · الصنف غير موجود.");

        var all = await rules.GetAllAsync(cancellationToken);
        var code = (request.Code ?? string.Empty).Trim().ToUpperInvariant();
        if (all.Any(r => r.Id != request.Id && string.Equals(r.Code, code, StringComparison.OrdinalIgnoreCase)))
            throw new DomainException($"The code {code} is another discount's: choose another. · الكود مستخدم.");

        var rule = all.SingleOrDefault(r => r.Id == request.Id);
        if (rule is null)
        {
            rule = new PosDiscountRule(request.Id, request.Code, request.NameEn, request.NameAr, request.Type, request.Value, request.Scope, categories, items,
                request.RequiresManagerPin, request.VatOnOriginalPrice, request.IsActive, request.SortOrder, request.By);
            rules.Add(rule);
        }
        else
        {
            rule.Change(request.Code, request.NameEn, request.NameAr, request.Type, request.Value, request.Scope, categories, items, request.RequiresManagerPin,
                request.VatOnOriginalPrice, request.IsActive, request.SortOrder, request.By);
        }
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return PosDiscountRules.Dto(rule, names);
    }
}

internal sealed class DeletePosDiscountRuleHandler(IPosDiscountRuleRepository rules, IUnitOfWork unitOfWork) : IRequestHandler<DeletePosDiscountRuleCommand>
{
    public async Task Handle(DeletePosDiscountRuleCommand request, CancellationToken cancellationToken)
    {
        var rule = await rules.GetByIdAsync(request.Id, cancellationToken) ?? throw new NotFoundException(nameof(PosDiscountRule), request.Id);
        rules.Remove(rule);
        await unitOfWork.SaveChangesAsync(cancellationToken);
    }
}

internal static class PosDiscountRules
{
    public static PosDiscountRuleDto Dto(PosDiscountRule r, PosMenuNames names) => new(
        r.Id, r.Code, r.NameEn, r.NameAr, r.Type, r.Value, r.Scope, r.CategoryIds, r.ItemIds,
        r.Scope switch
        {
            PosDiscountScope.Categories => r.CategoryIds.Select(id => names.Categories.TryGetValue(id, out var c) ? c.Name : $"#{id}").ToList(),
            PosDiscountScope.Items => r.ItemIds.Select(id => names.Items.TryGetValue(id, out var i) ? $"{id} {i.Name}" : $"#{id}").ToList(),
            _ => [],
        },
        r.RequiresManagerPin, r.VatOnOriginalPrice, r.IsActive, r.SortOrder, r.UpdatedAtUtc, r.UpdatedBy);
}

// The menu's categories by id and items by number (not deleted), as the discounts name them.
internal sealed record PosMenuNames(IReadOnlyDictionary<int, MenuCategory> Categories, IReadOnlyDictionary<int, MenuItem> Items)
{
    public static async Task<PosMenuNames> LoadAsync(IMenuRepository menu, CancellationToken cancellationToken) => new(
        (await menu.GetCategoriesAsync(cancellationToken)).ToDictionary(c => c.Id),
        (await menu.GetItemsAsync(cancellationToken)).Where(i => !i.IsDeleted).ToDictionary(i => i.Id));
}

// ---- Users (مستخدمو الكاشير) ----

// HasPin: always, once saved; the PIN itself is never sent back.
public sealed record PosUserDto(
    Guid Id, string Name, PosUserRole Role, IReadOnlyList<string>? Permissions, decimal? MaxDiscountPercent, bool IsActive, bool HasPin,
    DateTime PinSetAtUtc, DateTime UpdatedAtUtc, string UpdatedBy);

public sealed record GetPosUsersQuery : IRequest<IReadOnlyList<PosUserDto>>;

// Added (an id not saved yet: a PIN needed) or changed (a PIN given resets it). Permissions: null for
// the role's own. Never the last active manager made something else or deactivated.
public sealed record SavePosUserCommand(
    Guid Id, string Name, PosUserRole Role, IReadOnlyList<string>? Permissions, decimal? MaxDiscountPercent, bool IsActive, string? Pin, string By = "")
    : IRequest<PosUserDto>, IRetryOnConflict;

public static class PosUserRules
{
    public const string LastManager =
        "This is the only active POS manager: make someone else a manager first. · هذا آخر مدير نشط لنقطة البيع: عيّن مديرًا آخر أولاً.";

    public const string PinTaken = "Another member of staff has this PIN: choose another. · الرقم السري مستخدم لموظف آخر.";
}

internal sealed class GetPosUsersHandler(IPosUserRepository users) : IRequestHandler<GetPosUsersQuery, IReadOnlyList<PosUserDto>>
{
    public async Task<IReadOnlyList<PosUserDto>> Handle(GetPosUsersQuery request, CancellationToken cancellationToken) =>
        (await users.GetAllAsync(cancellationToken)).Select(Dto).ToList();

    public static PosUserDto Dto(PosUser u) =>
        new(u.Id, u.Name, u.Role, u.Permissions, u.MaxDiscountPercent, u.IsActive, u.PinHash.Length > 0, u.PinSetAtUtc, u.UpdatedAtUtc, u.UpdatedBy);
}

internal sealed class SavePosUserHandler(IPosUserRepository users, IUnitOfWork unitOfWork) : IRequestHandler<SavePosUserCommand, PosUserDto>
{
    public async Task<PosUserDto> Handle(SavePosUserCommand request, CancellationToken cancellationToken)
    {
        var all = await users.GetAllAsync(cancellationToken);
        var user = all.SingleOrDefault(u => u.Id == request.Id);

        // A PIN finds who it is at the terminal: never two active members of staff with the same one.
        string? pinHash = null;
        if (!string.IsNullOrWhiteSpace(request.Pin))
        {
            var pin = PosPinHash.Check(request.Pin);
            if (all.Any(u => u.Id != request.Id && u.IsActive && PosPinHash.Verify(pin, u.PinHash)))
                throw new DomainException(PosUserRules.PinTaken);
            pinHash = PosPinHash.Hash(pin);
        }

        if (user is null)
        {
            if (pinHash is null)
                throw new DomainException("Give them a PIN: four digits. · الرقم السري 4 أرقام.");
            user = new PosUser(request.Id, request.Name, request.Role, request.Permissions, request.MaxDiscountPercent, pinHash, request.By);
            if (!request.IsActive)
                user.Change(request.Name, request.Role, request.Permissions, request.MaxDiscountPercent, false, request.By);
            users.Add(user);
        }
        else
        {
            // Never the POS left without an active manager of Costing's: demoted or deactivated, another first.
            if (user.IsActiveManager && (request.Role != PosUserRole.Manager || !request.IsActive) && !all.Any(u => u.Id != user.Id && u.IsActiveManager))
                throw new DomainException(PosUserRules.LastManager);
            // Made active again with a PIN someone else has since taken.
            if (!user.IsActive && request.IsActive && pinHash is null && all.Any(u => u.Id != user.Id && u.IsActive && u.PinHash == user.PinHash))
                throw new DomainException(PosUserRules.PinTaken);
            user.Change(request.Name, request.Role, request.Permissions, request.MaxDiscountPercent, request.IsActive, request.By);
            if (pinHash is not null)
                user.SetPin(pinHash, request.By);
        }
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return GetPosUsersHandler.Dto(user);
    }
}

// ---- Menu visibility (ظهور أصناف الكاشير) ----

// The menu as the POS shows it: each category (its order) with its items, their codes, names and
// prices as the Menu tab has them, and whether each is shown on the POS. An item shown in a category
// that is not is not on the POS either.
public sealed record PosVisibilityItemDto(int Code, string Name, string? NameAr, decimal Price, int Sizes, bool PricedByAddOns, bool IsCombo, bool IsAvailable,
    bool ShowOnPos);

public sealed record PosVisibilityCategoryDto(int Id, string Name, string? NameAr, int DisplayOrder, bool ShowOnPos, IReadOnlyList<PosVisibilityItemDto> Items);

public sealed record GetPosMenuVisibilityQuery : IRequest<IReadOnlyList<PosVisibilityCategoryDto>>;

public sealed record SetPosCategoryVisibilityCommand(int CategoryId, bool Show) : IRequest<PosVisibilityCategoryDto>;

public sealed record SetPosItemVisibilityCommand(int Code, bool Show) : IRequest<PosVisibilityItemDto>;

internal sealed class GetPosMenuVisibilityHandler(IMenuRepository menu) : IRequestHandler<GetPosMenuVisibilityQuery, IReadOnlyList<PosVisibilityCategoryDto>>
{
    public async Task<IReadOnlyList<PosVisibilityCategoryDto>> Handle(GetPosMenuVisibilityQuery request, CancellationToken cancellationToken)
    {
        var categories = await menu.GetCategoriesAsync(cancellationToken);
        var items = (await menu.GetItemsAsync(cancellationToken)).Where(i => !i.IsDeleted).ToList();
        return categories.OrderBy(c => c.DisplayOrder).ThenBy(c => c.Name).Select(c => Category(c, items)).ToList();
    }

    public static PosVisibilityCategoryDto Category(MenuCategory c, IReadOnlyList<MenuItem> items) => new(
        c.Id, c.Name, c.NameAr, c.DisplayOrder, c.ShowOnPos,
        items.Where(i => string.Equals(i.Category.Trim(), c.Name.Trim(), StringComparison.OrdinalIgnoreCase)).OrderBy(i => i.Id).Select(Item).ToList());

    public static PosVisibilityItemDto Item(MenuItem i) =>
        new(i.Id, i.Name, i.NameAr, i.Price, i.Variants.Count, i.IsPriceBasedOnAddons, i.IsCombo, i.IsAvailable, i.AvailableInPos);
}

internal sealed class SetPosCategoryVisibilityHandler(IMenuRepository menu, IUnitOfWork unitOfWork)
    : IRequestHandler<SetPosCategoryVisibilityCommand, PosVisibilityCategoryDto>
{
    public async Task<PosVisibilityCategoryDto> Handle(SetPosCategoryVisibilityCommand request, CancellationToken cancellationToken)
    {
        var category = await menu.GetCategoryAsync(request.CategoryId, cancellationToken) ?? throw new NotFoundException(nameof(MenuCategory), request.CategoryId);
        category.SetShowOnPos(request.Show);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        var items = (await menu.GetItemsAsync(cancellationToken)).Where(i => !i.IsDeleted).ToList();
        return GetPosMenuVisibilityHandler.Category(category, items);
    }
}

internal sealed class SetPosItemVisibilityHandler(IMenuRepository menu, IUnitOfWork unitOfWork) : IRequestHandler<SetPosItemVisibilityCommand, PosVisibilityItemDto>
{
    public async Task<PosVisibilityItemDto> Handle(SetPosItemVisibilityCommand request, CancellationToken cancellationToken)
    {
        var item = await menu.GetItemAsync(request.Code, cancellationToken);
        if (item is null || item.IsDeleted)
            throw new NotFoundException(nameof(MenuItem), request.Code);
        item.SetAvailableInPos(request.Show);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return GetPosMenuVisibilityHandler.Item(item);
    }
}

// ---- What the POS pulls (GET api/integrations/pos/config) ----

// A discount as the POS applies it: the categories by their codes (C4) and names (the POS knows its
// categories by name), the items by their numbers. Only active ones are sent.
public sealed record PosConfigDiscountDto(
    Guid Id, string Code, string NameEn, string? NameAr, PosDiscountType Type, decimal Value, PosDiscountScope Scope, IReadOnlyList<string> CategoryCodes,
    IReadOnlyList<string> CategoryNames, IReadOnlyList<int> ItemCodes, bool RequiresManagerPin, bool VatOnOriginalPrice, int SortOrder);

// A member of staff as the POS keeps them: the PIN as its salted hash (PosPinHash), never as typed;
// inactive ones too, so the POS signs them out.
public sealed record PosConfigUserDto(
    Guid Id, string Name, PosUserRole Role, IReadOnlyList<string>? Permissions, decimal? MaxDiscountPercent, string PinHash, bool IsActive);

// Version: what the rest says, as a hash (the ETag): unchanged, the POS has it already.
// ManagesUsers / ManagesDiscounts: Costing keeps them (any saved here): the POS's own screens say so.
public sealed record PosConfigDto(
    string Version, DateTime AtUtc, bool ManagesUsers, bool ManagesDiscounts, IReadOnlyList<PosConfigDiscountDto> Discounts, IReadOnlyList<PosConfigUserDto> Users);

public sealed record GetPosConfigQuery : IRequest<PosConfigDto>;

internal sealed class GetPosConfigHandler(IPosDiscountRuleRepository rules, IPosUserRepository users, IMenuRepository menu)
    : IRequestHandler<GetPosConfigQuery, PosConfigDto>
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { Converters = { new JsonStringEnumConverter() } };

    public async Task<PosConfigDto> Handle(GetPosConfigQuery request, CancellationToken cancellationToken)
    {
        var allRules = await rules.GetAllAsync(cancellationToken);
        var allUsers = await users.GetAllAsync(cancellationToken);
        var categories = (await menu.GetCategoriesAsync(cancellationToken)).ToDictionary(c => c.Id);
        var discounts = allRules.Where(r => r.IsActive).Select(r => new PosConfigDiscountDto(
            r.Id, r.Code, r.NameEn, r.NameAr, r.Type, r.Value, r.Scope, r.CategoryIds.Select(id => $"C{id}").ToList(),
            r.CategoryIds.Select(id => categories.TryGetValue(id, out var c) ? c.Name : null).OfType<string>().ToList(), r.ItemIds, r.RequiresManagerPin,
            r.VatOnOriginalPrice, r.SortOrder)).ToList();
        var staff = allUsers.Select(u => new PosConfigUserDto(u.Id, u.Name, u.Role, u.Permissions, u.MaxDiscountPercent, u.PinHash, u.IsActive)).ToList();
        var (managesUsers, managesDiscounts) = (allUsers.Count > 0, allRules.Count > 0);
        var version = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(
            JsonSerializer.Serialize(new { managesUsers, managesDiscounts, discounts, staff }, Json))))[..16];
        return new PosConfigDto(version, DateTime.UtcNow, managesUsers, managesDiscounts, discounts, staff);
    }
}
