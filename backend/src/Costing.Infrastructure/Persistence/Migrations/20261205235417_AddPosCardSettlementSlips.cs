using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Costing.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddPosCardSettlementSlips : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "PosCardSettlementSlips",
                schema: "costing",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    BranchId = table.Column<Guid>(type: "uuid", nullable: false, defaultValue: new Guid("b2a40000-0000-4000-8000-000000000001")),
                    BusinessDate = table.Column<DateOnly>(type: "date", nullable: false),
                    ExternalSlipId = table.Column<Guid>(type: "uuid", nullable: false),
                    ExternalShiftId = table.Column<Guid>(type: "uuid", nullable: false),
                    ShiftNumber = table.Column<int>(type: "integer", nullable: true),
                    CashierName = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    ExpectedCardAmount = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: false),
                    TerminalTotal = table.Column<decimal>(type: "numeric(18,2)", precision: 18, scale: 2, nullable: true),
                    FileName = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    ContentType = table.Column<string>(type: "character varying(80)", maxLength: 80, nullable: true),
                    SizeBytes = table.Column<int>(type: "integer", nullable: false),
                    ImageData = table.Column<byte[]>(type: "bytea", nullable: true),
                    CapturedAtUtc = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    ClosedAtUtc = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    IsOverride = table.Column<bool>(type: "boolean", nullable: false),
                    OverrideReason = table.Column<string>(type: "character varying(400)", maxLength: 400, nullable: true),
                    OverrideByUserName = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: true),
                    ReceivedAtUtc = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    xmin = table.Column<uint>(type: "xid", rowVersion: true, nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_PosCardSettlementSlips", x => x.Id);
                    table.ForeignKey(
                        name: "FK_PosCardSettlementSlips_Branches_BranchId",
                        column: x => x.BranchId,
                        principalSchema: "costing",
                        principalTable: "Branches",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_PosCardSettlementSlips_BranchId_BusinessDate",
                schema: "costing",
                table: "PosCardSettlementSlips",
                columns: new[] { "BranchId", "BusinessDate" });

            migrationBuilder.CreateIndex(
                name: "IX_PosCardSettlementSlips_ExternalSlipId",
                schema: "costing",
                table: "PosCardSettlementSlips",
                column: "ExternalSlipId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "PosCardSettlementSlips",
                schema: "costing");
        }
    }
}
