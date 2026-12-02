using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using MediatR;
using Costing.Application.Approvals;
using Costing.Application.Common;
using Costing.Application.Recipes;
using Costing.Application.Sales;
using Costing.Application.Treasury;
using Costing.Domain.Approvals;
using Costing.Domain.Common;
using Costing.Domain.Integrations;
using Costing.Domain.Menu;
using Costing.Domain.Recipes;
using Costing.Domain.Sales;
using Costing.Domain.StockMovements;
using Costing.Domain.Treasury;
using Costing.Application.Books;

namespace Costing.Application.Integrations;

// The POS link (Settings → POS Integration): the key the POS proves itself by, the menu it reads
// from here, and each shift's Z report it sends, made into the day's sales summary (its stock
// taken by the recipes, what was voided after the kitchen taken as waste) and the sales report of
// the day's end of day (its section 6, every shift's together, locked as the POS gave it); all of a
// report or none of it. The takings go into the safe from that sales report when the accountant
// confirms the end of day (Review & confirm), once: never from the report itself. A report sent
// again changes nothing; sent changed, it replaces what it made. A day whose sales or takings were
// entered by hand, or whose end of day is handed in, is left as it is: the report is refused, naming it.

// ---- The key ----

public static class PosKeys
{
    public const string Prefix = "cpk_";

    // 32 random bytes, URL-safe: shown once, kept only as its hash.
    public static string New() => Prefix + Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static string Hash(string key) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key.Trim()))).ToLowerInvariant();

    public static string Hint(string key) => "••••" + key[^4..];

    // In constant time, so the time taken says nothing of how close a wrong key came.
    public static bool Matches(string? key, string? hash)
    {
        if (string.IsNullOrWhiteSpace(key) || hash is null)
            return false;
        var given = Encoding.ASCII.GetBytes(Hash(key));
        var kept = Encoding.ASCII.GetBytes(hash);
        return CryptographicOperations.FixedTimeEquals(given, kept);
    }
}

public sealed record PosSyncLogDto(
    Guid Id, DateTime AtUtc, string Endpoint, PosSyncOutcome Outcome, string Message, Guid? ZReportId, DateOnly? BusinessDate, string? Detail)
{
    public static PosSyncLogDto From(PosSyncLog l) => new(l.Id, l.AtUtc, l.Endpoint, l.Outcome, l.Message, l.ZReportId, l.BusinessDate, l.Detail);
}

// Branch: whose till the key is, with several branches (each has its own); none with one.
public sealed record PosIntegrationDto(
    bool HasKey, string? KeyHint, DateTime? KeyCreatedAtUtc, string? KeyCreatedBy, IReadOnlyList<PosSyncLogDto> Logs, string? Branch = null,
    // Where the branch's day is read live from (Reports → Live daily sales), and the key's last characters.
    string? LiveUrl = null, bool HasLiveKey = false, string? LiveKeyHint = null, DateTime? LiveSetAtUtc = null, string? LiveSetBy = null);

// The key in full, this once: the page shows it to be copied into the POS.
public sealed record PosKeyDto(string Key, string KeyHint, DateTime CreatedAtUtc, string CreatedBy);

public sealed record GetPosIntegrationQuery(int Logs = 200) : IRequest<PosIntegrationDto>;

public sealed record GeneratePosKeyCommand(string StaffName) : IRequest<PosKeyDto>, IRetryOnConflict;

// Whose till the key is: the branch of the link it matches, or none.
public sealed record VerifyPosKeyQuery(string? Key) : IRequest<Guid?>;

internal sealed class GetPosIntegrationHandler(
    IPosLinkStore links, IPosSyncJournal journal, Costing.Application.Company.ICurrentBranch current, Costing.Domain.Company.IBranchRepository branches)
    : IRequestHandler<GetPosIntegrationQuery, PosIntegrationDto>
{
    public async Task<PosIntegrationDto> Handle(GetPosIntegrationQuery request, CancellationToken cancellationToken)
    {
        var link = await links.GetAsync(cancellationToken);
        var logs = await journal.RecentAsync(Math.Clamp(request.Logs, 1, 1000), cancellationToken);
        var branch = await current.ScopeAsync(cancellationToken) is { } scope ? (await branches.GetByIdAsync(scope, cancellationToken))?.Name : null;
        return new PosIntegrationDto(link.HasKey, link.KeyHint, link.KeyCreatedAtUtc, link.KeyCreatedBy, logs.Select(PosSyncLogDto.From).ToList(), branch,
            link.LiveUrl, link.LiveKeyProtected is not null, link.LiveKeyHint, link.LiveSetAtUtc, link.LiveSetBy);
    }
}

// Settings → POS integration → Live daily sales: where the branch's POS serves its day
// (GET /api/integrations/live-daily-summary) and the key it gave (POS_LIVE_SUMMARY_API_KEY). The key
// is kept encrypted, never shown again; left empty, the one there is stays.
public sealed record SetPosLiveCommand(string? Url, string? Key, string StaffName) : IRequest<PosIntegrationDto>;

internal sealed class SetPosLiveHandler(IPosLinkStore links, IHrKeyProtector protector, IUnitOfWork unitOfWork, ISender sender)
    : IRequestHandler<SetPosLiveCommand, PosIntegrationDto>
{
    public async Task<PosIntegrationDto> Handle(SetPosLiveCommand request, CancellationToken cancellationToken)
    {
        var link = await links.GetAsync(cancellationToken);
        var key = request.Key?.Trim();
        if (!string.IsNullOrEmpty(request.Url) && string.IsNullOrEmpty(key) && link.LiveKeyProtected is null)
            throw new Costing.Domain.Common.DomainException("Paste the POS's live summary key (POS_LIVE_SUMMARY_API_KEY). · مفتاح نقطة البيع.");
        link.SetLive(request.Url, string.IsNullOrEmpty(key) ? null : protector.Protect(key), string.IsNullOrEmpty(key) ? null : key, request.StaffName);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return await sender.Send(new GetPosIntegrationQuery(50), cancellationToken);
    }
}

