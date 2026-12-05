using System.Security.Cryptography;
using System.Text;
using Costing.Domain.Common;

namespace Costing.Domain.Pos;

// What Costing keeps for the restaurant's POS (نقطة البيع) and the POS pulls (GET
// api/integrations/pos/config) to work by, offline: its named discounts, its staff with what they may
// do and their PINs (as a salted hash, never as typed), and which of the menu it shows. The menu
// itself (names, codes, prices, sizes, add-ons) stays the Menu tab's.

public enum PosDiscountType
{
    Percentage = 1,
    FixedAmount = 2,
}

// What a discount is given on: the whole check, or only the items of some categories, or some items.
public enum PosDiscountScope
{
    EntireCheck = 1,
    Categories = 2,
    Items = 3,
}

// A named discount the cashier picks at the POS (خصومات جاهزة): أونر 100% on the check, عرض 20% on the
// pizzas. Value: 0 to 100 as a share, or an amount off each item it is on (off the check, for one on
// the whole check). RequiresManagerPin: a manager's PIN whoever gives it. VatOnOriginalPrice: the VAT
// charged on the price before it, as the tax authority asks of some discounts.
public sealed class PosDiscountRule : AggregateRoot
{
    public const int MaxCodeLength = 20;
    public const int MaxNameLength = 100;
    public const int MaxTargets = 200;

    private PosDiscountRule() { }

    public PosDiscountRule(Guid id, string code, string nameEn, string? nameAr, PosDiscountType type, decimal value, PosDiscountScope scope,
        IEnumerable<int>? categoryIds, IEnumerable<int>? itemIds, bool requiresManagerPin, bool vatOnOriginalPrice, bool isActive, int sortOrder, string by)
    {
        Id = id;
        CreatedAtUtc = DateTime.UtcNow;
        Change(code, nameEn, nameAr, type, value, scope, categoryIds, itemIds, requiresManagerPin, vatOnOriginalPrice, isActive, sortOrder, by);
    }

    public string Code { get; private set; } = string.Empty;
    public string NameEn { get; private set; } = string.Empty;
    public string? NameAr { get; private set; }
    public PosDiscountType Type { get; private set; }
    public decimal Value { get; private set; }
    public PosDiscountScope Scope { get; private set; }

    // The menu's categories (by their ids) and items (by their numbers) it is on, for those scopes.
    public int[] CategoryIds { get; private set; } = [];
    public int[] ItemIds { get; private set; } = [];

    public bool RequiresManagerPin { get; private set; }
    public bool VatOnOriginalPrice { get; private set; }
    public bool IsActive { get; private set; }
    public int SortOrder { get; private set; }
    public DateTime CreatedAtUtc { get; private set; }
    public DateTime UpdatedAtUtc { get; private set; }
    public string UpdatedBy { get; private set; } = string.Empty;

