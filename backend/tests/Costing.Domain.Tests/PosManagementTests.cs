using Costing.Domain.Common;
using Costing.Domain.Pos;

namespace Costing.Domain.Tests;

// What Costing keeps for the POS: its named discounts (a share up to 100% or an amount, on the check or
// on categories or items it names), its staff (a manager's permissions their role's, any other POS
// permission refused) and their PINs as salted hashes the POS can check, never as typed.
public class PosManagementTests
{
    [Fact]
    public void A_PIN_is_kept_as_a_salted_hash_the_POS_can_check_never_as_typed()
    {
        var hash = PosPinHash.Hash("4826");
        Assert.StartsWith("pbkdf2-sha256$20000$", hash);
        Assert.DoesNotContain("4826", hash);
        Assert.NotEqual(hash, PosPinHash.Hash("4826"));
        Assert.True(PosPinHash.Verify("4826", hash));
        Assert.False(PosPinHash.Verify("4827", hash));
        Assert.False(PosPinHash.Verify("4826", "4826"));
        Assert.False(PosPinHash.Verify("4826", null));

        // The same vector the POS checks (its PortablePin): PBKDF2-SHA256, salt 00..0F, 20,000 rounds.
        var salt = Enumerable.Range(0, 16).Select(i => (byte)i).ToArray();
        Assert.Equal("pbkdf2-sha256$20000$AAECAwQFBgcICQoLDA0ODw==$Ogsn/L8bfO7L9ojO1Vlva940ckEZdwGoFk51S3IFXZg=", PosPinHash.Hash("4826", salt, 20_000));
        foreach (var pin in new[] { "482", "48261", "48a6", "", null })
            Assert.Throws<DomainException>(() => PosPinHash.Check(pin));
    }

    [Fact]
    public void A_discount_is_a_share_up_to_100_or_an_amount_on_the_check_or_on_what_it_names()
    {
        var owner = new PosDiscountRule(Guid.NewGuid(), " owner ", "Owner", "أونر", PosDiscountType.Percentage, 100, PosDiscountScope.EntireCheck,
            [3], [61], true, false, true, 1, "Boss");
        Assert.Equal(("OWNER", 100m, 0, 0), (owner.Code, owner.Value, owner.CategoryIds.Length, owner.ItemIds.Length));

        var promo = new PosDiscountRule(Guid.NewGuid(), "PROMO-20", "Promo", "عرض", PosDiscountType.Percentage, 20, PosDiscountScope.Categories,
            [3, 3, 4], null, false, true, true, 2, "Boss");
        Assert.Equal([3, 4], promo.CategoryIds);
        Assert.True(promo.VatOnOriginalPrice);

        foreach (var (type, value) in new[] { (PosDiscountType.Percentage, 0m), (PosDiscountType.Percentage, 100.01m), (PosDiscountType.FixedAmount, 0m) })
            Assert.Throws<DomainException>(() => new PosDiscountRule(Guid.NewGuid(), "X", "X", null, type, value, PosDiscountScope.EntireCheck, null, null, false, false, true, 0, "Boss"));
        Assert.Throws<DomainException>(() => new PosDiscountRule(Guid.NewGuid(), "X", "X", null, PosDiscountType.Percentage, 10, PosDiscountScope.Categories, [], null, false, false, true, 0, "Boss"));
        Assert.Throws<DomainException>(() => new PosDiscountRule(Guid.NewGuid(), "X", "X", null, PosDiscountType.Percentage, 10, PosDiscountScope.Items, null, [], false, false, true, 0, "Boss"));
        Assert.Throws<DomainException>(() => new PosDiscountRule(Guid.NewGuid(), "two words", "X", null, PosDiscountType.Percentage, 10, PosDiscountScope.EntireCheck, null, null, false, false, true, 0, "Boss"));
        Assert.Throws<DomainException>(() => new PosDiscountRule(Guid.NewGuid(), "X", " ", null, PosDiscountType.Percentage, 10, PosDiscountScope.EntireCheck, null, null, false, false, true, 0, "Boss"));
    }

