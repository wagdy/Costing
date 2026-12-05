using Microsoft.AspNetCore.Identity;
using Costing.Domain.Pos;

namespace Costing.Infrastructure.Tests;

// Verifies bidirectional password-hash compatibility between Costing's PosPasswordHash
// and ASP.NET Core Identity's PasswordHasher<T> used by OtantikPOS (pos-stanalone).
public class PosPasswordHashCompatTests
{
    [Fact]
    public void PosPasswordHash_and_AspNet_Identity_PasswordHasher_verify_each_others_hashes()
    {
        var identityHasher = new PasswordHasher<object>();
        const string password = "Manager#Password2026";

        // 1. Hash generated in Costing verifies in OtantikPOS (Microsoft.AspNetCore.Identity.PasswordHasher).
        var costingHash = PosPasswordHash.Hash(password);
        Assert.Equal(PasswordVerificationResult.Success, identityHasher.VerifyHashedPassword(new object(), costingHash, password));
        Assert.Equal(PasswordVerificationResult.Failed, identityHasher.VerifyHashedPassword(new object(), costingHash, "WrongPassword123"));

        // 2. Hash generated in OtantikPOS verifies in Costing's PosPasswordHash.
        var posHash = identityHasher.HashPassword(new object(), password);
        Assert.True(PosPasswordHash.Verify(password, posHash));
        Assert.False(PosPasswordHash.Verify("WrongPassword123", posHash));
    }
}
