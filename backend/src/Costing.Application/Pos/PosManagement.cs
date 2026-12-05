using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using MediatR;
using Costing.Application.Common;
using Costing.Application.Integrations;
using Costing.Domain.Common;
using Costing.Domain.Integrations;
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

// HasPin / HasPassword: the PIN and password themselves are never sent back.
public sealed record PosUserDto(
    Guid Id, string Name, PosUserRole Role, IReadOnlyList<string>? Permissions, decimal? MaxDiscountPercent, bool IsActive, bool HasPin,
    DateTime PinSetAtUtc, DateTime UpdatedAtUtc, string UpdatedBy,
    Guid? HrEmployeeId = null, string? EmployeeCode = null, string? Department = null,
    string? Email = null, bool HasPassword = false, DateTime? PasswordSetAtUtc = null, string? ExternalPosUserId = null);

public sealed record PosHrEmployeeDto(
    Guid HrEmployeeId, string Name, string? Code, string? Department, string? Branch, bool HasPosAccount, string? PosUserName);

public sealed record PosHrEmployeesDto(
    IReadOnlyList<PosHrEmployeeDto> Employees, string Source, string? Message, DateTime? SyncedAtUtc);

public sealed record PosPermissionSchemaDto(
    IReadOnlyList<PosPermissionGroup> Groups,
    IReadOnlyDictionary<string, IReadOnlyList<string>> RoleDefaults);

public sealed record GetPosUsersQuery : IRequest<IReadOnlyList<PosUserDto>>;

public sealed record GetPosHrEmployeesQuery(bool Refresh = false) : IRequest<PosHrEmployeesDto>;

public sealed record GetPosPermissionSchemaQuery : IRequest<PosPermissionSchemaDto>;

// HR-backed creation (POST /api/pos/users): picks an active employee from HR, prevents duplicates,
// and persists their HR identity, granular permissions, discount limit and salted PIN hash.
public sealed record CreatePosUserFromHrCommand(
    Guid HrEmployeeId, PosUserRole Role, IReadOnlyList<string>? Permissions, decimal? MaxDiscountPercent, bool IsActive, string? Pin, string By = "",
    string? Email = null, string? Password = null)
    : IRequest<PosUserDto>, IRetryOnConflict;

// Added (an id not saved yet: a PIN needed) or changed (a PIN given resets it). Permissions: null for
// the role's own. Never the last active manager made something else or deactivated.
public sealed record SavePosUserCommand(
    Guid Id, string Name, PosUserRole Role, IReadOnlyList<string>? Permissions, decimal? MaxDiscountPercent, bool IsActive, string? Pin, string By = "",
    Guid? HrEmployeeId = null, string? EmployeeCode = null, string? Department = null, string? Email = null, string? Password = null)
    : IRequest<PosUserDto>, IRetryOnConflict;

public sealed record SetPosUserPinCommand(Guid Id, string Pin, string By = "") : IRequest<PosUserDto>, IRetryOnConflict;

public sealed record SetPosUserPasswordCommand(Guid Id, string? Email, string? Password, string By = "") : IRequest<PosUserDto>, IRetryOnConflict;

// Idempotent, non-destructive bootstrap import of existing local POS users (POST api/integrations/pos/users/import).
public sealed record ImportPosUserItem(
    string? ExternalId,
    string Name,
    string? Email,
    string Role,
    Guid? HrEmployeeId,
    string? EmployeeCode,
    string? Department,
    IReadOnlyList<string>? Permissions,
    decimal? MaxDiscountPercent,
    string? PinHash,
    string? PasswordHash,
    bool IsActive);

public sealed record ImportPosUsersCommand(IReadOnlyList<ImportPosUserItem> Users, string By = "POS import")
    : IRequest<ImportPosUsersResultDto>, IRetryOnConflict;

public sealed record ImportPosUsersResultDto(int Imported, int Backfilled, int Skipped, int Total);

public static class PosUserRules
{
    public const string LastManager =
        "This is the only active POS manager: make someone else a manager first. · هذا آخر مدير نشط لنقطة البيع: عيّن مديرًا آخر أولاً.";