    [Fact]
    public void A_member_of_staff_has_the_POS_s_own_permissions_or_their_role_s()
    {
        var hash = PosPinHash.Hash("1357");
        var cashier = new PosUser(Guid.NewGuid(), " Sara ", PosUserRole.Cashier, ["action.discount", "service.terminal", "service.terminal"], 10, hash, "Boss");
        Assert.Equal(("Sara", 10m, true), (cashier.Name, cashier.MaxDiscountPercent, cashier.IsActive));
        Assert.Equal(["service.terminal", "action.discount"], cashier.Permissions);

        var manager = new PosUser(Guid.NewGuid(), "Omar", PosUserRole.Manager, ["service.terminal"], null, hash, "Boss");
        Assert.Null(manager.Permissions);
        Assert.True(manager.IsActiveManager);
        manager.Change("Omar", PosUserRole.Manager, null, null, false, "Boss");
        Assert.False(manager.IsActiveManager);

        Assert.Throws<DomainException>(() => new PosUser(Guid.NewGuid(), "Sara", PosUserRole.Cashier, ["costing.view"], null, hash, "Boss"));
        Assert.Throws<DomainException>(() => new PosUser(Guid.NewGuid(), "Sara", PosUserRole.Cashier, null, 101, hash, "Boss"));
        Assert.Throws<DomainException>(() => new PosUser(Guid.NewGuid(), "Sara", PosUserRole.Cashier, null, null, " ", "Boss"));
        Assert.Throws<DomainException>(() => new PosUser(Guid.NewGuid(), "Sara", PosUserRole.Cashier, null, null, hash, "Boss", Guid.Empty));
    }

    [Fact]
    public void Permission_catalog_and_role_defaults_match_the_POS_and_store_defaults_as_null()
    {
        Assert.Equal(5, PosPermissions.Groups.Count);
        Assert.Equal(24, PosPermissions.All.Count);
        Assert.Equal(24, PosPermissions.DefaultFor(PosUserRole.Manager).Count);
        Assert.Equal(13, PosPermissions.DefaultFor(PosUserRole.Cashier).Count);
        Assert.Equal(5, PosPermissions.DefaultFor(PosUserRole.Captain).Count);
        Assert.Equal(["service.kitchen"], PosPermissions.DefaultFor(PosUserRole.Kitchen));

        // Choosing a role's exact defaults stores null; adding/removing any key stores the ordered custom set.
        Assert.Null(PosPermissions.Store(PosUserRole.Cashier, PosPermissions.DefaultFor(PosUserRole.Cashier)));
        Assert.Null(PosPermissions.Store(PosUserRole.Captain, PosPermissions.DefaultFor(PosUserRole.Captain)));
        Assert.Null(PosPermissions.Store(PosUserRole.Kitchen, ["service.kitchen"]));
        Assert.Equal(["service.kitchen", "reports.view"], PosPermissions.Store(PosUserRole.Kitchen, ["reports.view", "service.kitchen"]));

        var hrId = Guid.NewGuid();
        var linked = new PosUser(Guid.NewGuid(), "Mona Adel", PosUserRole.Cashier, PosPermissions.DefaultFor(PosUserRole.Cashier), 15,
            PosPinHash.Hash("2468"), "Boss", hrId, " EMP-17 ", " Hall ");
        Assert.Null(linked.Permissions);
        Assert.Equal((hrId, "EMP-17", "Hall"), (linked.HrEmployeeId, linked.EmployeeCode, linked.Department));
    }

    [Fact]
    public void Password_hashes_use_ASPNET_Identity_v3_PBKDF2_SHA512_format_and_verify_reliably()
    {
        var hash = PosPasswordHash.Hash("StrongPass123!");
        Assert.True(PosPasswordHash.Verify("StrongPass123!", hash));
        Assert.False(PosPasswordHash.Verify("WrongPass123!", hash));
        Assert.False(PosPasswordHash.Verify("StrongPass123!", "not-base64!"));
        Assert.NotEqual(hash, PosPasswordHash.Hash("StrongPass123!"));

        foreach (var bad in new[] { "", "short", "1234567", null })
            Assert.Throws<DomainException>(() => PosPasswordHash.Check(bad));

        // Deterministic Identity v3 vector (salt 00..0F, 100,000 iterations, PRF HMACSHA512).
        var salt = Enumerable.Range(0, 16).Select(i => (byte)i).ToArray();
        var deterministic = PosPasswordHash.Hash("OtantikBoss!2026", salt, PosPasswordHash.DefaultIterations);
        var raw = Convert.FromBase64String(deterministic);
        Assert.Equal(0x01, raw[0]);
        Assert.Equal(13 + 16 + 32, raw.Length);
        Assert.True(PosPasswordHash.Verify("OtantikBoss!2026", deterministic));
    }
}
