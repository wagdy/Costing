import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import {
  BranchSalesAnalytics,
  CategorySalesAnalytics,
  ItemSalesAnalytics,
  Menu,
  MenuSalesApi,
  SalesLine,
  SalesOverviewAnalytics,
  SalesReceipt,
  SalesReport,
} from '../../core/costing/menu-sales.api';
import { NotifyService } from '../../core/ui/notify.service';
import { Approvals } from './approvals';
import { DailySalesDialog, DailySalesImportDialog } from './daily-sales-dialogs';
import { BusinessDay } from './financials';
import { shiftDateRange } from './sales-date-picker';
import { SalesPage } from './sales-page';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

function line(overrides: Partial<SalesLine>): SalesLine {
  return {
    publicId: 'l1', menuItemId: 6101, variantId: null, menuItemName: 'Margherita', variantName: null, quantity: 1, lineTotal: 140, addOnIds: [],
    onBill: true, voided: 'None', ...overrides,
  };
}
function summary(overrides: Partial<SalesReceipt>): SalesReceipt {
  return {
    id: 's1', reference: null, soldAtUtc: '2026-10-12T10:00:00Z', businessDate: '2026-10-12', channel: 'DineIn', paymentMethod: 'Cash',
    lines: [line({})], subtotal: 140, discountAmount: 0, deliveryFee: 0, taxAmount: 0, pointsAmount: 0, totalAmount: 140, refundedAmount: 0,
    notes: 'Daily sales summary', source: 'DailySummary', enteredBy: 'Sara', enteredAtUtc: '2026-10-13T01:00:00Z', voidedAtUtc: null, voidedBy: null,
    branchId: 'b-main',
    ...overrides,
  };
}

// The 12th: nine items (4 shown as pills, +5 more in drawer). The 11th: voided. The 10th: void requested.
const many = Array.from({ length: 8 }, (_, i) => line({ publicId: `l${i}`, menuItemName: `Dish ${i + 1}`, quantity: i + 1, lineTotal: 10 * (i + 1) }));
const report: SalesReport = {
  from: '2026-10-07',
  to: '2026-10-13',
  receipts: [
    summary({ lines: [...many, line({ publicId: 'big', variantName: 'Large', quantity: 4, lineTotal: 720 })], subtotal: 1_080 }),
    summary({ id: 's2', businessDate: '2026-10-11', voidedAtUtc: '2026-10-12T12:00:00Z', voidedBy: 'Omar' }),
    summary({ id: 'asked', businessDate: '2026-10-10', source: 'Entered', reference: 'R-9' }),
  ],
  totals: { receipts: 2, items: 41, subtotal: 1_220, discounts: 0, deliveryFees: 0, tax: 0, points: 0, total: 1_220, refunded: 0, byPayment: { Cash: 1_220, Visa: 0, Instapay: 0 } },
};

const overview: SalesOverviewAnalytics = {
  from: '2026-10-07',
  to: '2026-10-13',
  previousFrom: '2026-09-30',
  previousTo: '2026-10-06',
  periodDays: 7,
  totalSales: 1_220,
  totalItemsSold: 41,
  activeDays: 2,
  dailyAverage: 610,
  theoreticalFoodCost: 341.6,
  foodCostPercent: 28.0,
  foodCostTargetPercent: 30,
  totalContributionMargin: 878.4,
  contributionMarginPercent: 72.0,
  uncostedItemsCount: 1,
  uncostedRevenue: 300,
  voided: { count: 1, value: 140 },
  revenueDeltaPercent: 12.5,
  itemsDeltaPercent: 8.0,
  dailyAverageDeltaPercent: 5.0,
  foodCostPercentDelta: -1.5,
  marginDeltaPercent: 14.2,
  branchScope: {
    isMultiBranch: true,
    canChooseBranch: true,
    selectedBranchId: null,
    branches: [
      { id: 'b-main', name: 'Main Branch', nameAr: 'الفرع الرئيسي', type: 'Restaurant', isDefault: true },
      { id: 'b-mall', name: 'Mall Branch', nameAr: 'فرع المول', type: 'Restaurant', isDefault: false },
    ],
  },
};

