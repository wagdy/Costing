using Costing.Application.Integrations;
using Costing.Application.Pos;
using Costing.Domain.Common;
using Costing.Domain.Pos;

namespace Costing.Application.Tests;

// HR-backed POS user creation, permission schema parity, duplicate HR account prevention,
// legacy user edit compatibility, and lossless sync through GET api/integrations/pos/config.
public class PosUsersHrTests
{
    private readonly TestCosting _costing = new();
    private readonly Guid _hrMona = Guid.NewGuid();
    private readonly Guid _hrAli = Guid.NewGuid();
    private readonly Guid _hrInactive = Guid.NewGuid();

    private async Task LinkHrAsync()
    {
        _costing.Hr.Gateway.Employees.Add(new HrEmployeeRecord(_hrMona, "EMP-17", "Mona Adel", "Front of House", "Main", true));
        _costing.Hr.Gateway.Employees.Add(new HrEmployeeRecord(_hrAli, "EMP-21", "Ali Samir", "Kitchen", "Main", true));
        _costing.Hr.Gateway.Employees.Add(new HrEmployeeRecord(_hrInactive, "EMP-99", "Left Staff", "Hall", "Main", false));
        await _costing.Send(new SaveHrLinkCommand(true, "https://hr.example.com/", "hrk_0123456789abcdef0123", "Omar"));
        await _costing.Send(new SyncHrEmployeesCommand());
    }

    [Fact]
    public async Task Permission_schema_returns_the_five_POS_sections_24_keys_and_role_defaults()
    {
        var schema = await _costing.Send(new GetPosPermissionSchemaQuery());
        Assert.Equal(["service", "shift", "setup", "staff", "actions"], schema.Groups.Select(g => g.Key));
        Assert.Equal(24, schema.Groups.Sum(g => g.Items.Count));
        Assert.Equal(24, schema.RoleDefaults["Manager"].Count);
        Assert.Equal(13, schema.RoleDefaults["Cashier"].Count);
        Assert.Equal(5, schema.RoleDefaults["Captain"].Count);
        Assert.Equal(["service.kitchen"], schema.RoleDefaults["Kitchen"]);
    }

    [Fact]
    public async Task Hr_lookup_marks_existing_POS_accounts_excludes_inactive_and_falls_back_to_cache_when_HR_is_down()
    {
        // Unlinked: clear bilingual guidance, no employees.
        var unlinked = await _costing.Send(new GetPosHrEmployeesQuery());
        Assert.Equal("NotLinked", unlinked.Source);
        Assert.Empty(unlinked.Employees);
        Assert.Contains("HR", unlinked.Message);

        await LinkHrAsync();

        // Create a POS account for Mona from HR.
        var created = await _costing.Send(new CreatePosUserFromHrCommand(
            _hrMona, PosUserRole.Cashier, ["service.terminal", "service.floor", "action.settle", "reports.view"], 15, true, "2468", "Boss"));
        Assert.Equal(("Mona Adel", _hrMona, "EMP-17", "Front of House", 15m),
            (created.Name, created.HrEmployeeId, created.EmployeeCode, created.Department, created.MaxDiscountPercent));
        Assert.Equal(["service.terminal", "service.floor", "action.settle", "reports.view"], created.Permissions);

        // Live HR lookup: only active employees, Mona marked HasPosAccount = true, Ali false.
        var live = await _costing.Send(new GetPosHrEmployeesQuery(Refresh: true));
        Assert.Equal("Live", live.Source);
        Assert.Equal(2, live.Employees.Count);
        var monaRow = live.Employees.Single(e => e.HrEmployeeId == _hrMona);
        var aliRow = live.Employees.Single(e => e.HrEmployeeId == _hrAli);
        Assert.True(monaRow.HasPosAccount);
        Assert.Equal("Mona Adel", monaRow.PosUserName);
        Assert.False(aliRow.HasPosAccount);
        Assert.Null(aliRow.PosUserName);

        // HR temporarily down: falls back gracefully to cached SyncedEmployees with HasPosAccount preserved.
        _costing.Hr.Gateway.Down = true;
        var cached = await _costing.Send(new GetPosHrEmployeesQuery());
        Assert.Equal("Cached", cached.Source);
        Assert.Equal(2, cached.Employees.Count);
        Assert.True(cached.Employees.Single(e => e.HrEmployeeId == _hrMona).HasPosAccount);
        Assert.False(cached.Employees.Single(e => e.HrEmployeeId == _hrAli).HasPosAccount);
    }