    public void Change(string code, string nameEn, string? nameAr, PosDiscountType type, decimal value, PosDiscountScope scope,
        IEnumerable<int>? categoryIds, IEnumerable<int>? itemIds, bool requiresManagerPin, bool vatOnOriginalPrice, bool isActive, int sortOrder, string by)
    {
        var tidy = (code ?? string.Empty).Trim().ToUpperInvariant();
        if (tidy.Length is 0 or > MaxCodeLength || !tidy.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
            throw new DomainException($"A discount's code is 1 to {MaxCodeLength} letters, digits or dashes: OWNER, PROMO-20. · كود الخصم حروف وأرقام.");
        var name = (nameEn ?? string.Empty).Trim();
        if (name.Length is 0 or > MaxNameLength)
            throw new DomainException("Name the discount in English, 100 characters at most. · اكتب اسم الخصم بالإنجليزية.");
        if (!Enum.IsDefined(type))
            throw new DomainException("A discount is a percentage or an amount. · نسبة أو مبلغ.");
        if (!Enum.IsDefined(scope))
            throw new DomainException("Say what the discount is on: the whole check, categories or items. · على الشيك أو أقسام أو أصناف.");
        if (type == PosDiscountType.Percentage && value is <= 0 or > 100)
            throw new DomainException("A percentage is more than 0 and 100 at most. · النسبة من 0 إلى 100.");
        if (type == PosDiscountType.FixedAmount && value <= 0)
            throw new DomainException("An amount off is more than nothing. · المبلغ أكبر من صفر.");
        var categories = (categoryIds ?? []).Distinct().ToArray();
        var items = (itemIds ?? []).Distinct().ToArray();
        if (scope == PosDiscountScope.Categories && categories.Length == 0)
            throw new DomainException("Choose the categories the discount is on. · اختر الأقسام.");
        if (scope == PosDiscountScope.Items && items.Length == 0)
            throw new DomainException("Choose the items the discount is on. · اختر الأصناف.");
        if (categories.Length > MaxTargets || items.Length > MaxTargets)
            throw new DomainException($"{MaxTargets} categories or items at most. · {MaxTargets} على الأكثر.");

        Code = tidy;
        NameEn = name;
        NameAr = string.IsNullOrWhiteSpace(nameAr) ? null : nameAr.Trim()[..Math.Min(nameAr.Trim().Length, MaxNameLength)];
        Type = type;
        Value = Math.Round(value, 2, MidpointRounding.AwayFromZero);
        Scope = scope;
        CategoryIds = scope == PosDiscountScope.Categories ? categories : [];
        ItemIds = scope == PosDiscountScope.Items ? items : [];
        RequiresManagerPin = requiresManagerPin;
        VatOnOriginalPrice = vatOnOriginalPrice;
        IsActive = isActive;
        SortOrder = sortOrder;
        UpdatedAtUtc = DateTime.UtcNow;
        UpdatedBy = by;
    }
}

// Who works the POS, as the POS knows them (its UserRole): a manager does everything and gives the
// yes a cashier's discount past the limit needs; a cashier the till and the money; a captain the
// tables; the kitchen its screen.
public enum PosUserRole
{
    Manager = 1,
    Cashier = 2,
    Captain = 3,
    Kitchen = 4,
}

// A member of the POS's staff kept here: their name, role, what they may do (the POS's own permission
// keys, or none for their role's), the most they may take off a check without a manager (none: the
// POS's own limit), and their PIN as a salted hash (PosPinHash), which the POS signs them in by
// offline. Never deleted: deactivated, so nobody signs in as them again.
public sealed class PosUser : AggregateRoot
{
    public const int MaxNameLength = 200;
    public const int MaxCodeLength = 50;
    public const int MaxDepartmentLength = 100;

    private PosUser() { }

    public PosUser(Guid id, string name, PosUserRole role, IEnumerable<string>? permissions, decimal? maxDiscountPercent, string pinHash, string by,
        Guid? hrEmployeeId = null, string? employeeCode = null, string? department = null)
    {
        if (hrEmployeeId == Guid.Empty)
            throw new DomainException("Choose an employee from HR. · اختر موظفاً من شؤون العاملين.");
        Id = id;
        CreatedAtUtc = DateTime.UtcNow;
        IsActive = true;
        HrEmployeeId = hrEmployeeId;
        EmployeeCode = Short(employeeCode, MaxCodeLength);
        Department = Short(department, MaxDepartmentLength);
        Change(name, role, permissions, maxDiscountPercent, true, by);
        SetPin(pinHash, by);
    }

    public string Name { get; private set; } = string.Empty;
    public PosUserRole Role { get; private set; }

    // Null: the role's own (a manager's always is).
    public string[]? Permissions { get; private set; }

    public decimal? MaxDiscountPercent { get; private set; }
    public string PinHash { get; private set; } = string.Empty;
    public DateTime PinSetAtUtc { get; private set; }
    public bool IsActive { get; private set; }

    // The HR employee this POS account belongs to (null only for legacy accounts created before HR linking).
    public Guid? HrEmployeeId { get; private set; }
    public string? EmployeeCode { get; private set; }
    public string? Department { get; private set; }

    public DateTime CreatedAtUtc { get; private set; }
    public DateTime UpdatedAtUtc { get; private set; }
    public string UpdatedBy { get; private set; } = string.Empty;

    public bool IsActiveManager => IsActive && Role == PosUserRole.Manager;

    public void Change(string name, PosUserRole role, IEnumerable<string>? permissions, decimal? maxDiscountPercent, bool isActive, string by)
    {
        var tidy = (name ?? string.Empty).Trim();
        if (tidy.Length is 0 or > MaxNameLength)
            throw new DomainException("Name them, 200 characters at most. · اكتب الاسم.");
        if (!Enum.IsDefined(role))
            throw new DomainException("Choose their role: manager, cashier, captain or kitchen. · اختر الدور.");
        if (maxDiscountPercent is < 0 or > 100)
            throw new DomainException("The most they may discount is 0% to 100%. · حد الخصم من 0 إلى 100.");
        Name = tidy;
        Role = role;
        Permissions = PosPermissions.Store(role, permissions);
        MaxDiscountPercent = maxDiscountPercent is { } limit ? Math.Round(limit, 2, MidpointRounding.AwayFromZero) : null;
        IsActive = isActive;
        UpdatedAtUtc = DateTime.UtcNow;
        UpdatedBy = by;
    }

