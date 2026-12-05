using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Costing.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddPosUserHrLink : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "Department",
                schema: "costing",
                table: "PosUsers",
                type: "character varying(100)",
                maxLength: 100,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "EmployeeCode",
                schema: "costing",
                table: "PosUsers",
                type: "character varying(50)",
                maxLength: 50,
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "HrEmployeeId",
                schema: "costing",
                table: "PosUsers",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_PosUsers_HrEmployeeId",
                schema: "costing",
                table: "PosUsers",
                column: "HrEmployeeId",
                unique: true,
                filter: "\"HrEmployeeId\" IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_PosUsers_HrEmployeeId",
                schema: "costing",
                table: "PosUsers");

            migrationBuilder.DropColumn(
                name: "Department",
                schema: "costing",
                table: "PosUsers");

            migrationBuilder.DropColumn(
                name: "EmployeeCode",
                schema: "costing",
                table: "PosUsers");

            migrationBuilder.DropColumn(
                name: "HrEmployeeId",
                schema: "costing",
                table: "PosUsers");
        }
    }
}
