using System.Security.Cryptography;
using System.Text;
using MediatR;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Costing.Application.Integrations;

namespace Costing.Api.Controllers;

// The master menu for the ordering & loyalty app (otantik-delivery), read by its server with
// X-Api-Key: COSTING_MENU_API_KEY (this server's own variable; without it, the door is shut). The
// same menu the POS reads (PosMenuDto): categories, items with their sizes and add-ons, the add-ons,
// each by the code it has everywhere, and what is no longer sold.
//   GET /api/integrations/menu/ping   200: the key is good
//   GET /api/integrations/menu        the menu
[ApiController]
[Route("api/integrations/menu")]
[AllowAnonymous]
public sealed class MenuCatalogController(ISender sender, IConfiguration configuration) : ControllerBase
{
    public const string KeyVariable = "COSTING_MENU_API_KEY";

    [HttpGet("ping")]
    public IActionResult Ping() => Refusal() ?? Ok(new { ok = true, system = "Costing", atUtc = DateTime.UtcNow });

    [HttpGet]
    public async Task<IActionResult> Menu(CancellationToken cancellationToken) =>
        Refusal() ?? Ok(await sender.Send(new GetPosMenuQuery(), cancellationToken));

    private IActionResult? Refusal()
    {
        var expected = configuration[KeyVariable];
        var given = Request.Headers["X-Api-Key"].ToString();
        if (string.IsNullOrEmpty(expected) || string.IsNullOrEmpty(given)
            || !CryptographicOperations.FixedTimeEquals(SHA256.HashData(Encoding.UTF8.GetBytes(given)), SHA256.HashData(Encoding.UTF8.GetBytes(expected))))
            return Unauthorized(new { errors = new[] { $"The menu's key ({KeyVariable}) does not match." } });
        return null;
    }
}