    public const string PinTaken = "Another member of staff has this PIN: choose another. · الرقم السري مستخدم لموظف آخر.";

    public const string EmailTaken = "Another POS user already has this email address. · البريد الإلكتروني مستخدم لموظف آخر.";

    public const string EmailRequiredForPassword =
        "Enter an email address to sign in with a password. · أدخل البريد الإلكتروني لتفعيل تسجيل الدخول بكلمة المرور.";

    public const string HrEmployeeRequired =
        "Choose an employee from HR. · اختر موظفاً من شؤون العاملين.";

    public const string HrEmployeeNotFound =
        "That employee is not on HR's list of active staff. · الموظف غير موجود في قائمة الموظفين النشطين بشؤون العاملين.";

    public const string HrEmployeeAlreadyHasAccount =
        "This HR employee already has a POS account. · هذا الموظف لديه حساب نقطة بيع بالفعل.";

    public const string HrNotLinked =
        "Switch HR on (Settings → HR Integration) to add staff from it. · فعّل الربط مع الموارد البشرية من الإعدادات لإضافة الموظفين.";
}

internal sealed class GetPosUsersHandler(IPosUserRepository users) : IRequestHandler<GetPosUsersQuery, IReadOnlyList<PosUserDto>>
{
    public async Task<IReadOnlyList<PosUserDto>> Handle(GetPosUsersQuery request, CancellationToken cancellationToken) =>
        (await users.GetAllAsync(cancellationToken)).Select(Dto).ToList();

    public static PosUserDto Dto(PosUser u) =>
        new(u.Id, u.Name, u.Role, u.Permissions, u.MaxDiscountPercent, u.IsActive, u.HasPin, u.PinSetAtUtc, u.UpdatedAtUtc, u.UpdatedBy,
            u.HrEmployeeId, u.EmployeeCode, u.Department, u.Email, u.HasPassword, u.PasswordSetAtUtc, u.ExternalPosUserId);
}

internal sealed class GetPosPermissionSchemaHandler : IRequestHandler<GetPosPermissionSchemaQuery, PosPermissionSchemaDto>
{
    private static readonly PosPermissionSchemaDto Schema = new(
        PosPermissions.Groups,
        PosPermissions.RoleDefaults.ToDictionary(kv => kv.Key.ToString(), kv => kv.Value, StringComparer.Ordinal));

    public Task<PosPermissionSchemaDto> Handle(GetPosPermissionSchemaQuery request, CancellationToken cancellationToken) =>
        Task.FromResult(Schema);
}

internal static class PosHrDirectory
{
    public static async Task<(IReadOnlyList<HrEmployeeRecord> Active, string Source, string? Message, DateTime? SyncedAtUtc)> LoadAsync(
        IHrLinkStore links, IHrKeyProtector protector, IHrGateway gateway, ISyncedEmployeeRepository synced, CancellationToken cancellationToken)
    {
        var link = await links.GetAsync(cancellationToken);
        if (!link.IsReady)
            return ([], "NotLinked", PosUserRules.HrNotLinked, link.EmployeesSyncedAtUtc);

        string? failure = null;
        if (link.BaseUrl is { } url && link.HrKeyProtected is { } protectedKey && protector.Unprotect(protectedKey) is { } key)
        {
            try
            {
                var live = await gateway.EmployeesAsync(url, key, cancellationToken);
                var active = live
                    .Where(e => e.IsActive && e.EmployeeId != Guid.Empty && !string.IsNullOrWhiteSpace(e.FullName))
                    .DistinctBy(e => e.EmployeeId)
                    .OrderBy(e => e.FullName, StringComparer.OrdinalIgnoreCase)
                    .ToList();
                return (active, "Live", null, DateTime.UtcNow);
            }
            catch (Exception ex) when (ex is HrRefusedException or HrUnavailableException)
            {
                failure = ex.Message;
            }
        }
        else
        {
            failure = "HR's key could not be read back: paste it again in Settings → HR Integration. · أعد لصق مفتاح الموارد البشرية.";
        }

        var cached = (await synced.GetAllAsync(cancellationToken))
            .Where(e => e.IsActive && e.HrEmployeeId != Guid.Empty)
            .OrderBy(e => e.FullName, StringComparer.OrdinalIgnoreCase)
            .Select(e => new HrEmployeeRecord(e.HrEmployeeId, e.Code, e.FullName, e.Department, e.Branch, e.IsActive))
            .ToList();
        if (cached.Count > 0)
            return (cached, "Cached", $"Showing the last synced HR list because HR could not be reached ({failure}). · عرض آخر قائمة محفوظة لتعذر الاتصال بشؤون العاملين.", link.EmployeesSyncedAtUtc);
        return ([], "Unreachable", $"HR's employees could not be loaded: {failure} · تعذر تحميل الموظفين من شؤون العاملين.", link.EmployeesSyncedAtUtc);
    }
}