    public void LinkHr(Guid hrEmployeeId, string? employeeCode, string? department, string by)
    {
        if (hrEmployeeId == Guid.Empty)
            throw new DomainException("Choose an employee from HR. · اختر موظفاً من شؤون العاملين.");
        HrEmployeeId = hrEmployeeId;
        EmployeeCode = Short(employeeCode, MaxCodeLength);
        Department = Short(department, MaxDepartmentLength);
        UpdatedAtUtc = DateTime.UtcNow;
        UpdatedBy = by;
    }

    public void SetPin(string pinHash, string by)
    {
        if (string.IsNullOrWhiteSpace(pinHash))
            throw new DomainException("Give them a PIN: four digits. · الرقم السري 4 أرقام.");
        PinHash = pinHash;
        PinSetAtUtc = DateTime.UtcNow;
        UpdatedAtUtc = PinSetAtUtc;
        UpdatedBy = by;
    }

    private static string? Short(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is { } v && v.Length > max ? v[..max] : value.Trim();
}

public sealed record PosPermissionItem(string Key, string LabelEn, string LabelAr, string? HintEn = null, string? HintAr = null);

public sealed record PosPermissionGroup(string Key, string Icon, string TitleEn, string TitleAr, IReadOnlyList<PosPermissionItem> Items);

// The POS's own permission keys (its Permissions.Granted), as a manager grants them there: the pages
// of its Service, Shift and Setup menus, its staff and settings, and the sensitive actions. Kept the
// same here, so a set made in Costing means on the POS what it says.
public static class PosPermissions
{
    public static readonly IReadOnlyList<PosPermissionGroup> Groups =
    [
        new("service", "point_of_sale", "Service", "الخدمة",
        [
            new("service.terminal", "Terminal", "نقطة البيع"),
            new("service.floor", "Floor plan", "الصالة"),
            new("service.online", "Online orders", "الطلبات أونلاين"),
            new("service.checks", "Checks & receipts", "الشيكات"),
            new("service.kitchen", "Kitchen screen", "شاشة المطبخ"),
            new("service.captain", "Captain", "الكابتن"),
        ]),
        new("shift", "schedule", "Shift", "الوردية",
        [
            new("shift.current", "Current shift & Z report", "الوردية الحالية وتقرير Z"),
            new("shift.open-close", "Open & close the shift", "فتح وإغلاق الوردية"),
            new("shift.paid-out", "Paid outs & invoices", "الصرف والفواتير"),
            new("shift.past", "Past shifts", "الورديات السابقة"),
        ]),
        new("setup", "tune", "Setup", "الإعداد",
        [
            new("setup.menu", "Menu", "المنيو"),
            new("setup.tables", "Tables", "الترابيزات"),
            new("setup.printers", "Printers", "الطابعات"),
            new("setup.pos-settings", "POS settings", "إعدادات البيع"),
            new("setup.void-reasons", "Void reasons", "أسباب الإلغاء"),
            new("setup.quick-notes", "Quick kitchen notes", "ملاحظات المطبخ"),
            new("setup.integrations", "Integrations", "الربط"),
        ]),
        new("staff", "badge", "Staff & company", "الموظفون والشركة",
        [
            new("users.manage", "Staff & PINs", "الموظفون والأرقام السرية", "Never a manager's account", "لا يشمل حسابات المديرين"),
            new("settings.manage", "Company settings", "إعدادات الشركة"),
        ]),
        new("actions", "shield", "Sensitive actions", "إجراءات حساسة",
        [
            new("action.settle", "Take payment", "تحصيل الحساب", "Pay, split, print bills", "الدفع والفصل وطباعة الشيك"),
            new("action.void", "Void", "إلغاء", "Without it, a manager's PIN", "بدونها يلزم رقم المدير"),
            new("action.discount", "Discounts", "الخصومات", "Without it, a manager's PIN", "بدونها يلزم رقم المدير"),
            new("orders.authorize", "Approve without a manager PIN", "الموافقة بدون رقم المدير",
                "Voids after the kitchen, discounts past the limit", "الإلغاء بعد المطبخ والخصم فوق الحد"),
            new("reports.view", "Reports", "التقارير"),
        ]),
    ];

    public static readonly IReadOnlyList<string> All = Groups.SelectMany(g => g.Items).Select(i => i.Key).ToArray();

    private static readonly IReadOnlyList<string> CashierDefaults =
    [
        "service.terminal", "service.floor", "service.online", "service.checks", "service.kitchen", "service.captain",
        "shift.current", "shift.open-close", "shift.paid-out", "shift.past",
        "action.settle", "action.void", "action.discount",
    ];