internal sealed class GeneratePosKeyHandler(IPosLinkStore links, IUnitOfWork unitOfWork) : IRequestHandler<GeneratePosKeyCommand, PosKeyDto>
{
    public async Task<PosKeyDto> Handle(GeneratePosKeyCommand request, CancellationToken cancellationToken)
    {
        var link = await links.GetAsync(cancellationToken);
        var key = PosKeys.New();
        link.SetKey(PosKeys.Hash(key), PosKeys.Hint(key), request.StaffName);
        await unitOfWork.SaveChangesAsync(cancellationToken);
        return new PosKeyDto(key, link.KeyHint!, link.KeyCreatedAtUtc!.Value, request.StaffName);
    }
}

internal sealed class VerifyPosKeyHandler(IPosLinkStore links) : IRequestHandler<VerifyPosKeyQuery, Guid?>
{
    public async Task<Guid?> Handle(VerifyPosKeyQuery request, CancellationToken cancellationToken) =>
        (await links.GetAllAsync(cancellationToken)).FirstOrDefault(l => PosKeys.Matches(request.Key, l.KeyHash))?.BranchId;
}

// ---- The menu, as the POS reads it ----

// The master menu (the POS's, and the delivery app's: GET /api/integrations/menu). Codes as Costing's
// reports write them, the same everywhere: a category as C and its number (C4), an item by its
// number (6101), a size as the item's number and the size's (6101-17), an add-on as A and its
// number (A3). Each item's add-ons in the order they are offered, how they are chosen (optional and
// any number, unless AddOnsRequired or AddOnsSingleChoice), and where it is sold (AvailableInPos,
// AvailableInDelivery). Add-ons are their own list, never dishes of a category. What Costing no longer
// sells (deleted) is listed by code, for the others to take off without losing past orders.
// OriginalPrice: a combo's or a single-item offer's dishes at their own prices together, the price it
// is cheaper than (struck through beside Price), when it is more than Price; null for any other item.
public sealed record PosMenuSizeDto(string Code, int VariantId, string Name, string? NameAr, decimal Price);

public sealed record PosMenuItemDto(
    int Code, string Name, string? NameAr, string Category, decimal Price, bool IsAvailable, bool PricedByAddOns, bool HasRecipe,
    IReadOnlyList<PosMenuSizeDto> Sizes, IReadOnlyList<string> AddOnCodes, string? CategoryCode = null, bool AvailableInPos = true,
    bool AvailableInDelivery = true, bool AddOnsRequired = false, bool AddOnsSingleChoice = false, decimal? OriginalPrice = null);

public sealed record PosMenuCategoryDto(string Name, string? NameAr, int DisplayOrder, string? Code = null);

public sealed record PosMenuAddOnDto(string Code, string Name, string? NameAr, decimal Price, bool IsAvailable = true, bool AvailableInPos = true,
    bool AvailableInDelivery = true, bool HasRecipe = false);

public sealed record PosMenuDto(DateTime AtUtc, IReadOnlyList<PosMenuCategoryDto> Categories, IReadOnlyList<PosMenuItemDto> Items, IReadOnlyList<PosMenuAddOnDto> AddOns,
    IReadOnlyList<int>? DiscontinuedItemCodes = null, IReadOnlyList<string>? DiscontinuedAddOnCodes = null);

// ForPos: the POS's own (GET api/integrations/pos/menu), without what POS → Menu visibility hides there:
// a category not shown with every item in it, an item not shown (its POS channel off). The delivery
// app's (GET api/integrations/menu) has every item, each with its channels.
public sealed record GetPosMenuQuery(bool ForPos = false) : IRequest<PosMenuDto>;