internal sealed class GetPosHrEmployeesHandler(
    IHrLinkStore links, IHrKeyProtector protector, IHrGateway gateway, ISyncedEmployeeRepository synced, IPosUserRepository users)
    : IRequestHandler<GetPosHrEmployeesQuery, PosHrEmployeesDto>
{
    public async Task<PosHrEmployeesDto> Handle(GetPosHrEmployeesQuery request, CancellationToken cancellationToken)
    {
        var (active, source, message, syncedAtUtc) = await PosHrDirectory.LoadAsync(links, protector, gateway, synced, cancellationToken);
        var existingByHr = (await users.GetAllAsync(cancellationToken))
            .Where(u => u.HrEmployeeId is not null)
            .GroupBy(u => u.HrEmployeeId!.Value)
            .ToDictionary(g => g.Key, g => g.First());

        var rows = active.Select(e =>
        {
            var linked = existingByHr.TryGetValue(e.EmployeeId, out var u);
            return new PosHrEmployeeDto(e.EmployeeId, e.FullName.Trim(), e.Code, e.Department, e.Branch, linked, linked ? u!.Name : null);
        }).ToList();

        return new PosHrEmployeesDto(rows, source, message, syncedAtUtc);
    }
}

internal sealed class CreatePosUserFromHrHandler(
    IHrLinkStore links, IHrKeyProtector protector, IHrGateway gateway, ISyncedEmployeeRepository synced, IPosUserRepository users, IUnitOfWork unitOfWork)
    : IRequestHandler<CreatePosUserFromHrCommand, PosUserDto>
{
    public async Task<PosUserDto> Handle(CreatePosUserFromHrCommand request, CancellationToken cancellationToken)
    {
        if (request.HrEmployeeId == Guid.Empty)
            throw new DomainException(PosUserRules.HrEmployeeRequired);

        var all = await users.GetAllAsync(cancellationToken);
        if (all.Any(u => u.HrEmployeeId == request.HrEmployeeId))
            throw new ConflictException(PosUserRules.HrEmployeeAlreadyHasAccount);

        var (active, _, _, _) = await PosHrDirectory.LoadAsync(links, protector, gateway, synced, cancellationToken);
        var employee = active.FirstOrDefault(e => e.EmployeeId == request.HrEmployeeId);
        if (employee is null)
        {
            var cached = (await synced.GetAllAsync(cancellationToken))
                .FirstOrDefault(e => e.IsActive && e.HrEmployeeId == request.HrEmployeeId);
            if (cached is not null)
                employee = new HrEmployeeRecord(cached.HrEmployeeId, cached.Code, cached.FullName, cached.Department, cached.Branch, cached.IsActive);
        }
        if (employee is null)
            throw new DomainException(PosUserRules.HrEmployeeNotFound);

        if (string.IsNullOrWhiteSpace(request.Pin))
            throw new DomainException("Give them a PIN: four digits. · الرقم السري 4 أرقام.");

        var pin = PosPinHash.Check(request.Pin);
        if (all.Any(u => u.IsActive && PosPinHash.Verify(pin, u.PinHash)))
            throw new DomainException(PosUserRules.PinTaken);
        var pinHash = PosPinHash.Hash(pin);

        var user = new PosUser(
            Guid.NewGuid(), employee.FullName, request.Role, request.Permissions, request.MaxDiscountPercent, pinHash, request.By,
            employee.EmployeeId, employee.Code, employee.Department);
        if (!request.IsActive)
            user.Change(employee.FullName, request.Role, request.Permissions, request.MaxDiscountPercent, false, request.By);

        if (!string.IsNullOrWhiteSpace(request.Email))
        {
            var trimmedEmail = request.Email.Trim();
            if (all.Any(u => string.Equals(u.Email, trimmedEmail, StringComparison.OrdinalIgnoreCase)))
                throw new DomainException(PosUserRules.EmailTaken);
            user.SetEmail(trimmedEmail, request.By);
        }
        if (!string.IsNullOrWhiteSpace(request.Password))
        {
            if (string.IsNullOrWhiteSpace(user.Email))
                throw new DomainException(PosUserRules.EmailRequiredForPassword);
            user.SetPasswordHash(PosPasswordHash.Hash(request.Password), request.By);
        }

        users.Add(user);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return GetPosUsersHandler.Dto(user);
    }
}