const categoriesAnalytics: CategorySalesAnalytics = {
  from: '2026-10-07',
  to: '2026-10-13',
  foodCostTargetPercent: 30,
  totalRevenue: 1_220,
  totalFoodCost: 341.6,
  totalContributionMargin: 878.4,
  totalQtySold: 41,
  categories: [
    {
      categoryId: 10, name: 'Pizza', nameAr: 'بيتزا', displayOrder: 1, activeItemsCount: 3, qtySold: 25, revenue: 920,
      salesMixPercent: 75.4, foodCost: 250, foodCostPercent: 27.2, contributionMargin: 670, marginPercent: 72.8, trendPercent: 15.0, uncostedItemsCount: 0,
    },
    {
      categoryId: 20, name: 'Drinks', nameAr: 'مشروبات', displayOrder: 2, activeItemsCount: 2, qtySold: 16, revenue: 300,
      salesMixPercent: 24.6, foodCost: 91.6, foodCostPercent: 30.5, contributionMargin: 208.4, marginPercent: 69.5, trendPercent: -4.0, uncostedItemsCount: 1,
    },
  ],
};

const itemsAnalytics: ItemSalesAnalytics = {
  from: '2026-10-07',
  to: '2026-10-13',
  categoryId: null,
  categoryName: null,
  thresholdScope: 'Menu',
  foodCostTargetPercent: 30,
  popularityThresholdPercent: 35,
  averageContributionMargin: 100,
  totalItemsCount: 2,
  filteredItemsCount: 2,
  costedItemsCount: 1,
  uncostedItemsCount: 1,
  highFoodCostCount: 0,
  topProfitItem: { itemCode: 'PZ-01', name: 'Margherita', nameAr: 'مارجريتا', category: 'Pizza', qtySold: 10, revenue: 1_400, contributionMargin: 1_000, foodCostPercent: 28.6 },
  topVolumeItem: { itemCode: 'PZ-01', name: 'Margherita', nameAr: 'مارجريتا', category: 'Pizza', qtySold: 10, revenue: 1_400, contributionMargin: 1_000, foodCostPercent: 28.6 },
  highestCostAlert: { itemCode: 'PZ-01', name: 'Margherita', nameAr: 'مارجريتا', category: 'Pizza', qtySold: 10, revenue: 1_400, contributionMargin: 1_000, foodCostPercent: 28.6 },
  items: [
    {
      menuItemId: 6101, variantId: null, itemCode: 'PZ-01', name: 'Margherita', nameAr: 'مارجريتا',
      categoryId: 10, category: 'Pizza', categoryAr: 'بيتزا', qtySold: 10, salesMixPercent: 75.0,
      popularityPercent: 62.5, unitMenuPrice: 140, revenue: 1_400, unitRecipeCost: 40, totalFoodCost: 400,
      foodCostPercent: 28.6, unitMargin: 100, totalContributionMargin: 1_000, trendPercent: 18.0,
      hasRecipe: true, missingPrices: false, isUncosted: false, abcClass: 'A', quadrant: 'Star',
    },
    {
      menuItemId: 6102, variantId: null, itemCode: 'DR-01', name: 'Fresh Mint', nameAr: 'نعناع فريش',
      categoryId: 20, category: 'Drinks', categoryAr: 'مشروبات', qtySold: 6, salesMixPercent: 25.0,
      popularityPercent: 37.5, unitMenuPrice: 50, revenue: 300, unitRecipeCost: null, totalFoodCost: null,
      foodCostPercent: null, unitMargin: null, totalContributionMargin: null, trendPercent: null,
      hasRecipe: false, missingPrices: false, isUncosted: true, abcClass: 'B', quadrant: null,
    },
  ],
};

