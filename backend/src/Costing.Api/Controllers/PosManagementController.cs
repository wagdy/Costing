using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Costing.Api.Auth;
using Costing.Application.Pos;
using Costing.Domain.Access;

namespace Costing.Api.Controllers;

// POS (نقطة البيع), in the sidebar under Financials & admin: what the restaurant's POS pulls to work
// by (GET api/integrations/pos/config and its menu). For whoever has the POS tab:
//   GET    discounts                    its named discounts (خصومات نقطة البيع)
//   PUT    discounts/{id}               one added or changed (inventory.manage)
//   DELETE discounts/{id}               one taken off (inventory.manage)
//   GET    users                        its staff (مستخدمو الكاشير), never their PINs
//   PUT    users/{id}                   one added or changed, a PIN set or reset (users.manage)
//   GET    menu-visibility              the menu as the POS shows it (ظهور أصناف الكاشير)
//   PUT    menu-visibility/categories/{id}, menu-visibility/items/{code}
//                                       shown on the POS or not (inventory.manage); nothing else changed
[ApiController]
[Route("api/pos")]
[Authorize(Policy = Permissions.InventoryView)]
[CostingTab(CostingTabs.Pos)]
public sealed class PosManagementController(ISender sender) : ControllerBase
{
    public sealed record VisibilityRequest(bool Show);
    public sealed record SetPinRequest(string Pin);
    public sealed record SetPasswordRequest(string? Email, string? Password);

    private string By => User.FindFirst(UserClaims.Name)?.Value ?? "a manager";

    [HttpGet("discounts")]
    public Task<IReadOnlyList<PosDiscountRuleDto>> Discounts(CancellationToken cancellationToken) =>
        sender.Send(new GetPosDiscountRulesQuery(), cancellationToken);

    [Authorize(Policy = Permissions.InventoryManage)]
    [HttpPut("discounts/{id:guid}")]
    public Task<PosDiscountRuleDto> SaveDiscount(Guid id, SavePosDiscountRuleCommand request, CancellationToken cancellationToken) =>
        sender.Send(request with { Id = id, By = By }, cancellationToken);

    [Authorize(Policy = Permissions.InventoryManage)]
    [HttpDelete("discounts/{id:guid}")]
    public async Task<IActionResult> DeleteDiscount(Guid id, CancellationToken cancellationToken)
    {
        await sender.Send(new DeletePosDiscountRuleCommand(id), cancellationToken);
        return NoContent();
    }

    [HttpGet("users")]
    public Task<IReadOnlyList<PosUserDto>> Users(CancellationToken cancellationToken) => sender.Send(new GetPosUsersQuery(), cancellationToken);

    [Authorize(Policy = Permissions.UsersManage)]
    [HttpGet("users/hr-employees")]
    public Task<PosHrEmployeesDto> HrEmployees([FromQuery] bool refresh = false, CancellationToken cancellationToken = default) =>
        sender.Send(new GetPosHrEmployeesQuery(refresh), cancellationToken);

    [HttpGet("users/permission-schema")]
    public Task<PosPermissionSchemaDto> PermissionSchema(CancellationToken cancellationToken) =>
        sender.Send(new GetPosPermissionSchemaQuery(), cancellationToken);

    [Authorize(Policy = Permissions.UsersManage)]
    [HttpPost("users")]
    public async Task<ActionResult<PosUserDto>> CreateUserFromHr(CreatePosUserFromHrCommand request, CancellationToken cancellationToken)
    {
        if (request.HrEmployeeId == Guid.Empty)
            return Problem(title: "Invalid request.", detail: PosUserRules.HrEmployeeRequired, statusCode: StatusCodes.Status400BadRequest);
        var created = await sender.Send(request with { By = By }, cancellationToken);
        return Created($"/api/pos/users/{created.Id}", created);
    }

    [Authorize(Policy = Permissions.UsersManage)]
    [HttpPut("users/{id:guid}")]
    public Task<PosUserDto> SaveUser(Guid id, SavePosUserCommand request, CancellationToken cancellationToken) =>
        sender.Send(request with { Id = id, By = By }, cancellationToken);

    [Authorize(Policy = Permissions.UsersManage)]
    [HttpPut("users/{id:guid}/pin")]
    public Task<PosUserDto> SetUserPin(Guid id, SetPinRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SetPosUserPinCommand(id, request.Pin, By), cancellationToken);

    [Authorize(Policy = Permissions.UsersManage)]
    [HttpPut("users/{id:guid}/password")]
    public Task<PosUserDto> SetUserPassword(Guid id, SetPasswordRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SetPosUserPasswordCommand(id, request.Email, request.Password, By), cancellationToken);

    [HttpGet("menu-visibility")]
    public Task<IReadOnlyList<PosVisibilityCategoryDto>> MenuVisibility(CancellationToken cancellationToken) =>
        sender.Send(new GetPosMenuVisibilityQuery(), cancellationToken);

    [Authorize(Policy = Permissions.InventoryManage)]
    [HttpPut("menu-visibility/categories/{id:int}")]
    public Task<PosVisibilityCategoryDto> ShowCategory(int id, VisibilityRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SetPosCategoryVisibilityCommand(id, request.Show), cancellationToken);

    [Authorize(Policy = Permissions.InventoryManage)]
    [HttpPut("menu-visibility/items/{code:int}")]
    public Task<PosVisibilityItemDto> ShowItem(int code, VisibilityRequest request, CancellationToken cancellationToken) =>
        sender.Send(new SetPosItemVisibilityCommand(code, request.Show), cancellationToken);
}
