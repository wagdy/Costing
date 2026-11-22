using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Costing.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class MenuChannelsAndAddOnRules : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "AddOnsRequired",
                schema: "costing",
                table: "MenuItems",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "AddOnsSingleChoice",
                schema: "costing",
                table: "MenuItems",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "AvailableInDelivery",
                schema: "costing",
                table: "MenuItems",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "AvailableInPos",
                schema: "costing",
                table: "MenuItems",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "AvailableInDelivery",
                schema: "costing",
                table: "AddOns",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "AvailableInPos",
                schema: "costing",
                table: "AddOns",
                type: "boolean",
                nullable: false,
                defaultValue: true);

            migrationBuilder.AddColumn<bool>(
                name: "IsAvailable",
                schema: "costing",
                table: "AddOns",
                type: "boolean",
                nullable: false,
                defaultValue: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "AddOnsRequired",
                schema: "costing",
                table: "MenuItems");

            migrationBuilder.DropColumn(
                name: "AddOnsSingleChoice",
                schema: "costing",
                table: "MenuItems");

            migrationBuilder.DropColumn(
                name: "AvailableInDelivery",
                schema: "costing",
                table: "MenuItems");

            migrationBuilder.DropColumn(
                name: "AvailableInPos",
                schema: "costing",
                table: "MenuItems");

            migrationBuilder.DropColumn(
                name: "AvailableInDelivery",
                schema: "costing",
                table: "AddOns");

            migrationBuilder.DropColumn(
                name: "AvailableInPos",
                schema: "costing",
                table: "AddOns");

            migrationBuilder.DropColumn(
                name: "IsAvailable",
                schema: "costing",
                table: "AddOns");
        }
    }
}