    private static readonly IReadOnlyList<string> CaptainDefaults =
    [
        "service.terminal", "service.floor", "service.online", "service.captain",
        "action.void",
    ];

    private static readonly IReadOnlyList<string> KitchenDefaults =
    [
        "service.kitchen",
    ];

    public static readonly IReadOnlyDictionary<PosUserRole, IReadOnlyList<string>> RoleDefaults = new Dictionary<PosUserRole, IReadOnlyList<string>>
    {
        [PosUserRole.Manager] = All,
        [PosUserRole.Cashier] = CashierDefaults,
        [PosUserRole.Captain] = CaptainDefaults,
        [PosUserRole.Kitchen] = KitchenDefaults,
    };

    public static IReadOnlyList<string> DefaultFor(PosUserRole role) =>
        RoleDefaults.TryGetValue(role, out var defaults) ? defaults : [];

    // Those named that are the POS's, each once, in its order; any other refused.
    public static string[] Granted(IEnumerable<string> names)
    {
        var chosen = names.Select(n => (n ?? string.Empty).Trim()).Where(n => n.Length > 0).ToHashSet(StringComparer.Ordinal);
        if (chosen.FirstOrDefault(n => !All.Contains(n)) is { } unknown)
            throw new DomainException($"\"{unknown}\" is not one of the POS's permissions. · صلاحية غير معروفة.");
        return All.Where(chosen.Contains).ToArray();
    }

    // Stored as null for a manager or when the chosen set matches the role's defaults verbatim;
    // otherwise the exact ordered array of granted keys.
    public static string[]? Store(PosUserRole role, IEnumerable<string>? permissions)
    {
        if (role == PosUserRole.Manager || permissions is null)
            return null;
        var granted = Granted(permissions);
        var defaults = DefaultFor(role);
        return granted.Length == defaults.Count && granted.SequenceEqual(defaults, StringComparer.Ordinal) ? null : granted;
    }

    public static IReadOnlyList<string> Effective(PosUserRole role, IEnumerable<string>? permissions) =>
        role == PosUserRole.Manager || permissions is null ? DefaultFor(role) : Granted(permissions);
}

// A POS PIN as a salted hash, never as typed: PBKDF2 with SHA-256, so the POS can check a PIN typed at
// its terminal against it, offline, with no key of Costing's. Written as
//   pbkdf2-sha256$<iterations>$<salt, base64>$<hash, base64>
// The POS reads the same format (its PortablePin).
public static class PosPinHash
{
    public const string Scheme = "pbkdf2-sha256";
    public const int Iterations = 20_000;
    private const int SaltBytes = 16;
    private const int HashBytes = 32;

    // Four digits, or refused.
    public static string Check(string? pin)
    {
        var digits = (pin ?? string.Empty).Trim();
        if (digits.Length != 4 || !digits.All(char.IsAsciiDigit))
            throw new DomainException("A PIN is four digits. · الرقم السري 4 أرقام.");
        return digits;
    }

    public static string Hash(string pin) => Hash(Check(pin), RandomNumberGenerator.GetBytes(SaltBytes), Iterations);

    public static string Hash(string pin, byte[] salt, int iterations)
    {
        var hash = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(pin), salt, iterations, HashAlgorithmName.SHA256, HashBytes);
        return $"{Scheme}${iterations}${Convert.ToBase64String(salt)}${Convert.ToBase64String(hash)}";
    }

    public static bool Verify(string? pin, string? stored)
    {
        var parts = (stored ?? string.Empty).Split('$');
        if (parts.Length != 4 || parts[0] != Scheme || !int.TryParse(parts[1], out var iterations) || iterations is < 1000 or > 1_000_000)
            return false;
        try
        {
            var salt = Convert.FromBase64String(parts[2]);
            var expected = Convert.FromBase64String(parts[3]);
            var digits = (pin ?? string.Empty).Trim();
            var actual = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(digits), salt, iterations, HashAlgorithmName.SHA256, expected.Length);
            return CryptographicOperations.FixedTimeEquals(actual, expected);
        }
        catch (FormatException)
        {
            return false;
        }
    }
}

public interface IPosDiscountRuleRepository : IRepository<PosDiscountRule>
{
    Task<IReadOnlyList<PosDiscountRule>> GetAllAsync(CancellationToken cancellationToken = default);

    void Remove(PosDiscountRule rule);
}

public interface IPosUserRepository : IRepository<PosUser>
{
    Task<IReadOnlyList<PosUser>> GetAllAsync(CancellationToken cancellationToken = default);
}
