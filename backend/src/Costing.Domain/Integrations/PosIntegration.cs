using Costing.Domain.Common;
using Costing.Domain.Sales;
using Costing.Domain.Company;

namespace Costing.Domain.Integrations;

// The restaurant's point of sale, linked (ربط نقطة البيع): it reads the menu from here and sends
// each shift's Z report, which becomes the day's sales summary (its stock taken by the recipes)
// and the day's takings in the safe. It proves itself by a key a manager makes here and pastes
// into the POS; only the key's hash is kept, never the key. One a branch: each branch's till has
// its own key, and what it sends is that branch's (the first branch's link keeps the id it had).
public sealed class PosLink : AggregateRoot
{
    public static readonly Guid SingletonId = new("7d3c1b2a-5e4f-4a6b-9c8d-0f1e2d3c4b5a");
    public const int HashLength = 64;
    public const int HintLength = 12;

    private PosLink() { }

    public static PosLink Create(Guid? branchId = null) =>
        branchId is { } branch && branch != Branch.DefaultId ? new() { Id = Guid.NewGuid(), BranchId = branch } : new() { Id = SingletonId, BranchId = Branch.DefaultId };

    public Guid BranchId { get; private set; }

    // SHA-256 of the key, hex; and its last characters, to tell which key the POS has.
    public string? KeyHash { get; private set; }
    public string? KeyHint { get; private set; }
    public DateTime? KeyCreatedAtUtc { get; private set; }
    public string? KeyCreatedBy { get; private set; }

    public bool HasKey => KeyHash is not null;

    // The other way: where Costing reads the branch's day live from the POS (its online mirror, or the
    // restaurant's POS), and the key the POS gave for it (POS_LIVE_SUMMARY_API_KEY), kept encrypted
    // (IHrKeyProtector: readable on this server alone), its last characters to tell which it is.
    public const int MaxLiveUrlLength = 300;
    public string? LiveUrl { get; private set; }
    public string? LiveKeyProtected { get; private set; }
    public string? LiveKeyHint { get; private set; }
    public DateTime? LiveSetAtUtc { get; private set; }
    public string? LiveSetBy { get; private set; }

    public bool HasLive => LiveUrl is not null && LiveKeyProtected is not null;

