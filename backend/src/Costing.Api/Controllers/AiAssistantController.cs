using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Costing.Api.Auth;
using Costing.Infrastructure.Ai;

namespace Costing.Api.Controllers;

// Bilingual Gemini AI Assistant endpoints (المساعد الذكي): strictly read-only, permission-scoped
// per CostingTabs, branch-enforced via IBranchRequest, and per-user rate limited.
[ApiController]
[Route("api/ai")]
[Authorize]
public sealed class AiAssistantController(GeminiAssistantService assistant, TabCaller tabs) : ControllerBase
{
    public const string ChatRateLimit = "ai-chat";

    [HttpGet("status")]
    public async Task<AiStatusResponse> GetStatus(CancellationToken cancellationToken) =>
        await assistant.GetStatusAsync(await tabs.TabsAsync(cancellationToken), cancellationToken);

    [HttpPost("chat")]
    [EnableRateLimiting(ChatRateLimit)]
    public async Task<AiChatResponse> Chat([FromBody] AiChatRequest request, CancellationToken cancellationToken) =>
        await assistant.ChatAsync(request, await tabs.TabsAsync(cancellationToken), cancellationToken);
}
