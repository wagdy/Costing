using System.Text.Json;
using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Costing.Api.Auth;
using Costing.Application.Company;
using Costing.Application.Integrations;
using Costing.Domain.Access;
using Costing.Domain.Common;
using Costing.Domain.Integrations;

namespace Costing.Api.Controllers;

// What the restaurant's POS calls (api/integrations/pos), proving itself with the key made on
// Settings → POS Integration, in X-API-Key (or X-Pos-Node-Key, as the POS also sends it):
//   GET  ping       the link test
//   GET  menu       the menu, for the POS to take as its own (what POS → Menu visibility hides left out)
//   GET  config     its named discounts and its staff (PINs as salted hashes), with an ETag
//   POST z-report   a shift's Z report
//   POST events     the POS's own envelope: day.closed is a shift's Z report; paid-out (an
//                   expense, a driver's payout, a supplier payment, an advance) and credit-invoice
//                   are the floor's documents, each into its day's end of day
// No user signs in for these. A wrong key, or none, is refused and logged.
[ApiController]
[Route("api/integrations/pos")]
[AllowAnonymous]
[TypeFilter(typeof(PosKeyFilter))]
public sealed class PosIntegrationController(ISender sender, IPosSyncJournal journal) : ControllerBase
{
    [HttpGet("ping")]
    public async Task<IActionResult> Ping(CancellationToken cancellationToken)
    {
        var company = await sender.Send(new GetCompanySettingsQuery(), cancellationToken);
        await journal.WriteAsync(new PosSyncLog("ping", PosSyncOutcome.Served, "Link tested from the POS."), cancellationToken);
        return Ok(new { ok = true, system = "Costing", company = company.Name, atUtc = DateTime.UtcNow });
    }

    [HttpGet("menu")]
    public async Task<PosMenuDto> Menu(CancellationToken cancellationToken)
    {
        var menu = await sender.Send(new GetPosMenuQuery(ForPos: true), cancellationToken);
        await journal.WriteAsync(new PosSyncLog("menu", PosSyncOutcome.Served,
            $"Menu read by the POS: {menu.Items.Count} items, {menu.Items.Sum(i => i.Sizes.Count)} sizes, {menu.Categories.Count} categories."), cancellationToken);
        return menu;
    }

    // What the POS works by, offline (POS → Discounts, Users): its named discounts and its staff, the
    // PINs as salted hashes. Unchanged since the POS last read it (If-None-Match), 304 and nothing else
    // unless force=true is explicitly requested.
    [HttpGet("config")]
    public async Task<IActionResult> Config([FromQuery] bool force = false, CancellationToken cancellationToken = default)
    {
        var config = await sender.Send(new Costing.Application.Pos.GetPosConfigQuery(), cancellationToken);
        var etag = $"\"{config.Version}\"";
        Response.Headers.ETag = etag;
        Response.Headers.CacheControl = "no-store, no-cache";
        if (!force && Request.Headers.IfNoneMatch.Any(v => v == etag || v == config.Version))
            return StatusCode(StatusCodes.Status304NotModified);
        await journal.WriteAsync(new PosSyncLog("config", PosSyncOutcome.Served,
            $"POS settings read by the POS: {config.Discounts.Count} discounts, {config.Users.Count(u => u.IsActive)} active staff ({config.Users.Count} total)."), cancellationToken);
        return Ok(config);
    }

    // Idempotent, non-destructive bootstrap import of existing local POS staff into Costing's
    // POS Users table (preserving exact hashes, email, HR link, role, and granular permissions).
    [HttpPost("users/import")]
    public async Task<ActionResult<Costing.Application.Pos.ImportPosUsersResultDto>> ImportUsers(
        ImportPosUsersRequest request, CancellationToken cancellationToken)
    {
        var result = await sender.Send(new Costing.Application.Pos.ImportPosUsersCommand(request.Users ?? []), cancellationToken);
        await journal.WriteAsync(new PosSyncLog("users-import", PosSyncOutcome.Served,
            $"POS staff imported: {result.Imported} added, {result.Backfilled} backfilled, {result.Skipped} unchanged ({result.Total} total)."),
            cancellationToken);
        return Ok(result);
    }

