using MediatR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Costing.Application.Common;
using Costing.Domain.Access;
using Costing.Domain.Approvals;
using Costing.Domain.Categories;
using Costing.Domain.Common;
using Costing.Domain.Company;
using Costing.Domain.Expenses;
using Costing.Domain.Menu;
using Costing.Domain.Production;
using Costing.Domain.Purchases;
using Costing.Domain.RawMaterials;
using Costing.Domain.Recipes;
using Costing.Domain.Sales;
using Costing.Domain.Staff;
using Costing.Domain.StockCounts;
using Costing.Domain.StockMovements;
using Costing.Domain.Suppliers;
using Costing.Domain.Treasury;
using Costing.Domain.Waste;
using Costing.Infrastructure.Ai;
using Costing.Infrastructure.Common;
using Costing.Infrastructure.Reports;
using Costing.Infrastructure.Identity;
using Costing.Infrastructure.Persistence;

namespace Costing.Infrastructure;

public static class DependencyInjection
{
    public const string ConnectionStringName = "Costing";

    // Every port of the application, except the live notifications, which come from the API's hub.
    public static IServiceCollection AddCostingInfrastructure(this IServiceCollection services, IConfiguration configuration)
    {
        // DATABASE_URL first (a hosting platform's), else ConnectionStrings:Costing.
        var connectionString = DatabaseConnection.Resolve(configuration);

        services.Configure<CompanyOptions>(configuration.GetSection(CompanyOptions.Section));
        services.AddSingleton<ICompanyProfile, CompanyProfileStore>();
        services.AddSingleton<BusinessCalendar>();
        services.AddSingleton<IBusinessCalendar>(sp => sp.GetRequiredService<BusinessCalendar>());
        services.TryAddSingleton(TimeProvider.System);

        // Each new record given its branch as it is saved (BranchStampInterceptor).
        // Each new record given its branch, then each stock entry its location and each branch its
        // cost, as it is saved (BranchStampInterceptor, then StockLedgerInterceptor).
        services.AddDbContext<CostingDbContext>((sp, o) =>
            o.UseNpgsql(connectionString, CostingDbContext.ConfigureNpgsql).AddInterceptors(new BranchStampInterceptor(sp), new StockLedgerInterceptor(sp)));
        services.AddScoped<IUnitOfWork>(sp => sp.GetRequiredService<CostingDbContext>());
        services.AddTransient(typeof(IPipelineBehavior<,>), typeof(RetryOnConflictBehavior<,>));

        // Company Settings.
        services.AddScoped<ICompanySettingsStore, Company.CompanySettingsStore>();

        // Approvals.
        services.AddScoped<IApprovalRequestRepository, ApprovalRequestRepository>();

        // The menu, its sales, and the staff the safe pays.
        services.AddScoped<IMenuRepository, MenuRepository>();
        services.AddScoped<IComboOfferRepository, ComboOfferRepository>();
        services.AddScoped<Domain.Pos.IPosDiscountRuleRepository, PosDiscountRuleRepository>();
        services.AddScoped<Domain.Pos.IPosUserRepository, PosUserRepository>();
        services.AddScoped<Domain.FixedAssets.IFixedAssetRepository, FixedAssetRepository>();
        services.AddScoped<Domain.Purchases.IPurchaseOrderRepository, PurchaseOrderRepository>();
        services.AddScoped<Domain.Integrations.IPosLinkStore, PosLinkStore>();
        services.AddScoped<Domain.Integrations.IPosZReportRepository, PosZReportRepository>();
        services.AddScoped<Domain.Integrations.IPosDayRepository, PosDayRepository>();
        services.AddScoped<Domain.Integrations.IPosSyncJournal, PosSyncJournal>();
        // The HR link: its stores, HR's key kept encrypted, the calls to HR, and its clock.
        services.AddScoped<Domain.Integrations.IHrLinkStore, HrLinkStore>();
        services.AddScoped<Domain.Integrations.ISyncedEmployeeRepository, SyncedEmployeeRepository>();
        services.AddScoped<Domain.Integrations.IHrOutboxRepository, HrOutboxRepository>();
        services.AddScoped<Domain.Integrations.IHrSyncJournal, HrSyncJournal>();
        services.AddScoped<Domain.Staff.IPayrollRunRepository, PayrollRunRepository>();
        services.AddScoped<Domain.Staff.IStaffDeductionRepository, StaffDeductionRepository>();
        services.AddSingleton<Application.Integrations.IHrKeyProtector, Integrations.HrKeyProtector>();
        services.AddHttpClient(Integrations.HrGateway.ClientName, client => client.Timeout = TimeSpan.FromSeconds(20));
        services.AddScoped<Application.Integrations.IHrGateway, Integrations.HrGateway>();
        services.AddScoped<Integrations.IHrOutboxSender, Integrations.HrOutboxSender>();
        services.AddHostedService<Integrations.HrSyncWorker>();
        services.AddScoped<ISalesReceiptRepository, SalesReceiptRepository>();
        services.AddScoped<IStaffMemberRepository, StaffMemberRepository>();
        services.AddScoped<IUserTabAccessRepository, UserTabAccessRepository>();

        // Stock, recipes, purchases and the safe.
        services.AddScoped<IRawMaterialRepository, RawMaterialRepository>();
        services.AddScoped<Costing.Application.RawMaterials.IMaterialUnits, MaterialUnits>();
        services.AddScoped<Costing.Application.Categories.IItemConversions, ItemConversions>();
        services.AddScoped<IRecipeRepository, RecipeRepository>();
        services.AddScoped<IRecipeCategoryRepository, RecipeCategoryRepository>();
        services.AddScoped<IStockMovementRepository, StockMovementRepository>();
        services.AddScoped<IStockCountRepository, StockCountRepository>();
        services.AddScoped<IPurchaseInvoiceRepository, PurchaseInvoiceRepository>();
        services.AddScoped<IPurchaseAttachmentStore, PurchaseAttachmentStore>();
        services.AddScoped<Costing.Domain.EndOfDay.IEndOfDayRepository, EndOfDayRepository>();
        services.AddScoped<Costing.Domain.EndOfDay.IEndOfDayPhotoStore, EndOfDayPhotoStore>();
        services.AddScoped<Costing.Domain.EndOfDay.IPosCardSettlementSlipRepository, PosCardSettlementSlipRepository>();
        services.AddScoped<ISupplierRepository, SupplierRepository>();
        services.AddScoped<IPurchaseCategoryRepository, PurchaseCategoryRepository>();
        services.AddScoped<Domain.Stations.IKitchenStationRepository, KitchenStationRepository>();
        services.AddScoped<ISafeTransactionRepository, SafeTransactionRepository>();
        services.AddScoped<ISupplierLedgerRepository, SupplierLedgerRepository>();
        services.AddScoped<Costing.Application.Approvals.IRecordDescriptions, RecordDescriptions>();
        services.AddScoped<Costing.Application.Treasury.ITaxRate, FinancialTaxRate>();
        services.AddScoped<Domain.Security.ISecurityAuditLogRepository, SecurityAuditLogRepository>();
        // The company's structure: its branches and locations, and the branch of each request
        // (the API says who is asking; anything else is the app itself).
        services.AddScoped<Domain.Company.IBranchRepository, BranchRepository>();
        services.AddScoped<Domain.Company.IInventoryLocationRepository, InventoryLocationRepository>();
        services.AddScoped<Costing.Application.Company.ICurrentBranch, CurrentBranch>();
        services.TryAddScoped<Costing.Application.Company.IBranchRequest, NoBranchRequest>();
        // Stock by location, cost by branch, and the transfers between a branch's locations.
        services.AddScoped<Costing.Application.Stock.IStockBalances, StockBalances>();
        services.AddScoped<Domain.Stock.IMaterialBranchStockRepository, MaterialBranchStockRepository>();
        services.AddScoped<Domain.Stock.IInternalTransferRepository, InternalTransferRepository>();
        services.AddScoped<Domain.InterBranch.IInterBranchRequisitionRepository, InterBranchRequisitionRepository>();
        services.AddScoped<Domain.InterBranch.IInternalSalesInvoiceRepository, InternalSalesInvoiceRepository>();
        services.AddScoped<Domain.InterBranch.IInternalPurchaseInvoiceRepository, InternalPurchaseInvoiceRepository>();
        services.AddScoped<IExpenseItemRepository, ExpenseItemRepository>();
        services.AddScoped<IPrepRecipeRepository, PrepRecipeRepository>();
        services.AddScoped<IProductionOrderRepository, ProductionOrderRepository>();
        services.AddScoped<IBreakageEntryRepository, BreakageEntryRepository>();

        // The cost reports and the treasury.
        services.AddScoped<SalesLedger>();
        services.AddScoped<SalesAnalyticsService>();
        services.AddScoped<CostingService>();
        services.AddScoped<Costing.Application.Menu.IComboPrices>(sp => sp.GetRequiredService<CostingService>());
        services.AddScoped<MenuExportService>();
        services.AddScoped<VarianceService>();
        services.AddScoped<FixedAssetService>();
        services.AddScoped<KpiService>();
        services.AddScoped<BreakEvenService>();
        services.AddScoped<PurchaseSpendingService>();
        services.AddScoped<TreasuryService>();
        // Reports → Live daily sales: the branch's day read live from its POS (docs: the POS's live-daily-summary).
        services.AddScoped<LiveSalesService>();
        services.AddHttpClient(LiveSalesService.ClientName, client => client.Timeout = TimeSpan.FromSeconds(10));
        services.AddScoped<IntelligenceService>();
        services.AddScoped<BurdenedCostService>();
        services.AddScoped<DailyBreakEvenService>();
        services.AddScoped<StaffMealsService>();
        services.AddScoped<SupplierAccountsService>();
        services.AddScoped<StockCardService>();

        // Gemini AI Assistant (read-only tool-calling agent).
        services.Configure<GeminiOptions>(configuration.GetSection(GeminiOptions.Section));
        services.AddHttpClient(GeminiAssistantService.ClientName, client => client.Timeout = TimeSpan.FromSeconds(45));
        services.AddScoped<IGeminiToolRunner, AiToolExecutor>();
        services.AddScoped<GeminiAssistantService>();

        // The system's users.
        services.AddScoped<UserDirectory>();

        return services;
    }
}