internal sealed class SavePosUserHandler(IPosUserRepository users, IUnitOfWork unitOfWork) : IRequestHandler<SavePosUserCommand, PosUserDto>
{
    public async Task<PosUserDto> Handle(SavePosUserCommand request, CancellationToken cancellationToken)
    {
        var all = await users.GetAllAsync(cancellationToken);
        var user = all.SingleOrDefault(u => u.Id == request.Id);

        if (request.HrEmployeeId is { } requestedHrId)
        {
            if (requestedHrId == Guid.Empty)
                throw new DomainException(PosUserRules.HrEmployeeRequired);
            if (all.Any(u => u.Id != request.Id && u.HrEmployeeId == requestedHrId))
                throw new ConflictException(PosUserRules.HrEmployeeAlreadyHasAccount);
        }

        if (!string.IsNullOrWhiteSpace(request.Email))
        {
            var trimmedEmail = request.Email.Trim();
            if (all.Any(u => u.Id != request.Id && string.Equals(u.Email, trimmedEmail, StringComparison.OrdinalIgnoreCase)))
                throw new DomainException(PosUserRules.EmailTaken);
        }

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
            user = new PosUser(request.Id, request.Name, request.Role, request.Permissions, request.MaxDiscountPercent, pinHash, request.By,
                request.HrEmployeeId, request.EmployeeCode, request.Department);
            if (!request.IsActive)
                user.Change(request.Name, request.Role, request.Permissions, request.MaxDiscountPercent, false, request.By);
            if (!string.IsNullOrWhiteSpace(request.Email))
                user.SetEmail(request.Email, request.By);
            if (!string.IsNullOrWhiteSpace(request.Password))
            {
                if (string.IsNullOrWhiteSpace(user.Email))
                    throw new DomainException(PosUserRules.EmailRequiredForPassword);
                user.SetPasswordHash(PosPasswordHash.Hash(request.Password), request.By);
            }
            users.Add(user);
        }
        else
        {
            // Never the POS left without an active manager of Costing's: demoted or deactivated, another first.
            if (user.IsActiveManager && (request.Role != PosUserRole.Manager || !request.IsActive) && !all.Any(u => u.Id != user.Id && u.IsActiveManager))
                throw new DomainException(PosUserRules.LastManager);
            // Made active again with a PIN someone else has since taken.
            if (!user.IsActive && request.IsActive && pinHash is null && user.HasPin && all.Any(u => u.Id != user.Id && u.IsActive && u.PinHash == user.PinHash))
                throw new DomainException(PosUserRules.PinTaken);
            var effectiveName = user.HrEmployeeId is not null && string.IsNullOrWhiteSpace(request.Name) ? user.Name : request.Name;
            user.Change(effectiveName, request.Role, request.Permissions, request.MaxDiscountPercent, request.IsActive, request.By);
            if (request.HrEmployeeId is { } hrId && user.HrEmployeeId is null)
                user.LinkHr(hrId, request.EmployeeCode, request.Department, request.By);
            if (pinHash is not null)
                user.SetPin(pinHash, request.By);
            // Preserve existing Email/PasswordHash when omitted; update only when explicitly provided.
            if (request.Email is not null)
                user.SetEmail(request.Email, request.By);
            if (!string.IsNullOrWhiteSpace(request.Password))
            {
                if (string.IsNullOrWhiteSpace(user.Email))
                    throw new DomainException(PosUserRules.EmailRequiredForPassword);
                user.SetPasswordHash(PosPasswordHash.Hash(request.Password), request.By);
            }
        }
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return GetPosUsersHandler.Dto(user);
    }
}

