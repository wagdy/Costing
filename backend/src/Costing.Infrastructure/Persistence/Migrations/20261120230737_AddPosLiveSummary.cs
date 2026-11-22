using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Costing.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddPosLiveSummary : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "LiveKeyHint",
                schema: "costing",
                table: "PosLinks",
                type: "character varying(16)",
                maxLength: 16,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LiveKeyProtected",
                schema: "costing",
                table: "PosLinks",
                type: "character varying(1000)",
                maxLength: 1000,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "LiveSetAtUtc",
                schema: "costing",
                table: "PosLinks",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LiveSetBy",
                schema: "costing",
                table: "PosLinks",
                type: "character varying(200)",
                maxLength: 200,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LiveUrl",
                schema: "costing",
                table: "PosLinks",
                type: "character varying(300)",
                maxLength: 300,
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "LiveKeyHint",
                schema: "costing",
                table: "PosLinks");

            migrationBuilder.DropColumn(
                name: "LiveKeyProtected",
                schema: "costing",
                table: "PosLinks");

            migrationBuilder.DropColumn(
                name: "LiveSetAtUtc",
                schema: "costing",
                table: "PosLinks");

            migrationBuilder.DropColumn(
                name: "LiveSetBy",
                schema: "costing",
                table: "PosLinks");

            migrationBuilder.DropColumn(
                name: "LiveUrl",
                schema: "costing",
                table: "PosLinks");
        }
    }
}