    // The suppliers, for an expense the POS pays out of its drawer to one.
    [HttpGet("suppliers")]
    public async Task<IReadOnlyList<PosSupplierDto>> Suppliers(CancellationToken cancellationToken)
    {
        var list = await sender.Send(new GetPosSuppliersQuery(), cancellationToken);
        await journal.WriteAsync(new PosSyncLog("suppliers", PosSyncOutcome.Served, $"Suppliers read by the POS ({list.Count})."), cancellationToken);
        return list;
    }

    [HttpPost("z-report")]
    public Task<IActionResult> ZReport(ZReportRequest request, CancellationToken cancellationToken) =>
        ReceiveAsync(request.ToInput(), "z-report", cancellationToken);

    [HttpPost("events")]
    public async Task<IActionResult> Event(JsonElement envelope, CancellationToken cancellationToken)
    {
        var kind = envelope.TryGetProperty("kind", out var k) && k.ValueKind == JsonValueKind.String ? k.GetString() : null;
        // A Visa / Card terminal settlement slip photo (or manager override audit) synced when a shift closes.
        if (kind == PosCardSlipEvent.Kind && envelope.TryGetProperty("data", out var slipData))
        {
            return await ReceiveCardSlipAsync(slipData, cancellationToken);
        }
        // A floor document (a paid-out from the drawer, a credit invoice): into the end of day of its business day.
        if (kind is PosPaidOutEvent.Kind or PosPaidOutEvent.CreditInvoiceEvent && envelope.TryGetProperty("data", out var paidOut))
        {
            PosPaidOutInput input;
            try
            {
                input = PosPaidOutEvent.Read(paidOut, kind);
            }
            catch (Exception ex) when (ex is DomainException or FormatException or InvalidOperationException)
            {
                await journal.WriteAsync(new PosSyncLog(kind, PosSyncOutcome.Refused, $"{kind} could not be read: " + ex.Message), cancellationToken);
                return UnprocessableEntity(new { errors = new[] { $"{kind} could not be read: " + ex.Message } });
            }
            try
            {
                return Ok(await sender.Send(new ReceivePosPaidOutCommand(input), cancellationToken));
            }
            catch (ConflictException)
            {
                return StatusCode(StatusCodes.Status503ServiceUnavailable, new { errors = new[] { "Busy: send it again in a moment." } });
            }
        }
        if (kind != PosEvents.DayClosed || !envelope.TryGetProperty("data", out var data))
        {
            await journal.WriteAsync(new PosSyncLog("events", PosSyncOutcome.Served, $"Event {kind ?? "(no kind)"} received: Costing does not use it."), cancellationToken);
            return Accepted();
        }

        ZReportInput report;
        try
        {
            report = PosEvents.DayClosedReport(data);
        }
        catch (Exception ex) when (ex is DomainException or FormatException or InvalidOperationException)
        {
            await journal.WriteAsync(new PosSyncLog("events", PosSyncOutcome.Refused, "day.closed could not be read: " + ex.Message), cancellationToken);
            return UnprocessableEntity(new { errors = new[] { "day.closed could not be read: " + ex.Message } });
        }
        return await ReceiveAsync(report, "events", cancellationToken);
    }

    [HttpPost("card-slips")]
    public Task<IActionResult> CardSlip(JsonElement data, CancellationToken cancellationToken) =>
        ReceiveCardSlipAsync(data, cancellationToken);