internal sealed class SetPosUserPinHandler(IPosUserRepository users, IUnitOfWork unitOfWork) : IRequestHandler<SetPosUserPinCommand, PosUserDto>
{
    public async Task<PosUserDto> Handle(SetPosUserPinCommand request, CancellationToken cancellationToken)
    {
        var all = await users.GetAllAsync(cancellationToken);
        var user = all.SingleOrDefault(u => u.Id == request.Id) ?? throw new NotFoundException(nameof(PosUser), request.Id);
        var pin = PosPinHash.Check(request.Pin);
        if (all.Any(u => u.Id != user.Id && u.IsActive && PosPinHash.Verify(pin, u.PinHash)))
            throw new DomainException(PosUserRules.PinTaken);
        user.SetPin(PosPinHash.Hash(pin), request.By);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return GetPosUsersHandler.Dto(user);
    }
}

internal sealed class SetPosUserPasswordHandler(IPosUserRepository users, IUnitOfWork unitOfWork) : IRequestHandler<SetPosUserPasswordCommand, PosUserDto>
{
    public async Task<PosUserDto> Handle(SetPosUserPasswordCommand request, CancellationToken cancellationToken)
    {
        var all = await users.GetAllAsync(cancellationToken);
        var user = all.SingleOrDefault(u => u.Id == request.Id) ?? throw new NotFoundException(nameof(PosUser), request.Id);

        if (request.Email is not null)
        {
            var trimmed = request.Email.Trim();
            if (trimmed.Length > 0 && all.Any(u => u.Id != user.Id && string.Equals(u.Email, trimmed, StringComparison.OrdinalIgnoreCase)))
                throw new DomainException(PosUserRules.EmailTaken);
            user.SetEmail(trimmed.Length == 0 ? null : trimmed, request.By);
        }

        if (!string.IsNullOrWhiteSpace(request.Password))
        {
            if (string.IsNullOrWhiteSpace(user.Email))
                throw new DomainException(PosUserRules.EmailRequiredForPassword);
            user.SetPasswordHash(PosPasswordHash.Hash(request.Password), request.By);
        }
        else if (!user.HasPassword)
        {
            throw new DomainException($"A password is {PosUser.MinPasswordLength} characters at least. · كلمة المرور {PosUser.MinPasswordLength} أحرف على الأقل.");
        }

        await unitOfWork.SaveChangesAsync(cancellationToken);
        return GetPosUsersHandler.Dto(user);
    }
}