internal sealed class GetPosMenuHandler(IMenuRepository menu, IRecipeRepository recipes, Menu.IComboPrices comboPrices) : IRequestHandler<GetPosMenuQuery, PosMenuDto>
{
    public async Task<PosMenuDto> Handle(GetPosMenuQuery request, CancellationToken cancellationToken)
    {
        var categories = await menu.GetCategoriesAsync(cancellationToken);
        var everyItem = await menu.GetItemsAsync(cancellationToken);
        var everyAddOn = await menu.GetAddOnsAsync(cancellationToken);
        var hidden = request.ForPos
            ? categories.Where(c => !c.ShowOnPos).Select(c => c.Name.Trim()).ToHashSet(StringComparer.OrdinalIgnoreCase)
            : new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var items = everyItem.Where(i => !i.IsDeleted && (!request.ForPos || (i.AvailableInPos && !hidden.Contains(i.Category.Trim()))))
            .OrderBy(i => i.Id).ToList();
        categories = categories.Where(c => !hidden.Contains(c.Name.Trim())).ToList();
        var addOns = everyAddOn.Where(a => !a.IsDeleted).OrderBy(a => a.Id).ToList();
        var targets = items.SelectMany(i => i.Variants.Select(v => RecipeTarget.ForVariant(i.Id, v.Id)).Prepend(RecipeTarget.ForMenuItem(i.Id)))
            .Concat(addOns.Select(a => RecipeTarget.ForAddOn(a.Id))).ToList();
        var recipeTargets = (await recipes.GetByTargetsAsync(targets, cancellationToken)).Where(r => !r.IsDeleted && r.Target is not null)
            .Select(r => r.Target!.Value).ToList();
        var withRecipe = recipeTargets.Where(t => t.Kind == RecipeTargetKind.MenuItem).Select(t => t.CatalogItemId).ToHashSet();
        var addOnsWithRecipe = recipeTargets.Where(t => t.Kind == RecipeTargetKind.AddOn).Select(t => t.CatalogItemId).ToHashSet();
        var live = addOns.Select(a => a.Id).ToHashSet();
        // A combo's original separate price, shown struck through only where it saves something.
        var originals = items.Any(i => i.IsCombo) ? await comboPrices.OriginalPricesAsync(cancellationToken) : new Dictionary<int, decimal>();
        decimal? OriginalOf(MenuItem item) => item.IsCombo && originals.TryGetValue(item.Id, out var original) && original > item.Price ? original : null;
        var categoryCodes = categories.GroupBy(c => c.Name.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => $"C{g.First().Id}", StringComparer.OrdinalIgnoreCase);

        return new PosMenuDto(
            DateTime.UtcNow,
            categories.OrderBy(c => c.DisplayOrder).ThenBy(c => c.Name).Select(c => new PosMenuCategoryDto(c.Name, c.NameAr, c.DisplayOrder, $"C{c.Id}")).ToList(),
            items.Select(i => new PosMenuItemDto(
                i.Id, i.Name, i.NameAr, i.Category, i.Price, i.IsAvailable, i.IsPriceBasedOnAddons, withRecipe.Contains(i.Id),
                i.Variants.OrderBy(v => v.DisplayOrder).Select(v => new PosMenuSizeDto($"{i.Id}-{v.Id}", v.Id, v.Name, v.NameAr, v.Price)).ToList(),
                i.AddOnIds.Where(live.Contains).Select(id => $"A{id}").ToList(), categoryCodes.GetValueOrDefault(i.Category.Trim()),
                i.AvailableInPos, i.AvailableInDelivery, i.AddOnsRequired, i.AddOnsSingleChoice, OriginalOf(i))).ToList(),
            addOns.Select(a => new PosMenuAddOnDto($"A{a.Id}", a.Name, a.NameAr, a.Price, a.IsAvailable, a.AvailableInPos, a.AvailableInDelivery,
                addOnsWithRecipe.Contains(a.Id))).ToList(),
            everyItem.Where(i => i.IsDeleted).Select(i => i.Id).Order().ToList(),
            everyAddOn.Where(a => a.IsDeleted).Select(a => $"A{a.Id}").Order(StringComparer.Ordinal).ToList());
    }
}

// ---- The Z report ----

// A line of it: the item by its code (6101, a size 6101-17) or name, and for an item sold by size
// without a size code, its size by name. Reason: why it was voided, for waste.
// AddOns: the add-ons on each of them, by code (A3), so their recipes are costed with the item's.
public sealed record ZReportItem(string ItemCode, int Quantity, string? Size = null, string? Name = null, string? Reason = null,
    IReadOnlyList<string>? AddOns = null);

public sealed record ZReportVoidReason(string Reason, int Count, decimal Amount);

// The day's takings as the Z report gives them, as the safe keeps them: the cash and the card
// (Visa, wallets) before tax, the tax collected on them, the voids and why, and the discounts and
// promos taken off the menu prices before the money was collected, and why.
public sealed record ZReportTakings(
    decimal Cash, decimal Card, decimal Tax, decimal VoidsAmount, IReadOnlyList<ZReportVoidReason>? VoidReasons = null,
    decimal DiscountsAmount = 0, IReadOnlyList<DiscountReason>? DiscountReasons = null);

// The shift's till as the POS closed it (day.closed's till): the float the drawer opened with, the
// cash and card it took with their tax (what reached the drawer and the card machine), the cash the
// drawer should have held, the cash counted in it and the difference (CashOverShort), who closed it
// and when, what left the drawer, and the credit invoices taken at the till, which never did.
public sealed record ZReportTill(
    decimal OpeningFloat, decimal CashCollected, decimal CardCollected, decimal? ExpectedCash = null, decimal? CountedCash = null, decimal? OverShort = null,
    string? ClosedBy = null, DateTime? ClosedAtUtc = null, decimal PaidOutOfDrawer = 0, decimal CreditInvoices = 0);

// A shift's Z report: ZReportId is the POS's id for the shift, the same each time it is sent.
// WastedItems: voided after the kitchen had made them (waste): their stock taken as waste.
public sealed record ZReportInput(
    Guid ZReportId, DateOnly Date, int? ShiftNumber, ZReportTakings Takings, IReadOnlyList<ZReportItem> SoldItems,
    IReadOnlyList<ZReportItem>? WastedItems = null, ZReportTill? Till = null);

// TakingsId: the safe's takings of the day, once its end of day is confirmed (none until then);
// EndOfDayId: the end of day its sales report filled in.
public sealed record ZReportResultDto(
    Guid ZReportId, DateOnly Date, PosSyncOutcome Outcome, Guid? SaleId, Guid? TakingsId, int Items, int Quantity, int Wasted,
    decimal SalesValue, decimal Cash, decimal Card, decimal Tax, IReadOnlyList<string> Warnings, Guid? EndOfDayId = null);