const branchesAnalytics: BranchSalesAnalytics = {
  from: '2026-10-07',
  to: '2026-10-13',
  isMultiBranch: true,
  foodCostTargetPercent: 30,
  totalRevenue: 1_220,
  totalQtySold: 41,
  totalFoodCost: 341.6,
  totalContributionMargin: 878.4,
  dates: ['2026-10-11', '2026-10-12'],
  branches: [
    {
      branchId: 'b-main', name: 'Main Branch', nameAr: 'الفرع الرئيسي', type: 'Restaurant', isDefault: true, daysEntered: 2, qtySold: 28,
      revenue: 820, sharePercent: 67.2, dailyAverage: 410, foodCost: 220, foodCostPercent: 26.8,
      contributionMargin: 600, marginPercent: 73.2, trendPercent: 10.0, topCategory: 'Pizza', topCategoryAr: 'بيتزا', topItem: 'Margherita', topItemAr: 'مارجريتا',
      dailySeries: [
        { date: '2026-10-11', qtySold: 10, revenue: 320, foodCost: 90, contributionMargin: 230 },
        { date: '2026-10-12', qtySold: 18, revenue: 500, foodCost: 130, contributionMargin: 370 },
      ],
    },
    {
      branchId: 'b-mall', name: 'Mall Branch', nameAr: 'فرع المول', type: 'Restaurant', isDefault: false, daysEntered: 2, qtySold: 13,
      revenue: 400, sharePercent: 32.8, dailyAverage: 200, foodCost: 121.6, foodCostPercent: 30.4,
      contributionMargin: 278.4, marginPercent: 69.6, trendPercent: -2.0, topCategory: 'Drinks', topCategoryAr: 'مشروبات', topItem: 'Fresh Mint', topItemAr: 'نعناع فريش',
      dailySeries: [
        { date: '2026-10-11', qtySold: 5, revenue: 150, foodCost: 45, contributionMargin: 105 },
        { date: '2026-10-12', qtySold: 8, revenue: 250, foodCost: 76.6, contributionMargin: 173.4 },
      ],
    },
  ],
};

const menu: Menu = {
  categories: [],
  items: [{ id: 6101, name: 'Margherita', nameAr: null, category: 'Pizza', price: 140, isPriceBasedOnAddons: false, isAvailable: true, isDeleted: false, sizes: [], addOnIds: [] }],
  addOns: [],
};