    private async Task<IActionResult> ReceiveCardSlipAsync(JsonElement data, CancellationToken cancellationToken)
    {
        PosCardSlipInput input;
        try
        {
            input = PosCardSlipEvent.Read(data);
        }
        catch (Exception ex) when (ex is DomainException or FormatException or InvalidOperationException)
        {
            await journal.WriteAsync(new PosSyncLog(PosCardSlipEvent.Kind, PosSyncOutcome.Refused, $"{PosCardSlipEvent.Kind} could not be read: " + ex.Message), cancellationToken);
            return UnprocessableEntity(new { errors = new[] { $"{PosCardSlipEvent.Kind} could not be read: " + ex.Message } });
        }
        try
        {
            return Ok(await sender.Send(new ReceivePosCardSlipCommand(input), cancellationToken));
        }
        catch (ConflictException)
        {
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { errors = new[] { "Busy: send it again in a moment." } });
        }
    }

    // Refused (a business rule): 422, and the POS keeps it as failed until it is sent again.
    // Collided with a change at the same time, for good: 503, so the POS tries again; a 409 would
    // tell it the report was had already.
    private async Task<IActionResult> ReceiveAsync(ZReportInput report, string source, CancellationToken cancellationToken)
    {
        try
        {
            return Ok(await sender.Send(new ReceiveZReportCommand(report, source), cancellationToken));
        }
        catch (ConflictException)
        {
            await journal.WriteAsync(new PosSyncLog(source, PosSyncOutcome.Failed, "Busy with another change: the POS will send it again.",
                report.ZReportId, report.Date), CancellationToken.None);
            return StatusCode(StatusCodes.Status503ServiceUnavailable, new { errors = new[] { "Busy: send it again in a moment." } });
        }
    }
}

// The key in X-API-Key, checked against the hashes kept; a wrong one, or none, answered 401 and
// logged. Never logs the key. The key says whose till it is: the call works in that branch.
public sealed class PosKeyFilter(ISender sender, IPosSyncJournal journal) : IAsyncActionFilter
{
    public static readonly string[] Headers = ["X-API-Key", "X-Pos-Node-Key"];

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        var request = context.HttpContext.Request;
        var key = Headers.Select(h => request.Headers[h].ToString()).FirstOrDefault(v => !string.IsNullOrWhiteSpace(v));
        var branch = await sender.Send(new VerifyPosKeyQuery(key), context.HttpContext.RequestAborted);
        if (branch is null)
        {
            var endpoint = request.Path.Value?.Split('/').LastOrDefault() ?? "pos";
            await journal.WriteAsync(new PosSyncLog(endpoint, PosSyncOutcome.Unauthorized,
                key is null ? "Refused: no X-API-Key." : "Refused: the X-API-Key is not this system's key (make one on Settings → POS Integration).",
                detail: $"From {context.HttpContext.Connection.RemoteIpAddress}"), context.HttpContext.RequestAborted);
            context.Result = new UnauthorizedObjectResult(new { errors = new[] { "Send this system's POS key in X-API-Key." } });
            return;
        }
        context.HttpContext.Items[HttpBranchRequest.PosBranchItem] = branch.Value;
        await next();
    }
}