// The day as the POS's Z reports give it, every shift's together: the end of day's sales report
// (its section 6), the shifts' numbers, and the notes its takings go into the safe with.
public static class PosDayFigures
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web) { Converters = { new JsonStringEnumConverter() } };

    public static ZReportInput Read(PosZReport report) => JsonSerializer.Deserialize<ZReportInput>(report.Payload, Json)!;

    // None: no report is the day's.
    public static Costing.Domain.EndOfDay.PosSalesFigures? Of(IReadOnlyList<ZReportInput> reports)
    {
        if (reports.Count == 0)
            return null;
        var discounts = reports.Sum(r => r.Takings.DiscountsAmount);
        var cash = reports.Sum(r => r.Takings.Cash);
        // The cash's own tax, as each drawer took it: what it collected less the cash before tax.
        decimal? cashTax = reports.All(r => r.Till is not null) ? Math.Max(0, reports.Sum(r => r.Till!.CashCollected - r.Takings.Cash)) : null;
        return new Costing.Domain.EndOfDay.PosSalesFigures(
            cash, reports.Sum(r => r.Takings.Card), reports.Sum(r => r.Takings.Tax), reports.Sum(r => r.Takings.VoidsAmount),
            reports.Sum(r => r.Till?.OpeningFloat ?? 0), discounts, Discounts.Clean(discounts, reports.SelectMany(r => r.Takings.DiscountReasons ?? [])),
            cashTax);
    }

    public static string Shifts(IEnumerable<ZReportInput> reports) =>
        string.Join(", ", reports.Select(r => r.ShiftNumber).OfType<int>().Distinct().Order());

    // The takings' notes: from the POS, its shifts, the void reasons, who confirmed them.
    public static string TakingsNotes(IReadOnlyList<ZReportInput> reports, string confirmedBy, string? overriddenBy)
    {
        var reasons = reports.SelectMany(r => r.Takings.VoidReasons ?? [])
            .GroupBy(r => r.Reason.Trim(), StringComparer.OrdinalIgnoreCase)
            .Select(g => $"{g.Key} ×{g.Sum(r => r.Count)} {g.Sum(r => r.Amount).ToString("N2", CultureInfo.InvariantCulture)}")
            .ToList();
        var shifts = Shifts(reports);
        var notes = $"From the POS{(shifts.Length > 0 ? $", shift {shifts}" : "")}, confirmed on the end of day by {confirmedBy}"
            + (overriddenBy is null ? "" : $" (figures overridden by {overriddenBy})")
            + (reasons.Count > 0 ? $" · voids: {string.Join("; ", reasons)}" : "");
        return notes.Length > SafeTransaction.MaxNotesLength ? notes[..SafeTransaction.MaxNotesLength] : notes;
    }
}

// The end of day a POS document lands on: its business day's, started, or a new draft that waits
// its turn to be handed in; never one handed in (undone in Costing, the POS sends it again), nor a
// day before the last one closed.
internal static class PosEndOfDay
{
    public static async Task<Costing.Domain.EndOfDay.EndOfDayReport> OpenAsync(
        Costing.Domain.EndOfDay.IEndOfDayRepository days, DateOnly date, string by, CancellationToken cancellationToken)
    {
        var day = await days.GetByDateAsync(date, cancellationToken);
        if (day is { IsSubmitted: true })
            throw new DomainException(
                $"The end of day of {Day(date)} is handed in already: undo it in Costing (End of the day → Undo & reopen day), then send the shift again. · تم تقفيل اليوم بالفعل.");
        if (day is null)
        {
            if (await days.LastSubmittedDateAsync(cancellationToken) is { } last && date <= last)
                throw new DomainException($"{Day(date)} is before the last day closed ({Day(last)}): its end of day cannot take it. · يوم مغلق.");
            days.Add(day = new Costing.Domain.EndOfDay.EndOfDayReport(Guid.NewGuid(), date, by));
        }
        return day;
    }

    private static string Day(DateOnly date) => date.ToString("d MMM yyyy", CultureInfo.InvariantCulture);
}

public sealed record ReceiveZReportCommand(ZReportInput Report, string Source) : IRequest<ZReportResultDto>, IRetryOnConflict, IChecksBooksItself;