internal sealed class ImportPosUsersHandler(IPosUserRepository users, IUnitOfWork unitOfWork)
    : IRequestHandler<ImportPosUsersCommand, ImportPosUsersResultDto>
{
    public async Task<ImportPosUsersResultDto> Handle(ImportPosUsersCommand request, CancellationToken cancellationToken)
    {
        var existing = (await users.GetAllAsync(cancellationToken)).ToList();
        var (imported, backfilled, skipped) = (0, 0, 0);

        foreach (var item in request.Users ?? [])
        {
            if (string.IsNullOrWhiteSpace(item.Name))
            {
                skipped++;
                continue;
            }
            if (!Enum.TryParse<PosUserRole>(item.Role, true, out var role) || !Enum.IsDefined(role))
            {
                skipped++;
                continue;
            }
            // Skip entries that have neither PIN nor password hash (cannot sign in anywhere).
            if (string.IsNullOrWhiteSpace(item.PinHash) && string.IsNullOrWhiteSpace(item.PasswordHash))
            {
                skipped++;
                continue;
            }

            var extId = string.IsNullOrWhiteSpace(item.ExternalId) ? null : item.ExternalId.Trim();
            var hrId = item.HrEmployeeId is { } h && h != Guid.Empty ? h : (Guid?)null;
            var email = string.IsNullOrWhiteSpace(item.Email) ? null : item.Email.Trim();
            var normalizedName = item.Name.Trim();

            var match =
                (extId is not null ? existing.FirstOrDefault(u => string.Equals(u.ExternalPosUserId, extId, StringComparison.OrdinalIgnoreCase)) : null)
                ?? (hrId is not null ? existing.FirstOrDefault(u => u.HrEmployeeId == hrId) : null)
                ?? (email is not null ? existing.FirstOrDefault(u => string.Equals(u.Email, email, StringComparison.OrdinalIgnoreCase)) : null)
                ?? existing.FirstOrDefault(u => string.Equals(u.Name.Trim(), normalizedName, StringComparison.OrdinalIgnoreCase));

            if (match is not null)
            {
                var safeHr = hrId is not null && existing.All(u => u.Id == match.Id || u.HrEmployeeId != hrId) ? hrId : null;
                var safeExt = extId is not null && existing.All(u => u.Id == match.Id || !string.Equals(u.ExternalPosUserId, extId, StringComparison.OrdinalIgnoreCase)) ? extId : null;
                var safeEmail = email is not null && existing.All(u => u.Id == match.Id || !string.Equals(u.Email, email, StringComparison.OrdinalIgnoreCase)) ? email : null;
                if (match.BackfillFromPosImport(safeExt, safeEmail, item.PasswordHash, item.PinHash, safeHr, item.EmployeeCode, item.Department, request.By))
                    backfilled++;
                else
                    skipped++;
                continue;
            }

            // Filter any unrecognized keys gracefully so an import never fails because of legacy/extra permission tokens.
            IReadOnlyList<string>? validPermissions = null;
            if (role != PosUserRole.Manager && item.Permissions is not null)
                validPermissions = item.Permissions.Where(p => PosPermissions.All.Contains(p)).Distinct(StringComparer.Ordinal).ToList();

            var safeNewHr = hrId is not null && existing.All(u => u.HrEmployeeId != hrId) ? hrId : null;
            var safeNewExt = extId is not null && existing.All(u => !string.Equals(u.ExternalPosUserId, extId, StringComparison.OrdinalIgnoreCase)) ? extId : null;
            var safeNewEmail = email is not null && existing.All(u => !string.Equals(u.Email, email, StringComparison.OrdinalIgnoreCase)) ? email : null;

            var created = PosUser.ImportFromPos(
                Guid.NewGuid(), safeNewExt, normalizedName, safeNewEmail, role, validPermissions, item.MaxDiscountPercent,
                item.PinHash, item.PasswordHash, item.IsActive, safeNewHr, item.EmployeeCode, item.Department, request.By);
            users.Add(created);
            existing.Add(created);
            imported++;
        }

        if (imported > 0 || backfilled > 0)
            await unitOfWork.SaveChangesAsync(cancellationToken);

        return new ImportPosUsersResultDto(imported, backfilled, skipped, existing.Count);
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

// A member of staff as the POS keeps them: the PIN and password as salted hashes, never as typed;
// inactive ones too, so the POS signs them out.
public sealed record PosConfigUserDto(
    Guid Id, string Name, PosUserRole Role, IReadOnlyList<string>? Permissions, decimal? MaxDiscountPercent, string PinHash, bool IsActive,
    Guid? HrEmployeeId = null, string? Email = null, string? PasswordHash = null, string? ExternalPosUserId = null);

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
        var staff = allUsers.Select(u => new PosConfigUserDto(
            u.Id, u.Name, u.Role, u.Permissions, u.MaxDiscountPercent, u.PinHash, u.IsActive,
            u.HrEmployeeId, u.Email, u.PasswordHash, u.ExternalPosUserId)).ToList();
        var (managesUsers, managesDiscounts) = (allUsers.Count > 0, allRules.Count > 0);
        var version = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(
            JsonSerializer.Serialize(new { managesUsers, managesDiscounts, discounts, staff }, Json))))[..16];
        return new PosConfigDto(version, DateTime.UtcNow, managesUsers, managesDiscounts, discounts, staff);
    }
}
