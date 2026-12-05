using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Costing.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddPosUserCredentialsAndSync : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "Email",
                schema: "costing",
                table: "PosUsers",
                type: "character varying(256)",
                maxLength: 256,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "ExternalPosUserId",
                schema: "costing",
                table: "PosUsers",
                type: "character varying(64)",
                maxLength: 64,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "PasswordHash",
                schema: "costing",
                table: "PosUsers",
                type: "character varying(256)",
                maxLength: 256,
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "PasswordSetAtUtc",
                schema: "costing",
                table: "PosUsers",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_PosUsers_ExternalPosUserId",
                schema: "costing",
                table: "PosUsers",
                column: "ExternalPosUserId",
                unique: true,
                filter: "\"ExternalPosUserId\" IS NOT NULL");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "IX_PosUsers_ExternalPosUserId",
                schema: "costing",
                table: "PosUsers");

            migrationBuilder.DropColumn(
                name: "Email",
                schema: "costing",
                table: "PosUsers");

            migrationBuilder.DropColumn(
                name: "ExternalPosUserId",
                schema: "costing",
                table: "PosUsers");

            migrationBuilder.DropColumn(
                name: "PasswordHash",
                schema: "costing",
                table: "PosUsers");

            migrationBuilder.DropColumn(
                name: "PasswordSetAtUtc",
                schema: "costing",
                table: "PosUsers");
        }
    }
}