// The Z report as the POS sends it here (POST z-report). The cash and card are before tax, the tax
// collected on them, as the safe keeps a day's takings. Codes: 6101, a size 6101-17 (or the item's
// code and its size by name).
public sealed record ZReportRequest(
    Guid ZReportId, DateOnly Date, int? ShiftNumber, ZReportTakingsRequest? Takings, IReadOnlyList<ZReportSoldItem>? SoldItems,
    IReadOnlyList<ZReportWastedItem>? WastedItems)
{
    public ZReportInput ToInput() => new(
        ZReportId, Date, ShiftNumber,
        Takings is { } t
            ? new ZReportTakings(t.TotalCash, t.TotalCard, t.TotalTax, t.VoidsAmount, t.VoidReasons, t.DiscountsAmount ?? 0, Reasons(t.DiscountReasons))
            : null!,
        (SoldItems ?? []).Select(i => new ZReportItem(Code(i.ItemCode), i.QuantitySold, i.Size, i.Name, AddOns: i.AddOns)).ToList(),
        (WastedItems ?? []).Select(i => new ZReportItem(Code(i.ItemCode), i.Quantity, i.Size, i.Name, i.Reason, i.AddOns)).ToList());

    // Each discount reason as a name ("Loyalty": once, its amount not said) or as { reason, amount, count }.
    private static IReadOnlyList<Costing.Domain.Sales.DiscountReason>? Reasons(IReadOnlyList<JsonElement>? reasons) =>
        reasons?.Select(r => r.ValueKind switch
        {
            JsonValueKind.String => new Costing.Domain.Sales.DiscountReason(r.GetString() ?? string.Empty, 0, 1),
            JsonValueKind.Object => new Costing.Domain.Sales.DiscountReason(
                r.TryGetProperty("reason", out var name) && name.ValueKind == JsonValueKind.String ? name.GetString() ?? string.Empty : string.Empty,
                r.TryGetProperty("amount", out var amount) && amount.ValueKind == JsonValueKind.Number ? amount.GetDecimal() : 0,
                r.TryGetProperty("count", out var count) && count.ValueKind == JsonValueKind.Number ? count.GetInt32() : 0),
            _ => new Costing.Domain.Sales.DiscountReason(string.Empty),
        }).ToList();

    // A code written as a number or as text.
    private static string Code(JsonElement? code) => code switch
    {
        { ValueKind: JsonValueKind.String } text => text.GetString() ?? string.Empty,
        { ValueKind: JsonValueKind.Number } number => number.GetRawText(),
        _ => string.Empty,
    };
}

// DiscountsAmount: taken off the menu prices before the money was collected; DiscountReasons, each a
// name ("Loyalty") or { reason, amount, count }.
public sealed record ZReportTakingsRequest(
    decimal TotalCash, decimal TotalCard, decimal TotalTax, decimal VoidsAmount, IReadOnlyList<ZReportVoidReason>? VoidReasons,
    decimal? DiscountsAmount = null, IReadOnlyList<JsonElement>? DiscountReasons = null);

// AddOns: the add-ons on each of them by code (A3), costed by their recipes with the item.
public sealed record ZReportSoldItem(JsonElement? ItemCode, int QuantitySold, string? Size = null, string? Name = null, IReadOnlyList<string>? AddOns = null);

public sealed record ZReportWastedItem(JsonElement? ItemCode, int Quantity, string? Size = null, string? Name = null, string? Reason = null,
    IReadOnlyList<string>? AddOns = null);

// Settings → POS Integration, a manager's: the key (made, or made again) and the sync log.
[ApiController]
[Route("api/settings/pos-integration")]
[Authorize(Policy = Permissions.SettingsManage)]
public sealed class PosIntegrationSettingsController(ISender sender) : ControllerBase
{
    [HttpGet]
    public Task<PosIntegrationDto> Get([FromQuery] int logs = 200, CancellationToken cancellationToken = default) =>
        sender.Send(new GetPosIntegrationQuery(logs), cancellationToken);

    // Where the branch's day is read live from (Reports → Live daily sales): the POS's address and the
    // key it gave (POS_LIVE_SUMMARY_API_KEY), kept encrypted; an empty key keeps the one there is.
    [HttpPut("live")]
    public Task<PosIntegrationDto> SetLive(PosLiveRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SetPosLiveCommand(request.Url, request.Key, User.FindFirst(UserClaims.Name)?.Value ?? string.Empty), cancellationToken);

    // A new key, shown this once: the one before stops working.
    [HttpPost("key")]
    public Task<PosKeyDto> NewKey(CancellationToken cancellationToken) =>
        sender.Send(new GeneratePosKeyCommand(User.FindFirst(UserClaims.Name)?.Value ?? string.Empty), cancellationToken);
}

public sealed record PosLiveRequest(string? Url, string? Key);

public sealed record ImportPosUsersRequest(IReadOnlyList<Costing.Application.Pos.ImportPosUserItem>? Users);
