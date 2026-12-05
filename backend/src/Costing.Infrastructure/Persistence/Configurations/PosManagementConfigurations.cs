using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Costing.Domain.Pos;

namespace Costing.Infrastructure.Persistence.Configurations;

// POS → Discounts: one row a named discount, its code unique however it is typed.
internal sealed class PosDiscountRuleConfiguration : IEntityTypeConfiguration<PosDiscountRule>
{
    public void Configure(EntityTypeBuilder<PosDiscountRule> builder)
    {
        builder.ToTable("PosDiscountRules", CostingDbContext.CostingSchema);
        builder.Property(r => r.Code).HasMaxLength(PosDiscountRule.MaxCodeLength);
        builder.HasIndex(r => r.Code).IsUnique();
        builder.Property(r => r.NameEn).HasMaxLength(PosDiscountRule.MaxNameLength);
        builder.Property(r => r.NameAr).HasMaxLength(PosDiscountRule.MaxNameLength);
        builder.Property(r => r.Type).IsEnumName();
        builder.Property(r => r.Scope).IsEnumName();
        builder.Property(r => r.Value).HasPrecision(18, 2);
        builder.Property(r => r.CategoryIds).HasDefaultValueSql("'{}'::integer[]");
        builder.Property(r => r.ItemIds).HasDefaultValueSql("'{}'::integer[]");
        builder.Property(r => r.UpdatedBy).HasMaxLength(200);
    }
}

// POS → Users: the POS's staff, their PIN only as a salted hash.
internal sealed class PosUserConfiguration : IEntityTypeConfiguration<PosUser>
{
    public void Configure(EntityTypeBuilder<PosUser> builder)
    {
        builder.ToTable("PosUsers", CostingDbContext.CostingSchema);
        builder.Property(u => u.Name).HasMaxLength(PosUser.MaxNameLength);
        builder.Property(u => u.Role).IsEnumName();
        builder.Property(u => u.MaxDiscountPercent).HasPrecision(5, 2);
        builder.Property(u => u.PinHash).HasMaxLength(200);
        builder.Property(u => u.Email).HasMaxLength(PosUser.MaxEmailLength);
        builder.Property(u => u.PasswordHash).HasMaxLength(PosUser.MaxPasswordHashLength);
        builder.Property(u => u.ExternalPosUserId).HasMaxLength(PosUser.MaxExternalIdLength);
        builder.HasIndex(u => u.ExternalPosUserId).IsUnique().HasFilter("\"ExternalPosUserId\" IS NOT NULL");
        builder.Property(u => u.EmployeeCode).HasMaxLength(PosUser.MaxCodeLength);
        builder.Property(u => u.Department).HasMaxLength(PosUser.MaxDepartmentLength);
        builder.HasIndex(u => u.HrEmployeeId).IsUnique().HasFilter("\"HrEmployeeId\" IS NOT NULL");
        builder.Property(u => u.UpdatedBy).HasMaxLength(200);
        builder.Ignore(u => u.IsActiveManager);
        builder.Ignore(u => u.HasPin);
        builder.Ignore(u => u.HasPassword);
    }
}