    [Fact]
    public async Task Duplicate_HR_employee_is_rejected_with_ConflictException_and_config_sync_carries_HrEmployeeId_and_permissions()
    {
        await LinkHrAsync();

        var customPerms = new[] { "service.terminal", "shift.current", "action.settle", "orders.authorize" };
        var mona = await _costing.Send(new CreatePosUserFromHrCommand(_hrMona, PosUserRole.Cashier, customPerms, 12, true, "1357", "Boss"));

        // Attempting to create a second POS user for the same HR employee throws ConflictException (409).
        var conflict = await Assert.ThrowsAsync<ConflictException>(() =>
            _costing.Send(new CreatePosUserFromHrCommand(_hrMona, PosUserRole.Captain, null, null, true, "7531", "Boss")));
        Assert.Equal(PosUserRules.HrEmployeeAlreadyHasAccount, conflict.Message);

        // Empty HR employee id or inactive/unknown HR employee refused.
        await Assert.ThrowsAsync<DomainException>(() =>
            _costing.Send(new CreatePosUserFromHrCommand(Guid.Empty, PosUserRole.Cashier, null, null, true, "4444", "Boss")));
        await Assert.ThrowsAsync<DomainException>(() =>
            _costing.Send(new CreatePosUserFromHrCommand(_hrInactive, PosUserRole.Cashier, null, null, true, "4444", "Boss")));

        // Editing an HR-linked user preserves HrEmployeeId, EmployeeCode, and Department while updating permissions.
        var edited = await _costing.Send(new SavePosUserCommand(
            mona.Id, "", PosUserRole.Captain, ["service.terminal", "service.floor", "service.captain", "action.void"], 20, true, null, "Boss"));
        Assert.Equal((_hrMona, "EMP-17", "Front of House", "Mona Adel"), (edited.HrEmployeeId, edited.EmployeeCode, edited.Department, edited.Name));
        Assert.Equal(["service.terminal", "service.floor", "service.captain", "action.void"], edited.Permissions);

        // Legacy POS user without HrEmployeeId remains editable.
        var legacyId = Guid.NewGuid();
        var legacy = await _costing.Send(new SavePosUserCommand(legacyId, "Legacy Omar", PosUserRole.Manager, null, null, true, "4826", "Boss"));
        Assert.Null(legacy.HrEmployeeId);
        var legacyUpdated = await _costing.Send(new SavePosUserCommand(legacyId, "Omar Updated", PosUserRole.Manager, null, 25, true, null, "Boss"));
        Assert.Equal(("Omar Updated", 25m), (legacyUpdated.Name, legacyUpdated.MaxDiscountPercent));

        // POS sync payload carries HrEmployeeId and granular permissions losslessly.
        var config = await _costing.Send(new GetPosConfigQuery());
        var syncedMona = config.Users.Single(u => u.Id == mona.Id);
        Assert.Equal(_hrMona, syncedMona.HrEmployeeId);
        Assert.Equal(["service.terminal", "service.floor", "service.captain", "action.void"], syncedMona.Permissions);
        Assert.Equal(20m, syncedMona.MaxDiscountPercent);
        Assert.True(PosPinHash.Verify("1357", syncedMona.PinHash));
    }