    // A key left out keeps the one there is; an address left out switches the live link off.
    public void SetLive(string? url, string? protectedKey, string? hint, string by)
    {
        var trimmed = url?.Trim().TrimEnd('/');
        if (!string.IsNullOrEmpty(trimmed)
            && (trimmed.Length > MaxLiveUrlLength || !Uri.TryCreate(trimmed, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")))
            throw new DomainException("Enter the POS's address: https://your-pos.up.railway.app. · عنوان نقطة البيع.");
        LiveUrl = string.IsNullOrEmpty(trimmed) ? null : trimmed;
        if (protectedKey is not null)
        {
            LiveKeyProtected = protectedKey;
            LiveKeyHint = hint is { Length: > HintLength } ? hint[^HintLength..] : hint;
        }
        if (LiveUrl is null)
            (LiveKeyProtected, LiveKeyHint) = (null, null);
        LiveSetAtUtc = DateTime.UtcNow;
        LiveSetBy = by;
    }

    // A new key: the one before stops working at once.
    public void SetKey(string hash, string hint, string by)
    {
        if (hash.Length != HashLength)
            throw new DomainException("A key's hash is 64 hex characters.");
        KeyHash = hash;
        KeyHint = hint.Length > HintLength ? hint[^HintLength..] : hint;
        KeyCreatedAtUtc = DateTime.UtcNow;
        KeyCreatedBy = by;
    }
}

// One shift's Z report as the POS sent it, by the POS's own id for it: sent again (the answer was
// lost), it is the same report; sent changed (the shift was corrected), it replaces what it was.
public sealed class PosZReport : AggregateRoot, IBranchOwned
{
    // The branch that keeps it (IBranchOwned): given when it is saved, or kept from its original.
    public Guid BranchId { get; private set; }

    public void AssignBranch(Guid branchId) => BranchId = branchId;

    private PosZReport() { }

    public PosZReport(Guid id, DateOnly businessDate, int? shiftNumber, string source, string payloadHash, string payload)
    {
        if (id == Guid.Empty)
            throw new DomainException("A Z report needs its id from the POS.");
        Id = id;
        ReceivedAtUtc = DateTime.UtcNow;
        Set(businessDate, shiftNumber, source, payloadHash, payload);
        Revision = 1;
    }

    public DateOnly BusinessDate { get; private set; }
    public int? ShiftNumber { get; private set; }

    // Which endpoint it came by: z-report or events (day.closed).
    public string Source { get; private set; } = string.Empty;

    // SHA-256 of the report as read, to know a resend from a change.
    public string PayloadHash { get; private set; } = string.Empty;
    public string Payload { get; private set; } = string.Empty;
    public DateTime ReceivedAtUtc { get; private set; }
    public DateTime UpdatedAtUtc { get; private set; }
    public int Revision { get; private set; }

    public void Replace(DateOnly businessDate, int? shiftNumber, string source, string payloadHash, string payload)
    {
        Set(businessDate, shiftNumber, source, payloadHash, payload);
        Revision += 1;
    }

    // Its day undone (the end of day reversed): the same report sent again is recorded again, not
    // taken for a resend.
    public void Forgotten()
    {
        PayloadHash = string.Empty;
        UpdatedAtUtc = DateTime.UtcNow;
    }

    private void Set(DateOnly businessDate, int? shiftNumber, string source, string payloadHash, string payload)
    {
        BusinessDate = businessDate;
        ShiftNumber = shiftNumber;
        Source = source;
        PayloadHash = payloadHash;
        Payload = payload;
        UpdatedAtUtc = DateTime.UtcNow;
    }
}

// A business day as the POS made it: the sales summary recorded from that day's Z reports (every
// shift's, together), and the takings its end of day put into the safe from them once confirmed, so
// a report sent again or changed replaces exactly these and nothing a person entered.
public sealed class PosDay : AggregateRoot, IBranchOwned
{
    private readonly List<DiscountReason> _discountReasons = [];

    private PosDay() { }

    // One a business day in each branch: the branch whose till sent its reports.
    public Guid BranchId { get; private set; }

    public void AssignBranch(Guid branchId) => BranchId = branchId;

    public PosDay(Guid id, DateOnly date)
    {
        Id = id;
        Date = date;
    }

    public DateOnly Date { get; private set; }
    public Guid? SaleId { get; private set; }
    public Guid? TakingsId { get; private set; }
    public DateTime UpdatedAtUtc { get; private set; }

    // The day's discounts and why, every shift's together, as the reports gave them.
    public decimal DiscountsAmount { get; private set; }
    public IReadOnlyList<DiscountReason> DiscountReasons => _discountReasons.AsReadOnly();

    // Its end of day undone: what it made voided, nothing recorded until a report comes again.
    public void Undone() => Recorded(null, null);

    // Its end of day confirmed: the takings it put into the safe from the POS's sales report.
    public void TakingsIn(Guid takingsId)
    {
        TakingsId = takingsId;
        UpdatedAtUtc = DateTime.UtcNow;
    }

    public void Recorded(Guid? saleId, Guid? takingsId, decimal discounts = 0, IReadOnlyList<DiscountReason>? discountReasons = null)
    {
        SaleId = saleId;
        TakingsId = takingsId;
        DiscountsAmount = Discounts.Money(discounts);
        _discountReasons.Clear();
        _discountReasons.AddRange(discountReasons ?? []);
        UpdatedAtUtc = DateTime.UtcNow;
    }
}

public enum PosSyncOutcome
{
    // A Z report's day recorded for the first time.
    Recorded = 1,

    // A changed Z report: the day's records replaced.
    Updated = 2,

    // The same Z report sent again: nothing changed.
    Unchanged = 3,

    // Not taken, and nothing recorded: why is in the message (an item not on the menu, a day
    // entered by hand, the amounts).
    Refused = 4,

    // A wrong key, or none.
    Unauthorized = 5,

    // Failed on this side; nothing recorded.
    Failed = 6,

    // Read and answered: the menu, the link test, an event Costing does not use.
    Served = 7,
}

// Every call from the POS, as it went: when, what, the outcome and why. Kept apart from what the
// call recorded, so a call refused or failed is still in the log.
public sealed class PosSyncLog
{
    public const int MaxMessage = 1000;
    public const int MaxDetail = 4000;

    private PosSyncLog() { }

    public PosSyncLog(string endpoint, PosSyncOutcome outcome, string message, Guid? zReportId = null, DateOnly? businessDate = null, string? detail = null)
    {
        Id = Guid.NewGuid();
        AtUtc = DateTime.UtcNow;
        Endpoint = endpoint.Length > 60 ? endpoint[..60] : endpoint;
        Outcome = outcome;
        Message = message.Length > MaxMessage ? message[..MaxMessage] : message;
        ZReportId = zReportId;
        BusinessDate = businessDate;
        Detail = detail is { Length: > MaxDetail } ? detail[..MaxDetail] : detail;
    }

    public Guid Id { get; private set; }
    public DateTime AtUtc { get; private set; }
    public string Endpoint { get; private set; } = string.Empty;
    public PosSyncOutcome Outcome { get; private set; }
    public string Message { get; private set; } = string.Empty;
    public Guid? ZReportId { get; private set; }
    public DateOnly? BusinessDate { get; private set; }
    public string? Detail { get; private set; }

    // The branch whose till called: none for a call refused for its key.
    public Guid? BranchId { get; private set; }

    public void AtBranch(Guid? branchId) => BranchId ??= branchId;
}

public interface IPosLinkStore
{
    // The branch worked in's, made the first time it is asked for.
    Task<PosLink> GetAsync(CancellationToken cancellationToken = default);

    // Every branch's, to know whose till a key is.
    Task<IReadOnlyList<PosLink>> GetAllAsync(CancellationToken cancellationToken = default);
}

public interface IPosZReportRepository : IRepository<PosZReport>
{
    Task<IReadOnlyList<PosZReport>> GetByDateAsync(DateOnly date, CancellationToken cancellationToken = default);
}

public interface IPosDayRepository : IRepository<PosDay>
{
    Task<PosDay?> GetByDateAsync(DateOnly date, CancellationToken cancellationToken = default);
}

// Written apart from the call's own work: a refused or failed call is logged all the same.
public interface IPosSyncJournal
{
    Task WriteAsync(PosSyncLog entry, CancellationToken cancellationToken = default);

    Task<IReadOnlyList<PosSyncLog>> RecentAsync(int count, CancellationToken cancellationToken = default);
}
