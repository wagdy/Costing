using System.Globalization;
using System.Text.Json;
using MediatR;
using Costing.Application.Common;
using Costing.Domain.Common;
using Costing.Domain.EndOfDay;
using Costing.Domain.Integrations;

namespace Costing.Application.Integrations;

// Visa / Card terminal settlement slip photo (or manager override audit) synced from the POS when
// a shift closes. Idempotent by ExternalSlipId; stored durably per branch and business day so the
// owner can audit slips in End of Day -> Revenue before confirming the day and in history.
public sealed record PosCardSlipInput(
    Guid SlipId,
    Guid ShiftId,
    int? ShiftNumber,
    DateOnly BusinessDate,
    decimal ExpectedCardAmount,
    decimal? TerminalTotal,
    string? CashierName,
    DateTime? ClosedAtUtc,
    DateTime CapturedAtUtc,
    string? FileName,
    string? ContentType,
    byte[]? ImageBytes,
    bool IsOverride,
    string? OverrideReason,
    string? OverrideByUserName);

public sealed record PosCardSlipResultDto(Guid SlipId, PosSyncOutcome Outcome, DateOnly Date, string Message);

public sealed record ReceivePosCardSlipCommand(PosCardSlipInput Slip) : IRequest<PosCardSlipResultDto>, IRetryOnConflict;

internal sealed class ReceivePosCardSlipHandler(
    IPosCardSettlementSlipRepository slips,
    IPosSyncJournal journal,
    IUnitOfWork unitOfWork) : IRequestHandler<ReceivePosCardSlipCommand, PosCardSlipResultDto>
{
    public async Task<PosCardSlipResultDto> Handle(ReceivePosCardSlipCommand request, CancellationToken cancellationToken)
    {
        var s = request.Slip;
        try
        {
            if (await slips.GetByExternalSlipIdAsync(s.SlipId, cancellationToken) is { } existing)
            {
                var dupMsg = $"Card settlement slip {s.SlipId} for {s.BusinessDate:yyyy-MM-dd} already recorded.";
                await journal.WriteAsync(new PosSyncLog(PosCardSlipEvent.Kind, PosSyncOutcome.Unchanged, dupMsg, s.ShiftId, s.BusinessDate), cancellationToken);
                return new PosCardSlipResultDto(existing.Id, PosSyncOutcome.Unchanged, existing.BusinessDate, dupMsg);
            }

            PosCardSettlementSlip entity;
            if (s.IsOverride)
            {
                entity = PosCardSettlementSlip.CreateOverride(
                    s.SlipId, s.ShiftId, s.BusinessDate, s.ShiftNumber, s.CashierName, s.ExpectedCardAmount,
                    s.OverrideReason, s.OverrideByUserName, s.CapturedAtUtc, s.ClosedAtUtc);
            }
            else
            {
                var contentType = s.ContentType ?? "image/jpeg";
                var bytes = s.ImageBytes ?? [];
                if (!UploadedFile.LooksLike(contentType, bytes))
                    throw new DomainException("Card settlement slip file does not match its declared image type.");
                entity = PosCardSettlementSlip.CreateSlip(
                    s.SlipId, s.ShiftId, s.BusinessDate, s.ShiftNumber, s.CashierName, s.ExpectedCardAmount,
                    s.TerminalTotal, s.FileName, contentType, bytes, s.CapturedAtUtc, s.ClosedAtUtc);
            }

            slips.Add(entity);
            await unitOfWork.SaveChangesAsync(cancellationToken);

            var msg = s.IsOverride
                ? $"Shift {s.ShiftNumber?.ToString(CultureInfo.InvariantCulture) ?? "?"} card slip override recorded for {s.BusinessDate:yyyy-MM-dd}."
                : $"Shift {s.ShiftNumber?.ToString(CultureInfo.InvariantCulture) ?? "?"} card settlement slip ({entity.SizeBytes} B) recorded for {s.BusinessDate:yyyy-MM-dd}.";
            await journal.WriteAsync(new PosSyncLog(PosCardSlipEvent.Kind, PosSyncOutcome.Recorded, msg, s.ShiftId, s.BusinessDate), cancellationToken);
            return new PosCardSlipResultDto(entity.Id, PosSyncOutcome.Recorded, entity.BusinessDate, msg);
        }
        catch (Exception ex) when (ex is DomainException or NotFoundException)
        {
            await journal.WriteAsync(new PosSyncLog(PosCardSlipEvent.Kind, PosSyncOutcome.Refused, ex.Message, s.ShiftId, s.BusinessDate), cancellationToken);
            throw;
        }
    }
}

public static class PosCardSlipEvent
{
    public const string Kind = "card-settlement-slip";

    public static PosCardSlipInput Read(JsonElement data)
    {
        var slipId = ReadGuid(data, "slipId") ?? throw new DomainException("slipId is required.");
        var shiftId = ReadGuid(data, "shiftId") ?? Guid.Empty;
        var shiftNumber = ReadInt(data, "shiftNumber");
        var dateText = ReadString(data, "businessDate") ?? throw new DomainException("businessDate is required.");
        if (!DateOnly.TryParseExact(dateText, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date))
            throw new DomainException($"businessDate '{dateText}' must be yyyy-MM-dd.");

        var expectedCard = ReadDecimal(data, "expectedCardAmount") ?? 0m;
        var terminalTotal = ReadDecimal(data, "terminalTotal");
        var cashierName = ReadString(data, "cashierName");
        var closedAtUtc = ReadDateTime(data, "closedAtUtc");
        var capturedAtUtc = ReadDateTime(data, "capturedAtUtc") ?? DateTime.UtcNow;
        var fileName = ReadString(data, "fileName");
        var contentType = ReadString(data, "contentType");
        var isOverride = data.TryGetProperty("isOverride", out var ov) && ov.ValueKind == JsonValueKind.True;
        var overrideReason = ReadString(data, "overrideReason");
        var overrideByUserName = ReadString(data, "overrideByUserName");

        byte[]? bytes = null;
        if (ReadString(data, "base64") is { Length: > 0 } b64)
            bytes = Convert.FromBase64String(b64);

        return new PosCardSlipInput(
            slipId, shiftId, shiftNumber, date, expectedCard, terminalTotal, cashierName,
            closedAtUtc, capturedAtUtc, fileName, contentType, bytes, isOverride, overrideReason, overrideByUserName);
    }

    private static string? ReadString(JsonElement el, string name) =>
        el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static Guid? ReadGuid(JsonElement el, string name) =>
        ReadString(el, name) is { } s && Guid.TryParse(s, out var g) ? g : null;

    private static int? ReadInt(JsonElement el, string name) =>
        el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetInt32(out var v) ? v : null;

    private static decimal? ReadDecimal(JsonElement el, string name) =>
        el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number && p.TryGetDecimal(out var v) ? v : null;

    private static DateTime? ReadDateTime(JsonElement el, string name) =>
        ReadString(el, name) is { } s && DateTime.TryParse(s, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out var dt)
            ? dt
            : null;
}