    [Fact]
    public async Task Pos_import_is_idempotent_non_destructive_and_edits_propagate_through_config_with_new_etag()
    {
        var bossPasswordHash = PosPasswordHash.Hash("BossPass#2026");
        var cashierPinHash = PosPinHash.Hash("4826");
        var localPinDigest = PosPinHash.LocalDigestPrefix + "abc123LocalHmacDigest==";

        // First bootstrap import from OtantikPOS: manager (email + password + local PIN digest) + cashier (HR + custom perms + portable PIN).
        var first = await _costing.Send(new ImportPosUsersCommand(
        [
            new ImportPosUserItem("pos-mgr-1", "Boss Manager", "boss@otantik.com", "Manager", null, null, null, null, null, localPinDigest, bossPasswordHash, true),
            new ImportPosUserItem("pos-cash-1", "Mona Adel", null, "Cashier", _hrMona, "EMP-17", "Front of House",
                ["service.terminal", "service.floor", "action.settle"], 15, cashierPinHash, null, true),
        ]));
        Assert.Equal((2, 0, 0, 2), (first.Imported, first.Backfilled, first.Skipped, first.Total));

        var importedUsers = await _costing.Send(new GetPosUsersQuery());
        var boss = importedUsers.Single(u => u.Email == "boss@otantik.com");
        var mona = importedUsers.Single(u => u.HrEmployeeId == _hrMona);
        Assert.Equal((true, true, "pos-mgr-1"), (boss.HasPin, boss.HasPassword, boss.ExternalPosUserId));
        Assert.Equal(["service.terminal", "service.floor", "action.settle"], mona.Permissions);

        // Edit Mona's permissions in Costing; re-running the POS import must NOT overwrite Costing's managed permissions or create duplicates!
        var updatedMona = await _costing.Send(new SavePosUserCommand(
            mona.Id, mona.Name, PosUserRole.Cashier, ["service.terminal", "action.settle", "reports.view"], 25, true, null, "Admin"));
        Assert.Equal((_hrMona, "pos-cash-1"), (updatedMona.HrEmployeeId, updatedMona.ExternalPosUserId));

        var second = await _costing.Send(new ImportPosUsersCommand(
        [
            new ImportPosUserItem("pos-mgr-1", "Boss Manager", "boss@otantik.com", "Manager", null, null, null, null, null, localPinDigest, bossPasswordHash, true),
            new ImportPosUserItem("pos-cash-1", "Mona Adel", "mona@otantik.com", "Cashier", _hrMona, "EMP-17", "Front of House",
                ["service.terminal"], 5, cashierPinHash, null, true),
        ]));
        // Boss unchanged (skipped); Mona had empty email so email was backfilled without overwriting her Costing permissions/discount!
        Assert.Equal((0, 1, 1, 2), (second.Imported, second.Backfilled, second.Skipped, second.Total));
        var afterReimport = (await _costing.Send(new GetPosUsersQuery())).Single(u => u.Id == mona.Id);
        Assert.Equal("mona@otantik.com", afterReimport.Email);
        Assert.Equal(25m, afterReimport.MaxDiscountPercent);
        Assert.Equal(["service.terminal", "action.settle", "reports.view"], afterReimport.Permissions);

        // Verify PIN, Password/Email, and Permission edits each propagate in GetPosConfigQuery and bump the ETag version.
        var cfg1 = await _costing.Send(new GetPosConfigQuery());
        Assert.Equal(bossPasswordHash, cfg1.Users.Single(u => u.Id == boss.Id).PasswordHash);
        Assert.Equal(localPinDigest, cfg1.Users.Single(u => u.Id == boss.Id).PinHash);

        await _costing.Send(new SetPosUserPinCommand(boss.Id, "9182", "Admin"));
        var cfg2 = await _costing.Send(new GetPosConfigQuery());
        Assert.NotEqual(cfg1.Version, cfg2.Version);
        Assert.True(PosPinHash.Verify("9182", cfg2.Users.Single(u => u.Id == boss.Id).PinHash));

        await _costing.Send(new SetPosUserPasswordCommand(boss.Id, "owner@otantik.com", "NewBossPass#2026", "Admin"));
        var cfg3 = await _costing.Send(new GetPosConfigQuery());
        Assert.NotEqual(cfg2.Version, cfg3.Version);
        var syncedBoss = cfg3.Users.Single(u => u.Id == boss.Id);
        Assert.Equal("owner@otantik.com", syncedBoss.Email);
        Assert.True(PosPasswordHash.Verify("NewBossPass#2026", syncedBoss.PasswordHash));

        // Saving other fields via SavePosUserCommand without email/password/pin preserves them intact.
        await _costing.Send(new SavePosUserCommand(boss.Id, "Boss Manager", PosUserRole.Manager, null, 50, true, null, "Admin"));
        var cfg4 = await _costing.Send(new GetPosConfigQuery());
        var bossAfterSave = cfg4.Users.Single(u => u.Id == boss.Id);
        Assert.Equal("owner@otantik.com", bossAfterSave.Email);
        Assert.True(PosPasswordHash.Verify("NewBossPass#2026", bossAfterSave.PasswordHash));
        Assert.True(PosPinHash.Verify("9182", bossAfterSave.PinHash));
    }
}
