using System.Text.Json;
using Costing.Application.EndOfDay;
using Costing.Application.Integrations;
using Costing.Domain.Integrations;

namespace Costing.Application.Tests;

public class PosCardSettlementSlipTests
{
    private static readonly byte[] Jpeg = [0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 0x4A, 0x46, 0x49, 0x46];

    private readonly TestCosting _costing = new();
    private readonly DateOnly _today = DateOnly.FromDateTime(DateTime.UtcNow);

    [Fact]
    public async Task ReceivePosCardSlip_IsIdempotent_AndAppearsOnEndOfDayDto()
    {
        var slipId = Guid.NewGuid();
        var shiftId = Guid.NewGuid();
        await _costing.Send(new SaveEndOfDaySalesCommand(_today, CashAmount: 1000m, CardAmount: 450m, TaxAmount: 100m, VoidsAmount: 0m, Notes: null, StaffName: "Ali"));

        var json = JsonDocument.Parse($$"""
        {
          "slipId": "{{slipId}}",
          "shiftId": "{{shiftId}}",
          "shiftNumber": 2,
          "businessDate": "{{_today:yyyy-MM-dd}}",
          "expectedCardAmount": 450.00,
          "terminalTotal": 445.00,
          "cashierName": "Mona",
          "capturedAtUtc": "2026-12-06T00:10:00Z",
          "closedAtUtc": "2026-12-06T00:15:00Z",
          "fileName": "visa-batch.jpg",
          "contentType": "image/jpeg",
          "base64": "{{Convert.ToBase64String(Jpeg)}}",
          "isOverride": false
        }
        """).RootElement;

        var input = PosCardSlipEvent.Read(json);
        var first = await _costing.Send(new ReceivePosCardSlipCommand(input));
        Assert.Equal(PosSyncOutcome.Recorded, first.Outcome);

        // Sending the same slipId again is idempotent.
        var second = await _costing.Send(new ReceivePosCardSlipCommand(input));
        Assert.Equal(PosSyncOutcome.Unchanged, second.Outcome);
        Assert.Equal(first.SlipId, second.SlipId);
        Assert.Single(_costing.CardSlips.All);

        // Appears on GetEndOfDayQuery with computed variance (-5.00).
        var eod = await _costing.Send(new GetEndOfDayQuery(_today));
        Assert.NotNull(eod);
        Assert.NotNull(eod.CardSlips);
        var dto = Assert.Single(eod.CardSlips);
        Assert.Equal(slipId, dto.ExternalSlipId);
        Assert.Equal(2, dto.ShiftNumber);
        Assert.Equal("Mona", dto.CashierName);
        Assert.Equal(450m, dto.ExpectedCardAmount);
        Assert.Equal(445m, dto.TerminalTotal);
        Assert.Equal(-5m, dto.Variance);
        Assert.True(dto.HasImage);
        Assert.False(dto.IsOverride);

        // Image endpoint query serves exact stored bytes.
        var img = await _costing.Send(new GetEndOfDayCardSlipImageQuery(dto.Id));
        Assert.NotNull(img);
        Assert.Equal("image/jpeg", img.ContentType);
        Assert.Equal(Jpeg, img.Content);
    }

    [Fact]
    public async Task ReceivePosCardSlip_OverrideRecord_AppearsOnEndOfDayDto_WithoutImage()
    {
        var slipId = Guid.NewGuid();
        var shiftId = Guid.NewGuid();
        await _costing.Send(new SaveEndOfDaySalesCommand(_today, CashAmount: 500m, CardAmount: 300m, TaxAmount: 50m, VoidsAmount: 0m, Notes: null, StaffName: "Ali"));

        var input = new PosCardSlipInput(
            slipId, shiftId, ShiftNumber: 1, _today, ExpectedCardAmount: 300m, TerminalTotal: null,
            CashierName: "Mona", ClosedAtUtc: DateTime.UtcNow, CapturedAtUtc: DateTime.UtcNow,
            FileName: null, ContentType: null, ImageBytes: null,
            IsOverride: true, OverrideReason: "Terminal paper out", OverrideByUserName: "Boss");

        var result = await _costing.Send(new ReceivePosCardSlipCommand(input));
        Assert.Equal(PosSyncOutcome.Recorded, result.Outcome);

        var eod = await _costing.Send(new GetEndOfDayQuery(_today));
        Assert.NotNull(eod?.CardSlips);
        var dto = Assert.Single(eod.CardSlips);
        Assert.True(dto.IsOverride);
        Assert.False(dto.HasImage);
        Assert.Null(dto.ImageUrl);
        Assert.Equal("Terminal paper out", dto.OverrideReason);
        Assert.Equal("Boss", dto.OverrideByUserName);

        // No image bytes for override record.
        Assert.Null(await _costing.Send(new GetEndOfDayCardSlipImageQuery(dto.Id)));
    }
}
