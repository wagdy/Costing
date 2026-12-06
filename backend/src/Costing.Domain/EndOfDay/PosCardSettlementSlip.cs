using Costing.Domain.Common;
using Costing.Domain.Company;

namespace Costing.Domain.EndOfDay;

// A Visa/Card terminal settlement slip photo (or a manager override audit record) synced from the
// POS when a shift closes. Kept per business day and branch so the owner can visually match the
// printed terminal slip(s) against the recorded card revenue in End of Day -> Revenue before
// confirming the day, and retain them for historical audit. Image bytes live durably in PostgreSQL
// bytea (Railway-safe across container redeploys).
public sealed class PosCardSettlementSlip : AggregateRoot, IBranchOwned
{
    public const int MaxImageBytes = 4 * 1024 * 1024;
    public const int MaxFileName = 200;
    public const int MaxCashierName = 200;
    public const int MaxOverrideReason = 400;

    public static readonly IReadOnlySet<string> AllowedTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "image/jpeg",
        "image/webp",
        "image/png",
    };

    private PosCardSettlementSlip() { }

    public Guid BranchId { get; private set; }
    public void AssignBranch(Guid branchId) => BranchId = branchId;

    public DateOnly BusinessDate { get; private set; }
    public Guid ExternalSlipId { get; private set; }
    public Guid ExternalShiftId { get; private set; }
    public int? ShiftNumber { get; private set; }
    public string? CashierName { get; private set; }
    public decimal ExpectedCardAmount { get; private set; }
    public decimal? TerminalTotal { get; private set; }
    public string? FileName { get; private set; }
    public string? ContentType { get; private set; }
    public int SizeBytes { get; private set; }
    public byte[]? ImageData { get; private set; }
    public DateTime CapturedAtUtc { get; private set; }
    public DateTime? ClosedAtUtc { get; private set; }
    public bool IsOverride { get; private set; }
    public string? OverrideReason { get; private set; }
    public string? OverrideByUserName { get; private set; }
    public DateTime ReceivedAtUtc { get; private set; }

    public static PosCardSettlementSlip CreateSlip(
        Guid externalSlipId,
        Guid externalShiftId,
        DateOnly businessDate,
        int? shiftNumber,
        string? cashierName,
        decimal expectedCardAmount,
        decimal? terminalTotal,
        string? fileName,
        string contentType,
        byte[] imageData,
        DateTime capturedAtUtc,
        DateTime? closedAtUtc)
    {
        if (externalSlipId == Guid.Empty)
            throw new DomainException("Slip id is required.");
        if (!AllowedTypes.Contains(contentType))
            throw new DomainException("Card settlement slip must be a JPEG, WebP, or PNG image.");
        if (imageData is null || imageData.Length == 0 || imageData.Length > MaxImageBytes)
            throw new DomainException("Card settlement slip image must be under 4 MB.");
        if (terminalTotal is < 0)
            throw new DomainException("Terminal total cannot be negative.");

        var cleanName = string.IsNullOrWhiteSpace(fileName) ? "visa-slip.jpg" : Path.GetFileName(fileName.Trim());
        return new PosCardSettlementSlip
        {
            Id = Guid.NewGuid(),
            ExternalSlipId = externalSlipId,
            ExternalShiftId = externalShiftId,
            BusinessDate = businessDate,
            ShiftNumber = shiftNumber,
            CashierName = Trim(cashierName, MaxCashierName),
            ExpectedCardAmount = Math.Round(Math.Max(0, expectedCardAmount), 2, MidpointRounding.AwayFromZero),
            TerminalTotal = terminalTotal.HasValue ? Math.Round(terminalTotal.Value, 2, MidpointRounding.AwayFromZero) : null,
            FileName = cleanName[..Math.Min(cleanName.Length, MaxFileName)],
            ContentType = contentType.Trim().ToLowerInvariant(),
            SizeBytes = imageData.Length,
            ImageData = imageData,
            CapturedAtUtc = capturedAtUtc,
            ClosedAtUtc = closedAtUtc,
            IsOverride = false,
            ReceivedAtUtc = DateTime.UtcNow,
        };
    }

    public static PosCardSettlementSlip CreateOverride(
        Guid externalSlipId,
        Guid externalShiftId,
        DateOnly businessDate,
        int? shiftNumber,
        string? cashierName,
        decimal expectedCardAmount,
        string? overrideReason,
        string? overrideByUserName,
        DateTime capturedAtUtc,
        DateTime? closedAtUtc)
    {
        if (externalSlipId == Guid.Empty)
            throw new DomainException("Slip id is required.");

        return new PosCardSettlementSlip
        {
            Id = Guid.NewGuid(),
            ExternalSlipId = externalSlipId,
            ExternalShiftId = externalShiftId,
            BusinessDate = businessDate,
            ShiftNumber = shiftNumber,
            CashierName = Trim(cashierName, MaxCashierName),
            ExpectedCardAmount = Math.Round(Math.Max(0, expectedCardAmount), 2, MidpointRounding.AwayFromZero),
            TerminalTotal = null,
            FileName = null,
            ContentType = null,
            SizeBytes = 0,
            ImageData = null,
            CapturedAtUtc = capturedAtUtc,
            ClosedAtUtc = closedAtUtc,
            IsOverride = true,
            OverrideReason = Trim(overrideReason, MaxOverrideReason) ?? "Manager override",
            OverrideByUserName = Trim(overrideByUserName, MaxCashierName),
            ReceivedAtUtc = DateTime.UtcNow,
        };
    }

    private static string? Trim(string? value, int max)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var t = value.Trim();
        return t.Length <= max ? t : t[..max];
    }
}

// Lightweight projection without ImageData bytes for EOD listing.
public sealed record PosCardSettlementSlipMeta(
    Guid Id,
    Guid ExternalSlipId,
    Guid ExternalShiftId,
    DateOnly BusinessDate,
    int? ShiftNumber,
    string? CashierName,
    decimal ExpectedCardAmount,
    decimal? TerminalTotal,
    string? FileName,
    string? ContentType,
    int SizeBytes,
    DateTime CapturedAtUtc,
    DateTime? ClosedAtUtc,
    bool IsOverride,
    string? OverrideReason,
    string? OverrideByUserName);

public interface IPosCardSettlementSlipRepository
{
    Task<IReadOnlyList<PosCardSettlementSlipMeta>> GetForDateAsync(DateOnly date, CancellationToken cancellationToken = default);
    Task<PosCardSettlementSlip?> GetByExternalSlipIdAsync(Guid externalSlipId, CancellationToken cancellationToken = default);
    Task<PosCardSettlementSlip?> GetByIdAsync(Guid id, CancellationToken cancellationToken = default);
    void Add(PosCardSettlementSlip slip);
}