internal sealed class ReceiveZReportHandler(
    IPosZReportRepository reports,
    IPosDayRepository days,
    IMenuRepository menu,
    IRecipeRepository recipes,
    IComboOfferRepository combos,
    ISalesReceiptRepository sales,
    ISafeTransactionRepository safe,
    IStockMovementRepository movements,
    SaleWriter saleWriter,
    TreasuryWriter treasury,
    DeletionTargets deletions,
    IBusinessCalendar calendar,
    IPosSyncJournal journal,
    BooksGuard guard,
    Costing.Application.Company.ICurrentBranch branch,
    Costing.Domain.EndOfDay.IEndOfDayRepository endOfDays,
    IUnitOfWork unitOfWork) : IRequestHandler<ReceiveZReportCommand, ZReportResultDto>
{
    public const string By = "POS";
    public const int MaxLines = 2_000;

    private static readonly JsonSerializerOptions Json = PosDayFigures.Json;
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

    public async Task<ZReportResultDto> Handle(ReceiveZReportCommand request, CancellationToken cancellationToken)
    {
        var report = request.Report;
        var endpoint = request.Source;
        try
        {
            var result = await RecordAsync(report, request.Source, cancellationToken);
            await journal.WriteAsync(new PosSyncLog(endpoint, result.Outcome, Describe(result), report.ZReportId, report.Date,
                JsonSerializer.Serialize(result, Json)), cancellationToken);
            return result;
        }
        catch (DomainException ex)
        {
            await journal.WriteAsync(new PosSyncLog(endpoint, PosSyncOutcome.Refused, ex.Message, report.ZReportId, report.Date), cancellationToken);
            throw;
        }
        catch (NotFoundException ex)
        {
            await journal.WriteAsync(new PosSyncLog(endpoint, PosSyncOutcome.Refused, ex.Message, report.ZReportId, report.Date), cancellationToken);
            throw;
        }
        catch (ConflictException)
        {
            // Run again by the pipeline; logged if it fails for good.
            throw;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            await journal.WriteAsync(new PosSyncLog(endpoint, PosSyncOutcome.Failed, "It could not be recorded: " + ex.GetType().Name, report.ZReportId, report.Date),
                CancellationToken.None);
            throw;
        }
    }

    private async Task<ZReportResultDto> RecordAsync(ZReportInput report, string source, CancellationToken cancellationToken)
    {
        Check(report);
        CheckDate(report.Date);
        var payload = JsonSerializer.Serialize(report, Json);
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(payload))).ToLowerInvariant();

        var existing = await reports.GetByIdAsync(report.ZReportId, cancellationToken);
        // Each branch's till sends its own: one sent by another's is not this one's to change.
        if (existing is not null && existing.BranchId != await branch.BranchIdAsync(cancellationToken))
            throw new DomainException("That Z report was sent by another branch's till: send it with that branch's key. · هذا التقرير من نقطة بيع فرع آخر.");
        if (existing is not null && existing.PayloadHash == hash)
        {
            // Sent again: what it made stands.
            var day = await days.GetByDateAsync(existing.BusinessDate, cancellationToken);
            var handedIn = await endOfDays.GetByDateAsync(existing.BusinessDate, cancellationToken);
            return Result(report, PosSyncOutcome.Unchanged, day?.SaleId, day?.TakingsId, await SaleAsync(day?.SaleId, cancellationToken), [], handedIn?.Id);
        }

        // A day in the books closed is not written, nor one a report moves off: refused, and logged.
        await guard.EnsureOpenAsync([report.Date, existing?.BusinessDate], cancellationToken);
        // Nor a day handed in, or before the last closed: its end of day is as it was confirmed.
        var endOfDay = await PosEndOfDay.OpenAsync(endOfDays, report.Date, By, cancellationToken);
        var movedOff = existing is not null && existing.BusinessDate != report.Date
            ? await PosEndOfDay.OpenAsync(endOfDays, existing.BusinessDate, By, cancellationToken)
            : null;

        var known = await SaleWriter.Menu.LoadAsync(menu, cancellationToken);
        var targets = new MenuTargets(known.Items.Values.ToList(), known.AddOns.Values.ToList());

        // Every line placed on the menu first: a report with a line that cannot be is refused whole.
        Place(report, targets, known);

        var moved = existing is not null && existing.BusinessDate != report.Date ? existing.BusinessDate : (DateOnly?)null;
        if (existing is null)
        {
            existing = new PosZReport(report.ZReportId, report.Date, report.ShiftNumber, source, hash, payload);
            reports.Add(existing);
        }
        else
        {
            existing.Replace(report.Date, report.ShiftNumber, source, hash, payload);
        }

        // The day's records from every one of its shifts' reports; a report moved to another day
        // takes its lines off the day it was on.
        if (moved is { } before)
            await RebuildDayAsync(before, existing, targets, known, movedOff!, cancellationToken);
        var (saleId, takingsId, warnings) = await RebuildDayAsync(report.Date, existing, targets, known, endOfDay, cancellationToken);

        await unitOfWork.SaveChangesAsync(cancellationToken);
        var outcome = existing.Revision == 1 ? PosSyncOutcome.Recorded : PosSyncOutcome.Updated;
        return Result(report, outcome, saleId, takingsId, await SaleAsync(saleId, cancellationToken), warnings, endOfDay.Id);
    }

    // The day's sales summary and its end of day's sales report, made again from the reports of that
    // day: what the POS made of it before voided (its stock put back; takings a report made before
    // the end of day took them, reversed), the new ones recorded.
    private async Task<(Guid? SaleId, Guid? TakingsId, IReadOnlyList<string> Warnings)> RebuildDayAsync(
        DateOnly date, PosZReport current, MenuTargets targets, SaleWriter.Menu known, Costing.Domain.EndOfDay.EndOfDayReport endOfDay,
        CancellationToken cancellationToken)
    {
        var day = await days.GetByDateAsync(date, cancellationToken);
        if (day is null)
        {
            day = new PosDay(Guid.NewGuid(), date);
            days.Add(day);
        }

        // Entered by hand: not the POS's to replace.
        if (await sales.GetDailySummaryAsync(date, cancellationToken) is { } summary && summary.Id != day.SaleId)
            throw new DomainException(
                $"The sales of {Day(date)} were entered by hand ({summary.Lines.Count} items): void them on Sales, then send the Z report again. · " +
                "مبيعات هذا اليوم مُدخلة يدويًا: ألغها من المبيعات ثم أعد إرسال تقرير Z.");
        if (await safe.GetTakingsAsync(date, cancellationToken) is { } takings && takings.Id != day.TakingsId)
            throw new DomainException(
                $"The takings of {Day(date)} were entered by hand ({SaleWriter.Money(takings.TakingsTotal):N2}): void them in the safe, then send the Z report again. · " +
                "إيراد هذا اليوم مُدخل يدويًا: ألغه من الخزنة ثم أعد إرسال تقرير Z.");

        // What the POS made of the day before: voided, unless someone voided it already.
        if (day.SaleId is { } oldSale && await sales.GetByIdAsync(oldSale, cancellationToken) is { IsVoided: false })
            foreach (var reversal in await deletions.DeleteAsync(ApprovalModule.Sale, oldSale, By, cancellationToken))
                movements.Add(reversal);
        if (day.TakingsId is { } oldTakings && await safe.GetByIdAsync(oldTakings, cancellationToken) is { } previous
            && previous.VoidedAtUtc is null && previous.ReversalOf is null)
            await treasury.VoidAsync(previous, By, cancellationToken);

        // Every report of the day: the one in hand as it is now, the rest as kept.
        var dayReports = (await reports.GetByDateAsync(date, cancellationToken))
            .Where(r => r.Id != current.Id)
            .Select(r => JsonSerializer.Deserialize<ZReportInput>(r.Payload, Json)!)
            .ToList();
        if (current.BusinessDate == date)
            dayReports.Add(JsonSerializer.Deserialize<ZReportInput>(current.Payload, Json)!);
        if (dayReports.Count == 0)
        {
            day.Recorded(null, null);
            endOfDay.SyncSalesFromPos(null, string.Empty, By);
            return (null, null, []);
        }

        // The discounts, every shift's together, and why: each reason once, its amounts and counts added.
        var discounts = dayReports.Sum(r => r.Takings.DiscountsAmount);
        var discountReasons = Discounts.Clean(discounts, dayReports.SelectMany(r => r.Takings.DiscountReasons ?? []));

        // The sales summary: each item sold, and each made and voided after the kitchen, as waste.
        // An item with add-ons is its own line, so the add-ons' recipes are costed with it.
        var sold = new Dictionary<(int Item, int? Variant, string AddOns), int>();
        var wasted = new Dictionary<(int Item, int? Variant, string AddOns), int>();
        foreach (var each in dayReports)
        {
            foreach (var item in each.SoldItems)
                Add(sold, Line(item, targets, known), item.Quantity);
            foreach (var item in each.WastedItems ?? [])
                Add(wasted, Line(item, targets, known), item.Quantity);
        }
        var lines = sold.Select(s => new SaleLineInput(s.Key.Item, s.Key.Variant, s.Value, AddOnIds: AddOnIdsOf(s.Key.AddOns)))
            .Concat(wasted.Select(w => new SaleLineInput(w.Key.Item, w.Key.Variant, w.Value, AddOnIds: AddOnIdsOf(w.Key.AddOns), Voided: LineVoid.AfterKitchen)))
            .ToList();

        var warnings = new List<string>();
        Guid? saleId = null;
        if (lines.Count > 0)
        {
            var shifts = string.Join(", ", dayReports.Select(r => r.ShiftNumber).OfType<int>().Order());
            // The summary's lines are at the menu's prices; the discounts come off them, no more than they come to.
            var value = SaleWriter.ValueOf(lines, known);
            var discounted = Math.Min(discounts, value);
            if (discounted < discounts)
                warnings.Add($"The discounts ({discounts.ToString("N2", Invariant)}) are more than the items at the menu's prices " +
                    $"({value.ToString("N2", Invariant)}): the sales summary takes {discounted.ToString("N2", Invariant)}, the takings all of them.");
            var receipt = await saleWriter.RecordAsync(
                new SaleInput(Guid.NewGuid(), null, date, null, SalesChannel.DineIn, PaymentMethod.Cash, lines,
                    DiscountAmount: discounted,
                    Notes: shifts.Length > 0 ? $"POS Z reports, shifts {shifts}" : "POS Z report",
                    DiscountReasons: discounted == discounts ? discountReasons : null),
                SalesSource.DailySummary, By, known, cancellationToken);
            saleId = receipt.Id;
            warnings.AddRange(await WithoutRecipesAsync(lines, known, cancellationToken));
        }

        // The end of day's sales report (section 6): the day's cash, card, tax, voids, floats and
        // discounts, every shift's together, locked as the POS gave them. The takings go into the
        // safe from it when the end of day is confirmed.
        if (dayReports.Sum(r => r.Takings.Tax) > 0 && dayReports.Sum(r => r.Takings.Cash + r.Takings.Card) <= 0)
            throw new DomainException("Tax was collected on a day with no cash or card takings: check the Z report. · ضريبة بدون إيراد.");
        endOfDay.SyncSalesFromPos(PosDayFigures.Of(dayReports), PosDayFigures.Shifts(dayReports), By);
        day.Recorded(saleId, null, discounts, discountReasons);
        return (saleId, null, warnings);
    }

    // A line as the sale takes it: its item and size, and its add-ons by number (sorted, as one key).
    private static (int Item, int? Variant, string AddOns) Line(ZReportItem item, MenuTargets targets, SaleWriter.Menu known)
    {
        var (menuItem, variant) = Place(item, targets, known);
        return (menuItem, variant, string.Join(',', AddOnsOf(item, targets).Order()));
    }

    private static IReadOnlyList<int> AddOnIdsOf(string key) =>
        key.Length == 0 ? [] : key.Split(',').Select(int.Parse).ToList();

    // Its add-ons' codes (A3), each an add-on on the menu.
    private static IReadOnlyList<int> AddOnsOf(ZReportItem item, MenuTargets targets)
    {
        var ids = new List<int>();
        foreach (var code in (item.AddOns ?? []).Select(c => c?.Trim()).Where(c => !string.IsNullOrEmpty(c)))
        {
            var (target, _, _) = targets.Find(code!);
            if (target is not { Kind: RecipeTargetKind.AddOn } addOn)
                throw new DomainException($"{code} on {item.ItemCode} is not an add-on on the menu.");
            ids.Add(addOn.CatalogItemId);
        }
        return ids;
    }

    // Each line on the menu, or the report refused naming every line that is not.
    private static void Place(ZReportInput report, MenuTargets targets, SaleWriter.Menu known)
    {
        var problems = new List<string>();
        foreach (var item in report.SoldItems.Concat(report.WastedItems ?? []))
        {
            try
            {
                Line(item, targets, known);
            }
            catch (DomainException ex)
            {
                problems.Add(ex.Message);
            }
        }
        if (problems.Count > 0)
            throw new DomainException(
                $"{problems.Count} {(problems.Count == 1 ? "line" : "lines")} of the Z report could not be placed on the menu, so nothing was recorded: " +
                string.Join(" ", problems.Distinct().Take(20)) + " · لم يُسجل شيء: بعض الأصناف غير موجودة في المنيو.");
    }

    private static (int Item, int? Variant) Place(ZReportItem item, MenuTargets targets, SaleWriter.Menu known)
    {
        var code = item.ItemCode?.Trim();
        var label = string.IsNullOrEmpty(code) ? item.Name ?? "(no code)" : code;
        var (target, reason, _) = targets.Find(string.IsNullOrEmpty(code) ? item.Name ?? string.Empty : code);
        if (target is not { } found)
            throw new DomainException(reason ?? $"{label}{(item.Name is { } n && n != label ? $" ({n})" : "")} is not on the menu.");
        if (found.Kind != RecipeTargetKind.MenuItem)
            throw new DomainException($"{label} is an add-on: it is sold on an item, not by itself.");
        var menuItem = known.Items[found.CatalogItemId];
        if (found.VariantId is { } variant)
            return (menuItem.Id, variant);
        if (menuItem.Variants.Count == 0)
            return (menuItem.Id, null);
        // Sold by size, the size by its name.
        var size = item.Size?.Trim();
        var match = size is null ? null : menuItem.Variants.SingleOrDefault(v =>
            string.Equals(v.Name, size, StringComparison.OrdinalIgnoreCase) || string.Equals(v.NameAr, size, StringComparison.OrdinalIgnoreCase));
        return match is not null
            ? (menuItem.Id, match.Id)
            : throw new DomainException(size is null
                ? $"{label} ({menuItem.Name}) is sold by size: send its size code ({string.Join(", ", menuItem.Variants.Select(v => $"{menuItem.Id}-{v.Id} {v.Name}"))})."
                : $"{menuItem.Name} has no size {size}: its sizes are {string.Join(", ", menuItem.Variants.Select(v => v.Name))}.");
    }

    private static void Check(ZReportInput report)
    {
        if (report.ZReportId == Guid.Empty)
            throw new DomainException("A Z report needs its id (the POS shift's), so a resend is known for one.");
        if (report.Takings is null)
            throw new DomainException("A Z report needs its takings.");
        var t = report.Takings;
        if (t.Cash < 0 || t.Card < 0 || t.Tax < 0 || t.VoidsAmount < 0)
            throw new DomainException("The cash, card, tax and voids are zero or more. · المبالغ صفر أو أكثر.");
        if (t.Tax > t.Cash + t.Card)
            throw new DomainException("The tax collected cannot be more than the day's sales. · الضريبة لا تزيد عن إجمالي المبيعات.");
        Discounts.Clean(t.DiscountsAmount, t.DiscountReasons);
        var lines = report.SoldItems ?? throw new DomainException("A Z report lists its sold items (none: an empty list).");
        if (lines.Count + (report.WastedItems?.Count ?? 0) > MaxLines)
            throw new DomainException($"A Z report has {MaxLines:N0} lines at most.");
        if (lines.Concat(report.WastedItems ?? []).Any(l => l.Quantity < 1))
            throw new DomainException("Each item's quantity is 1 or more.");
    }

    private void CheckDate(DateOnly date)
    {
        var now = DateTime.UtcNow;
        var latest = new[] { calendar.BusinessDateOf(now), calendar.LocalDateOf(now) }.Max();
        if (date > latest)
            throw new DomainException($"{Day(date)} has not come yet here: check the POS's date and time zone.");
    }

    private async Task<IReadOnlyList<string>> WithoutRecipesAsync(IReadOnlyList<SaleLineInput> lines, SaleWriter.Menu known, CancellationToken cancellationToken)
    {
        var items = lines.Select(l => new SoldItem(l.MenuItemId, l.VariantId, l.AddOnIds ?? [], l.Quantity)).ToList();
        var (relevant, parts) = await recipes.ForSaleAsync(combos, items, cancellationToken);
        return items.Where(i => StockRequirements.For(i, relevant, parts).Count == 0)
            .Select(i => known.Items[i.MenuItemId] is var item && i.VariantId is { } v
                ? $"{item.Name} ({item.Variants.Single(x => x.Id == v).Name})"
                : known.Items[i.MenuItemId].Name)
            .Distinct()
            .Select(name => $"{name} has no recipe: no stock was taken for it.")
            .ToList();
    }

    private async Task<SalesReceipt?> SaleAsync(Guid? id, CancellationToken cancellationToken) =>
        id is { } saleId ? await sales.GetByIdAsync(saleId, cancellationToken) : null;

    private static ZReportResultDto Result(
        ZReportInput report, PosSyncOutcome outcome, Guid? saleId, Guid? takingsId, SalesReceipt? sale, IReadOnlyList<string> warnings, Guid? endOfDayId) =>
        new(report.ZReportId, report.Date, outcome, saleId, takingsId,
            sale?.Lines.Count(l => l.OnBill) ?? 0, sale?.Lines.Where(l => l.OnBill).Sum(l => l.Quantity) ?? 0,
            sale?.Lines.Where(l => !l.OnBill).Sum(l => l.Quantity) ?? 0, sale?.BilledSubtotal ?? 0,
            report.Takings.Cash, report.Takings.Card, report.Takings.Tax, warnings, endOfDayId);

    private static string Describe(ZReportResultDto r) => r.Outcome switch
    {
        PosSyncOutcome.Unchanged => $"Z report of {Day(r.Date)} sent again: nothing changed.",
        _ => $"Z report of {Day(r.Date)} {(r.Outcome == PosSyncOutcome.Updated ? "updated" : "recorded")}: {r.Quantity} sold of {r.Items} items" +
             (r.Wasted > 0 ? $", {r.Wasted} wasted" : "") +
             $"; end of day's sales report {r.Cash.ToString("N2", Invariant)} cash, {r.Card.ToString("N2", Invariant)} card, {r.Tax.ToString("N2", Invariant)} tax" +
             (r.Warnings.Count > 0 ? $". {r.Warnings.Count} without a recipe." : "."),
    };

    private static void Add<TKey>(Dictionary<TKey, int> into, TKey key, int quantity) where TKey : notnull =>
        into[key] = into.GetValueOrDefault(key) + quantity;

    private static string Day(DateOnly date) => date.ToString("d MMM yyyy", Invariant);
}

