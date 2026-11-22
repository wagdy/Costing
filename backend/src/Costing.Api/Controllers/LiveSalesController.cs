using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Costing.Api.Auth;
using Costing.Domain.Access;
using Costing.Infrastructure.Reports;

namespace Costing.Api.Controllers;

// Reports → Live daily sales & cash flow (المبيعات اليومية اللحظية): the chosen branch's day read live
// from its POS, with Costing's own expenses (each once) and its recipes' cost. from/to: one day
// (today when left out) or up to 31 days; compare: yesterday and the same day last week (one day).
[ApiController]
[Route("api/reports/live-daily")]
[Authorize(Policy = Permissions.InventoryView)]
[CostingTab(CostingTabs.Reports)]
public sealed class LiveSalesController(LiveSalesService live) : ControllerBase
{
    [HttpGet]
    public Task<LiveSalesDashboard> Get([FromQuery] DateOnly? from, [FromQuery] DateOnly? to, [FromQuery] bool compare, CancellationToken cancellationToken) =>
        live.GetAsync(from, to, compare, cancellationToken);
}