describe('the sales intelligence hub', () => {
  const api = {
    sales: vi.fn(),
    menu: vi.fn(),
    salesOverview: vi.fn(),
    salesCategories: vi.fn(),
    salesItems: vi.fn(),
    salesBranches: vi.fn(),
  };
  const approvals = { pendingFor: (id: string) => (id === 'asked' ? { id: 'r1' } : undefined), refresh: vi.fn(), delete: vi.fn() };
  const notify = { info: vi.fn(), error: vi.fn() };
  const open = vi.fn();

  async function render({ canChange = true } = {}) {
    TestBed.configureTestingModule({
      providers: [
        { provide: MenuSalesApi, useValue: api },
        { provide: BusinessDay, useValue: { today: () => Promise.resolve('2026-10-13') } },
        { provide: Approvals, useValue: approvals },
        { provide: AuthService, useValue: { me: () => null, can: () => canChange } },
        { provide: NotifyService, useValue: notify },
        { provide: MatDialog, useValue: { open } },
      ],
    });
    const fixture = TestBed.createComponent(SalesPage);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, el, page: fixture.componentInstance as unknown as Record<string, any> };
  }

  beforeEach(() => {
    api.sales.mockReset().mockReturnValue(of(report));
    api.menu.mockReset().mockReturnValue(of(menu));
    api.salesOverview.mockReset().mockReturnValue(of(overview));
    api.salesCategories.mockReset().mockReturnValue(of(categoriesAnalytics));
    api.salesItems.mockReset().mockReturnValue(of(itemsAnalytics));
    api.salesBranches.mockReset().mockReturnValue(of(branchesAnalytics));
    approvals.delete.mockReset().mockResolvedValue('Applied');
    notify.info.mockReset();
    notify.error.mockReset();
    open.mockReset();
  });

  it('opens on the business week to today with 5 executive KPI cards, All branches default, and bilingual footer note', async () => {
    const { el } = await render();

    expect(api.sales).toHaveBeenCalledWith('2026-10-07', '2026-10-13', { allBranches: true });
    expect(api.salesOverview).toHaveBeenCalledWith('2026-10-07', '2026-10-13', { branchId: null });

    const kpis = [...el.querySelectorAll('.kpi-card')];
    expect(kpis).toHaveLength(5);
    expect(kpis.map((k) => text(k.querySelector('strong')!))).toEqual([
      'L.E 1,220.00',
      '41',
      'L.E 610.00',
      '28.0%',
      'L.E 878.40',
    ]);
    expect(text(el.querySelector('.void-pill')!)).toContain('1 voided');
    expect(text(el.querySelector('.health.ok')!)).toContain('Healthy');
    expect(el.querySelector('.uncosted-alert')?.textContent).toContain('1 uncosted item');
    expect(text(el.querySelector('p.note')!)).toContain('Sales are for stock deduction, recipe food cost, and menu profitability analysis');
  });

  it('lists each day with compact pills, opens a slide-over drawer with all sold items on click, and marks voided / requested rows', async () => {
    const { fixture, el, page } = await render();
    const rows = () => {
      fixture.detectChanges();
      return [...el.querySelectorAll('table.daily-table tbody tr')];
    };

    expect(rows()[0].querySelectorAll('.item-pill')).toHaveLength(3);
    expect(text(rows()[0].querySelector('.more-chip')!)).toContain('+6 more');

    // Click row to open the slide-over day detail drawer.
    page['openDrawer'](report.receipts[0]);
    fixture.detectChanges();
    const drawer = el.querySelector('app-sales-day-drawer .drawer');
    expect(drawer).not.toBeNull();
    expect(drawer!.querySelectorAll('.drawer-body tbody tr')).toHaveLength(9);
    expect(text(drawer!.querySelectorAll('.drawer-body tbody tr')[8])).toContain('Margherita');
    expect(text(drawer!.querySelectorAll('.drawer-body tbody tr')[8])).toContain('Large');

    expect(text(rows()[1].querySelectorAll('td')[0])).toContain('Voided');
    expect(rows()[1].querySelector('[aria-label^="Void"]')).toBeNull();
    expect(text(rows()[2].querySelectorAll('td')[0])).toContain('Void requested');
    expect(rows()[2].querySelector('[aria-label^="Void"]')).toBeNull();
  });

  it('switches to Categories Analysis and drills down into Items Analysis filtered by the selected category', async () => {
    const { fixture, el, page } = await render();

    page['selectTab']('categories');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.salesCategories).toHaveBeenCalledWith('2026-10-07', '2026-10-13', { branchId: null });
    expect(el.querySelector('app-spending-pie')).not.toBeNull();
    expect(el.querySelector('app-sales-category-bar-chart')).not.toBeNull();

    const catRows = [...el.querySelectorAll('.grid tbody tr')];
    expect(catRows).toHaveLength(2);
    expect(text(catRows[0])).toContain('Pizza');
    expect(text(catRows[0])).toContain('75.4%');

    // Drill down into Pizza category -> switches to Items tab with categoryId = 10.
    page['drillIntoCategory'](categoriesAnalytics.categories[0]);
    await fixture.whenStable();
    fixture.detectChanges();

    expect(page['activeTab']()).toBe('items');
    expect(page['itemCategoryId']()).toBe(10);
    expect(api.salesItems).toHaveBeenCalledWith(
      '2026-10-07',
      '2026-10-13',
      expect.objectContaining({ categoryId: 10 }),
    );
  });

  it('renders Items Analysis with Smart Insights, Menu Engineering Matrix, ABC classes, and Uncosted safeguard badges', async () => {
    const { fixture, el, page } = await render();

    page['selectTab']('items');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(el.querySelector('app-sales-matrix-chart')).not.toBeNull();
    expect(el.querySelectorAll('.insight')).toHaveLength(3);
    expect(text(el.querySelector('.insight.ok')!)).toContain('Margherita');

    const itemRows = [...el.querySelectorAll('.items-table tbody tr')];
    expect(itemRows).toHaveLength(2);
    expect(text(itemRows[0])).toContain('PZ-01');
    expect(text(itemRows[0])).toContain('Star');
    expect(text(itemRows[0].querySelector('.abc-badge')!)).toBe('A');

    // Uncosted item shows Uncosted / بدون تكلفة instead of Star/Puzzle.
    expect(text(itemRows[1])).toContain('Uncosted');
    expect(text(itemRows[1])).toContain('بدون تكلفة');
    expect(text(itemRows[1])).toContain('No recipe');
  });

  it('renders Branches Analysis for multi-branch comparison and degrades gracefully for single-branch setups', async () => {
    const { fixture, el, page } = await render();

    page['selectTab']('branches');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.salesBranches).toHaveBeenCalledWith('2026-10-07', '2026-10-13', { branchId: null });
    expect(el.querySelector('app-sales-branch-trend-chart')).not.toBeNull();
    expect(el.querySelectorAll('.branch-card')).toHaveLength(2);
    expect(text(el.querySelectorAll('.branch-card')[0])).toContain('Main Branch');

    // Single-branch response shows focused deep-dive notice without comparison clutter.
    TestBed.resetTestingModule();
    api.salesBranches.mockReturnValue(of({
      ...branchesAnalytics,
      isMultiBranch: false,
      branches: [branchesAnalytics.branches[0]],
    }));
    const single = await render();
    single.page['selectTab']('branches');
    await single.fixture.whenStable();
    single.fixture.detectChanges();
    expect(single.el.querySelector('.single-branch-banner')?.textContent).toContain('Single-branch view');
  });

  it('enters a day by hand in its dialog, imports one from its sheet, and voids one through its approval', async () => {
    const { page } = await render();

    const saved = summary({ businessDate: '2026-10-13', lines: [line({ quantity: 3 })], subtotal: 420 });
    open.mockReturnValue({ afterClosed: () => of(saved) });
    await page['enterDay']();
    expect(open).toHaveBeenLastCalledWith(DailySalesDialog, expect.objectContaining({ data: { menu, today: '2026-10-13' }, disableClose: true }));
    expect(notify.info).toHaveBeenCalledWith('Sales of 2026-10-13 saved: 3 sold, L.E 420.00 at menu prices, their stock taken.');
    expect(api.sales).toHaveBeenCalledTimes(2);

    open.mockReturnValue({ afterClosed: () => of(true) });
    await page['importDay']();
    expect(open).toHaveBeenLastCalledWith(DailySalesImportDialog, expect.objectContaining({ data: { today: '2026-10-13' } }));
    expect(api.sales).toHaveBeenCalledTimes(3);

    await page['voidSale'](report.receipts[0]);
    expect(approvals.delete).toHaveBeenCalledWith('Sale', 's1', 'the sales of 2026-10-12');
    expect(api.sales).toHaveBeenCalledTimes(4);
  });

  it('says so when the menu has nothing to sell yet, and hides mutation actions for read-only users', async () => {
    api.menu.mockReturnValue(of({ ...menu, items: [] }));
    const { page } = await render();
    await page['enterDay']();
    expect(open).not.toHaveBeenCalled();
    expect(notify.error).toHaveBeenCalledWith(null, expect.stringContaining('The menu has no items yet'));
    TestBed.resetTestingModule();

    const { el } = await render({ canChange: false });
    const actionTexts = [...el.querySelectorAll('.hub-header .header-actions button')].map(text);
    expect(actionTexts.some((t) => t.includes('Import sales'))).toBe(false);
    expect(actionTexts.some((t) => t.includes('Daily sales summary'))).toBe(false);
    expect(actionTexts.some((t) => t.includes('Export CSV'))).toBe(true);
  });

  it('renders the two-row executive header, smart date range picker with steppers/presets, and sticky high-contrast tabs with counts', async () => {
    const { fixture, el } = await render();

    // Row 1: Title + bilingual comparison subtitle.
    expect(text(el.querySelector('.hub-header h1')!)).toContain('Sales');
    expect(text(el.querySelector('.hub-header h1')!)).toContain('المبيعات');
    expect(text(el.querySelector('.compare-sub')!)).toContain('30 Sep – 6 Oct');
    expect(text(el.querySelector('.compare-sub')!)).toContain('٣٠ سبتمبر – ٦ أكتوبر');

    // Row 2: Smart Date Picker trigger + duration pill + disabled Next button at today.
    const trigger = el.querySelector('app-sales-date-picker .range-trigger') as HTMLButtonElement;
    expect(text(trigger)).toContain('7 Oct – 13 Oct 2026');
    expect(text(trigger)).toContain('7 days');
    expect(text(trigger)).toContain('٧ أيام');

    const prevBtn = el.querySelector('app-sales-date-picker [aria-label="Previous period"]') as HTMLButtonElement;
    const nextBtn = el.querySelector('app-sales-date-picker [aria-label="Next period"]') as HTMLButtonElement;
    expect(nextBtn.disabled).toBe(true);
    expect(prevBtn.disabled).toBe(false);

    // Clicking Previous shifts the 7-day window back cleanly and re-enables Next.
    prevBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.salesOverview).toHaveBeenLastCalledWith('2026-09-30', '2026-10-06', { branchId: null });
    expect(nextBtn.disabled).toBe(false);

    // Popover shows all 9 presets and picks Last Month cleanly.
    trigger.click();
    fixture.detectChanges();
    const presetTiles = [...el.querySelectorAll('app-sales-date-picker .preset-tile')] as HTMLButtonElement[];
    expect(presetTiles).toHaveLength(9);
    const lastMonthBtn = presetTiles.find((b) => text(b).includes('Last Month'))!;
    lastMonthBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(api.salesOverview).toHaveBeenLastCalledWith('2026-09-01', '2026-09-30', { branchId: null });

    // Full-month stepping helper shifts calendar month cleanly.
    expect(shiftDateRange('2026-09-01', '2026-09-30', -1, '2026-10-13')).toEqual({ from: '2026-08-01', to: '2026-08-31' });

    // Sticky 4-column tabs bar with active state and live count badges.
    const tabs = [...el.querySelectorAll('.sticky-tabs-shell .tabs-bar .nav-tab')];
    expect(tabs).toHaveLength(4);
    expect(tabs[0].classList.contains('active')).toBe(true);
    expect(text(tabs[0].querySelector('.tab-count')!)).toBe('2');
    expect(text(tabs[3].querySelector('.tab-count')!)).toBe('2');
  });

  it('suppresses alarming red -100% deltas and shows calm neutral indicators on an empty period', async () => {
    api.sales.mockReturnValue(of({
      ...report,
      receipts: [],
      totals: { ...report.totals, receipts: 0, items: 0, subtotal: 0, total: 0 },
    }));
    api.salesOverview.mockReturnValue(of({
      ...overview,
      totalSales: 0,
      totalItemsSold: 0,
      activeDays: 0,
      dailyAverage: 0,
      theoreticalFoodCost: 0,
      foodCostPercent: null,
      totalContributionMargin: 0,
      contributionMarginPercent: null,
      revenueDeltaPercent: -100,
      itemsDeltaPercent: -100,
      dailyAverageDeltaPercent: -100,
      foodCostPercentDelta: null,
      marginDeltaPercent: -100,
      uncostedItemsCount: 0,
    }));

    const { el } = await render();
    expect(el.querySelectorAll('.kpi-card .delta.down')).toHaveLength(0);
    expect(text(el.querySelector('.kpi-card .empty-pill')!)).toContain('No entries yet');
    expect(el.querySelectorAll('.kpi-card .neutral-dash')).toHaveLength(4);
  });
});