// ---- The POS's own event envelope (POST …/events) ----

// What the POS sends every linked system: {id, kind, branchCode, occurredAtUtc, data}. Costing uses
// day.closed (a shift's Z report); any other kind is answered and left.
public static class PosEvents
{
    public const string DayClosed = "day.closed";

    public static ZReportInput DayClosedReport(JsonElement data)
    {
        var shiftId = Guid(data, "shiftId");
        var date = DateOnly.Parse(Text(data, "businessDate") ?? throw new DomainException("day.closed has no businessDate."), CultureInfo.InvariantCulture);
        var takings = data.TryGetProperty("takings", out var t) ? t : throw new DomainException("day.closed has no takings.");
        var before = Number(Child(takings, "voidsBefore"), "amount");
        var after = Child(takings, "voidsAfter");
        var reasons = new List<ZReportVoidReason>();
        if (after is { } a && a.TryGetProperty("reasons", out var listed) && listed.ValueKind == JsonValueKind.Array)
            reasons.AddRange(listed.EnumerateArray().Select(r =>
                new ZReportVoidReason(Text(r, "reason") ?? "No reason", (int)Number(r, "count"), Number(r, "amount"))));
        if (Number(Child(takings, "voidsBefore"), "count") is var count and > 0)
            reasons.Add(new ZReportVoidReason("Before kitchen", (int)count, before));

        // The discounts and promos taken off the menu prices, and why (each reason, its amount and on
        // how many checks).
        var discountReasons = takings.TryGetProperty("discountReasons", out var given) && given.ValueKind == JsonValueKind.Array
            ? given.EnumerateArray().Select(r => new DiscountReason(Text(r, "reason") ?? "No reason", Number(r, "amount"), (int)Number(r, "count")))
                .Where(r => r.Amount != 0 || r.Count != 0).ToList()
            : null;

        // The till as the shift closed it: the float, the cash and card it took with their tax, what
        // the drawer should have held and what was counted in it.
        ZReportTill? till = null;
        if (Child(data, "till") is { } drawer)
            till = new ZReportTill(
                Number(drawer, "openingFloat"),
                Has(drawer, "cashCollected") ? Number(drawer, "cashCollected") : Number(takings, "cashTotal"),
                Has(drawer, "cardCollected") ? Number(drawer, "cardCollected") : Number(takings, "cardTotal"),
                Optional(drawer, "expectedCash"), Optional(drawer, "actualCountedCash"), Optional(drawer, "cashOverShort"),
                Text(drawer, "closedBy"),
                data.TryGetProperty("closedAtUtc", out var at) && at.ValueKind == JsonValueKind.String && at.TryGetDateTime(out var closed) ? closed : null,
                Number(drawer, "paidOutOfDrawer"), Number(drawer, "creditInvoices"));

        return new ZReportInput(
            shiftId, date, data.TryGetProperty("shiftNumber", out var n) && n.ValueKind == JsonValueKind.Number ? n.GetInt32() : null,
            new ZReportTakings(Number(takings, "cash"), Number(takings, "card"), Number(takings, "tax"), before + Number(after, "amount"), reasons,
                Number(takings, "discountsAmount"), discountReasons),
            Items(data, "soldItems"), Items(data, "waste"), till);
    }

    private static bool Has(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number;

    private static decimal? Optional(JsonElement element, string name) => Has(element, name) ? element.GetProperty(name).GetDecimal() : null;

    // Lines of an item, size and add-ons given once a channel (dine-in, takeaway, delivery,
    // aggregators): one line for the day, their quantities together. Add-ons by code: "A3", or { code }.
    private static IReadOnlyList<ZReportItem> Items(JsonElement data, string name) =>
        data.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Select(i => new ZReportItem(
                    Text(i, "itemCode") ?? (i.TryGetProperty("code", out var c) ? c.ToString() : string.Empty),
                    (int)Number(i, "quantity"), Text(i, "size"), Text(i, "name"), Text(i, "reason"), AddOnCodes(i)))
                .GroupBy(i => (i.ItemCode, Size: i.Size?.Trim().ToUpperInvariant(), Reason: name == "waste" ? i.Reason : null,
                    AddOns: string.Join(',', (i.AddOns ?? []).Order(StringComparer.OrdinalIgnoreCase))))
                .Select(g => g.First() with { Quantity = g.Sum(i => i.Quantity) })
                .ToList()
            : [];

    private static IReadOnlyList<string>? AddOnCodes(JsonElement line) =>
        line.TryGetProperty("addOns", out var addOns) && addOns.ValueKind == JsonValueKind.Array
            ? addOns.EnumerateArray()
                .Select(a => a.ValueKind == JsonValueKind.String ? a.GetString() : a.ValueKind == JsonValueKind.Object ? Text(a, "code") : null)
                .OfType<string>().Where(code => code.Length > 0).ToList()
            : null;

    private static JsonElement? Child(JsonElement element, string name) =>
        element.TryGetProperty(name, out var child) && child.ValueKind == JsonValueKind.Object ? child : null;

    private static string? Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;

    private static decimal Number(JsonElement? element, string name) =>
        element is { } e && e.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetDecimal() : 0;

    private static System.Guid Guid(JsonElement element, string name) =>
        Text(element, name) is { } text && System.Guid.TryParse(text, out var id) ? id : throw new DomainException($"day.closed has no {name}.");
}
