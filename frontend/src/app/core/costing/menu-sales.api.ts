import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { UserRole } from '../api/models';
import { CostingTab } from './costing-tabs';
import { Employee } from './staff';

// The menu (قائمة الطعام) the recipes sell by: categories, items numbered as their codes, their
// sizes, and the add-ons. Kept here, or imported from a sheet.
export interface MenuCategory {
  id: number;
  name: string;
  nameAr: string | null;
  displayOrder: number;
  // Items in it, deleted ones left out.
  items: number;
}

export interface MenuSize {
  id: number;
  name: string;
  nameAr: string | null;
  price: number;
}

export interface MenuItem {
  id: number;
  name: string;
  nameAr: string | null;
  category: string;
  price: number;
  isPriceBasedOnAddons: boolean;
  isAvailable: boolean;
  isDeleted: boolean;
  sizes: MenuSize[];
  addOnIds: number[];
  // A combo offer sold under this number: changed on Recipes → Combos & offers only.
  comboOfferId?: string | null;
  // Where it is sold (the master menu: the POS, the delivery app), and how its add-ons are chosen:
  // optional and any number, unless required (one at least) or single choice (one at most).
  availableInPos?: boolean;
  availableInDelivery?: boolean;
  addOnsRequired?: boolean;
  addOnsSingleChoice?: boolean;
}

export interface MenuAddOn {
  id: number;
  name: string;
  nameAr: string | null;
  price: number;
  isDeleted: boolean;
  isAvailable?: boolean;
  availableInPos?: boolean;
  availableInDelivery?: boolean;
  // The items it is offered with (what the POS and the delivery app read).
  soldOn?: AddOnScope | null;
}

// Where an add-on is offered: every item (allItems), the categories whose every item has it, and
// the items besides those; items: how many in all.
export interface AddOnScope {
  allItems: boolean;
  categoryIds: number[];
  categories: string[];
  itemIds: number[];
  items: number;
}

// An add-on as the Add-on dialog saves it: its recipe (none: null) and where it is sold set with it.
export interface AddOnInput extends AddOnFlags {
  name: string;
  nameAr: string | null;
  price: number;
  recipe?: { recipeId: string | null };
  soldOn?: { allItems: boolean; categoryIds: number[]; itemIds: number[] };
}

// What deleting a category would move: its items, deleted ones, and the recipes they sell by. A
// system category (the combo offers') is not deleted while it holds them.
export interface MenuCategoryUsage {
  id: number;
  name: string;
  nameAr: string | null;
  items: number;
  deletedItems: number;
  recipes: number;
  isSystem: boolean;
}

// The combo offers' category, kept by Recipes → Combos & offers.
export const CombosCategory = 'Combos & offers';

// An add-on offered now or off for a while, and where: the POS, the delivery app.
export interface AddOnFlags {
  isAvailable: boolean;
  availableInPos: boolean;
  availableInDelivery: boolean;
}

export const addOnFlags = (a?: Partial<MenuAddOn>): AddOnFlags => ({
  isAvailable: a?.isAvailable ?? true,
  availableInPos: a?.availableInPos ?? true,
  availableInDelivery: a?.availableInDelivery ?? true,
});

export interface Menu {
  categories: MenuCategory[];
  items: MenuItem[];
  addOns: MenuAddOn[];
}

// The Menu screen's items a page at a time: of a category (none: all), matching a search, the
// deleted ones only (deleted), sorted as the menu lists them or by name, category, price or code.
export interface MenuItemsQuery {
  category?: string;
  search?: string;
  deleted?: boolean;
  sort?: string;
  descending?: boolean;
  page?: number;
  pageSize?: number;
}

export interface MenuItemsPage {
  items: MenuItem[];
  total: number;
  page: number;
  pageSize: number;
  // How many are deleted in all.
  deleted: number;
}

export interface MenuItemInput {
  // A new item's code: left out, the next one after the highest.
  number?: number | null;
  name: string;
  nameAr: string | null;
  category: string;
  price: number;
  isPriceBasedOnAddons: boolean;
  isAvailable: boolean;
  sizes: { name: string; nameAr: string | null; price: number }[];
  addOnIds: number[];
  availableInPos?: boolean;
  availableInDelivery?: boolean;
  addOnsRequired?: boolean;
  addOnsSingleChoice?: boolean;
}

// A row of a sheet left out, and why.
export interface SkippedRow {
  row: number;
  name: string | null;
  reason: string;
  reasonAr?: string | null;
}

export interface MenuImportResult {
  added: number;
  updated: number;
  categoriesAdded: number;
  skipped: SkippedRow[];
}

// Recipes off the menu put on it: each a menu item of its name, at the price and in the category
// given, linked to it; one of a name on the menu already linked to that item as it is.
export interface RecipeToMenuInput {
  recipeId: string;
  category: string | null;
  price: number | null;
  nameAr?: string | null;
}

export interface RecipesToMenuResult {
  linked: { recipeId: string; recipe: string; menuItemId: number; category: string; price: number; created: boolean }[];
  skipped: { recipeId: string; recipe: string | null; reason: string; reasonAr: string }[];
  categoriesAdded: string[];
}

// Sales (المبيعات): each day's sales summary, an item and how many sold, each taking its stock by
// its recipe. A bill entered as printed (from before, or by a script) reads the same way.
export type SalesChannel = 'DineIn' | 'Takeaway' | 'Delivery' | 'Online';
export type PaymentMethod = 'Cash' | 'Visa' | 'Instapay';
export type SalesSource = 'Entered' | 'Imported' | 'DailySummary';
// A line taken off the bill, and when: before the kitchen (no stock), after it (waste), or after
// payment (refunded, its stock back).
export type LineVoid = 'None' | 'BeforeKitchen' | 'AfterKitchen' | 'AfterPayment';

export interface SalesLine {
  publicId: string;
  menuItemId: number;
  variantId: number | null;
  menuItemName: string;
  variantName: string | null;
  quantity: number;
  lineTotal: number;
  addOnIds: number[];
  onBill: boolean;
  voided: LineVoid;
}

export interface SalesReceipt {
  id: string;
  reference: string | null;
  soldAtUtc: string;
  businessDate: string;
  channel: SalesChannel;
  paymentMethod: PaymentMethod;
  lines: SalesLine[];
  subtotal: number;
  discountAmount: number;
  deliveryFee: number;
  taxAmount: number;
  pointsAmount: number;
  totalAmount: number;
  refundedAmount: number;
  notes: string | null;
  source: SalesSource;
  enteredBy: string;
  enteredAtUtc: string;
  voidedAtUtc: string | null;
  voidedBy: string | null;
  branchId?: string;
}

export interface SalesBranchChoice {
  id: string;
  name: string;
  nameAr: string | null;
  type: 'Restaurant' | 'CentralKitchen' | 'CentralWarehouse';
  isDefault: boolean;
}

export interface SalesBranchScope {
  isMultiBranch: boolean;
  canChooseBranch: boolean;
  selectedBranchId: string | null;
  branches: SalesBranchChoice[];
}

export interface SalesVoidedSummary {
  count: number;
  value: number;
}

export interface SalesOverviewAnalytics {
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  periodDays: number;
  totalSales: number;
  totalItemsSold: number;
  activeDays: number;
  dailyAverage: number;
  theoreticalFoodCost: number;
  foodCostPercent: number | null;
  foodCostTargetPercent: number;
  totalContributionMargin: number;
  contributionMarginPercent: number | null;
  uncostedItemsCount: number;
  uncostedRevenue: number;
  voided: SalesVoidedSummary;
  revenueDeltaPercent: number | null;
  itemsDeltaPercent: number | null;
  dailyAverageDeltaPercent: number | null;
  foodCostPercentDelta: number | null;
  marginDeltaPercent: number | null;
  branchScope: SalesBranchScope;
}

export interface CategorySalesRow {
  categoryId: number;
  name: string;
  nameAr: string | null;
  displayOrder: number;
  activeItemsCount: number;
  qtySold: number;
  revenue: number;
  salesMixPercent: number;
  foodCost: number;
  foodCostPercent: number | null;
  contributionMargin: number;
  marginPercent: number | null;
  trendPercent: number | null;
  uncostedItemsCount: number;
}

export interface CategorySalesAnalytics {
  from: string;
  to: string;
  foodCostTargetPercent: number;
  totalRevenue: number;
  totalFoodCost: number;
  totalContributionMargin: number;
  totalQtySold: number;
  categories: CategorySalesRow[];
}

export interface SalesItemHighlight {
  itemCode: string;
  name: string;
  nameAr: string | null;
  category: string;
  qtySold: number;
  revenue: number;
  contributionMargin: number | null;
  foodCostPercent: number | null;
}

export type SalesQuadrant = 'Star' | 'Plowhorse' | 'Puzzle' | 'Dog';
export type SalesAbcClass = 'A' | 'B' | 'C';

export interface ItemSalesRow {
  menuItemId: number;
  variantId: number | null;
  itemCode: string;
  name: string;
  nameAr: string | null;
  categoryId: number;
  category: string;
  categoryAr: string | null;
  qtySold: number;
  salesMixPercent: number;
  popularityPercent: number;
  unitMenuPrice: number;
  revenue: number;
  unitRecipeCost: number | null;
  totalFoodCost: number | null;
  foodCostPercent: number | null;
  unitMargin: number | null;
  totalContributionMargin: number | null;
  trendPercent: number | null;
  hasRecipe: boolean;
  missingPrices: boolean;
  isUncosted: boolean;
  abcClass: SalesAbcClass;
  quadrant: SalesQuadrant | null;
}

export interface ItemSalesAnalytics {
  from: string;
  to: string;
  categoryId: number | null;
  categoryName: string | null;
  thresholdScope: 'Menu' | 'Category';
  foodCostTargetPercent: number;
  popularityThresholdPercent: number | null;
  averageContributionMargin: number | null;
  totalItemsCount: number;
  filteredItemsCount: number;
  costedItemsCount: number;
  uncostedItemsCount: number;
  highFoodCostCount: number;
  topProfitItem: SalesItemHighlight | null;
  topVolumeItem: SalesItemHighlight | null;
  highestCostAlert: SalesItemHighlight | null;
  items: ItemSalesRow[];
}

export interface SalesItemsQuery {
  branchId?: string | null;
  categoryId?: number | null;
  search?: string;
  quadrant?: string;
  abcClass?: string;
  highFoodCostOnly?: boolean;
  missingRecipeOnly?: boolean;
  sort?: string;
  descending?: boolean;
}

export interface BranchDailyPoint {
  date: string;
  qtySold: number;
  revenue: number;
  foodCost: number;
  contributionMargin: number;
}

export interface BranchSalesRow {
  branchId: string;
  name: string;
  nameAr: string | null;
  type: 'Restaurant' | 'CentralKitchen' | 'CentralWarehouse';
  isDefault: boolean;
  daysEntered: number;
  qtySold: number;
  revenue: number;
  sharePercent: number;
  dailyAverage: number;
  foodCost: number;
  foodCostPercent: number | null;
  contributionMargin: number;
  marginPercent: number | null;
  trendPercent: number | null;
  topCategory: string | null;
  topCategoryAr: string | null;
  topItem: string | null;
  topItemAr: string | null;
  dailySeries: BranchDailyPoint[];
}

export interface BranchSalesAnalytics {
  from: string;
  to: string;
  isMultiBranch: boolean;
  foodCostTargetPercent: number;
  totalRevenue: number;
  totalQtySold: number;
  totalFoodCost: number;
  totalContributionMargin: number;
  dates: string[];
  branches: BranchSalesRow[];
}

export interface SalesTotals {
  receipts: number;
  items: number;
  subtotal: number;
  discounts: number;
  deliveryFees: number;
  tax: number;
  points: number;
  total: number;
  refunded: number;
  byPayment: Record<PaymentMethod, number>;
}

export interface SalesReport {
  from: string;
  to: string;
  receipts: SalesReceipt[];
  totals: SalesTotals;
}

// A line of a day's sales summary: an item, a size of one sold by size, and how many sold.
export interface DailySaleLine {
  menuItemId: number;
  variantId: number | null;
  quantity: number;
}

// The day's sheet imported: the summary recorded (none when no row could be read), what it holds
// at the menu's prices, and each row left out and why.
export interface DailySalesImportResult {
  date: string;
  saleId: string | null;
  items: number;
  quantity: number;
  value: number;
  skipped: SkippedRow[];
  // The day's discounts read from the sheet.
  discounts?: number;
}

// One day of a multi-day sheet: its rows, the items and how many sold, at the menu's prices, its
// discounts, the rows left out, and once recorded its sales summary.
export interface BulkSalesDay {
  date: string;
  rows: number;
  items: number;
  quantity: number;
  value: number;
  discounts: number;
  skipped: number;
  saleId: string | null;
}

// A multi-day sheet read and checked against the end of day's order (problems: what stops it, in
// English and Arabic), and once recorded how many end-of-day drafts were made.
export interface BulkSalesImport {
  days: BulkSalesDay[];
  skipped: SkippedRow[];
  problems: string[];
  lastClosedDate: string | null;
  expectedFirstDate: string | null;
  ok: boolean;
  recorded: boolean;
  draftsCreated: number;
}

// Breakage (كسر) entered on Waste.
export interface BreakageEntry {
  id: string;
  businessDate: string;
  assetItemId: string | null;
  assetTransactionId: string | null;
  description: string;
  quantity: number;
  unitCost: number | null;
  cost: number;
  employeeId: string | null;
  employeeName: string | null;
  notes: string | null;
  recordedBy: string;
  recordedAtUtc: string;
  isVoided: boolean;
}

export interface BreakageInput {
  id: string;
  date: string;
  description: string;
  quantity: number;
  unitCost: number | null;
  employeeId: string | null;
  notes: string | null;
}

// Who works which section (الصلاحيات): every user but the managers, their role's until ticked.
export interface UserTabs {
  id: string;
  name: string;
  role: UserRole;
  restricted: boolean;
  tabs: CostingTab[];
  setBy: string | null;
  setAtUtc: string | null;
}

@Injectable({ providedIn: 'root' })
export class MenuSalesApi {
  private readonly http = inject(HttpClient);

  menu(): Observable<Menu> {
    return this.http.get<Menu>('/api/menu');
  }

  // The categories with their counts and the add-ons, without the items (the Menu screen pages them).
  menuSummary(): Observable<Menu> {
    return this.http.get<Menu>('/api/menu', { params: { items: false } });
  }

  menuItems(query: MenuItemsQuery): Observable<MenuItemsPage> {
    const params = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Record<
      string,
      string | number | boolean
    >;
    return this.http.get<MenuItemsPage>('/api/menu/items', { params });
  }

  addCategory(name: string, nameAr: string | null, displayOrder: number | null = null): Observable<Menu> {
    return this.http.post<Menu>('/api/menu/categories', { name, nameAr, displayOrder });
  }

  saveCategory(id: number, name: string, nameAr: string | null, displayOrder: number | null): Observable<Menu> {
    return this.http.put<Menu>(`/api/menu/categories/${id}`, { name, nameAr, displayOrder });
  }

  categoryUsage(id: number): Observable<MenuCategoryUsage> {
    return this.http.get<MenuCategoryUsage>(`/api/menu/categories/${id}/usage`);
  }

  // moveTo: where its items (and so their recipes) go; required while it holds any.
  deleteCategory(id: number, moveTo: number | null = null): Observable<Menu> {
    return this.http.delete<Menu>(`/api/menu/categories/${id}`, moveTo ? { params: { moveTo } } : {});
  }

  addItem(item: MenuItemInput): Observable<MenuItem> {
    return this.http.post<MenuItem>('/api/menu/items', item);
  }

  saveItem(id: number, item: MenuItemInput): Observable<MenuItem> {
    return this.http.put<MenuItem>(`/api/menu/items/${id}`, item);
  }

  deleteItem(id: number): Observable<MenuItem> {
    return this.http.delete<MenuItem>(`/api/menu/items/${id}`);
  }

  restoreItem(id: number): Observable<MenuItem> {
    return this.http.post<MenuItem>(`/api/menu/items/${id}/restore`, {});
  }

  // From the Add-on dialog: added without an id, changed with one; its recipe and where it is sold with it.
  writeAddOn(id: number | null, input: AddOnInput): Observable<MenuAddOn> {
    return id ? this.http.put<MenuAddOn>(`/api/menu/add-ons/${id}`, input) : this.http.post<MenuAddOn>('/api/menu/add-ons', input);
  }

  deleteAddOn(id: number): Observable<MenuAddOn> {
    return this.http.delete<MenuAddOn>(`/api/menu/add-ons/${id}`);
  }

  restoreAddOn(id: number): Observable<MenuAddOn> {
    return this.http.post<MenuAddOn>(`/api/menu/add-ons/${id}/restore`, {});
  }

  addRecipesToMenu(recipes: RecipeToMenuInput[]): Observable<RecipesToMenuResult> {
    return this.http.post<RecipesToMenuResult>('/api/menu/from-recipes', { recipes });
  }

  menuTemplate(): Observable<Blob> {
    return this.http.get('/api/menu/template', { responseType: 'blob' });
  }

  // The menu as it is (not the blank template), costs and add-ons with it; deleted: those too.
  exportMenu(deleted = false): Observable<Blob> {
    return this.http.get('/api/menu/export', { params: deleted ? { deleted } : {}, responseType: 'blob' });
  }

  importMenu(file: File): Observable<MenuImportResult> {
    const form = new FormData();
    form.append('file', file, file.name);
    return this.http.post<MenuImportResult>('/api/menu/import', form);
  }

  sales(from: string, to: string, options?: { branchId?: string | null; allBranches?: boolean }): Observable<SalesReport> {
    const params: Record<string, string | boolean> = { from, to };
    if (options?.branchId) {
      params['branchId'] = options.branchId;
    } else if (options?.allBranches) {
      params['allBranches'] = true;
    }
    return this.http.get<SalesReport>('/api/sales', { params });
  }

  salesOverview(from: string, to: string, options?: { branchId?: string | null; categoryId?: number | null; search?: string }): Observable<SalesOverviewAnalytics> {
    const params: Record<string, string | number> = { from, to };
    if (options?.branchId) params['branchId'] = options.branchId;
    if (options?.categoryId) params['categoryId'] = options.categoryId;
    if (options?.search?.trim()) params['search'] = options.search.trim();
    return this.http.get<SalesOverviewAnalytics>('/api/sales/analytics/overview', { params });
  }

  salesCategories(from: string, to: string, options?: { branchId?: string | null; search?: string }): Observable<CategorySalesAnalytics> {
    const params: Record<string, string> = { from, to };
    if (options?.branchId) params['branchId'] = options.branchId;
    if (options?.search?.trim()) params['search'] = options.search.trim();
    return this.http.get<CategorySalesAnalytics>('/api/sales/analytics/categories', { params });
  }

  salesItems(from: string, to: string, query?: SalesItemsQuery): Observable<ItemSalesAnalytics> {
    const params: Record<string, string | number | boolean> = { from, to };
    if (query?.branchId) params['branchId'] = query.branchId;
    if (query?.categoryId) params['categoryId'] = query.categoryId;
    if (query?.search?.trim()) params['search'] = query.search.trim();
    if (query?.quadrant) params['quadrant'] = query.quadrant;
    if (query?.abcClass) params['abcClass'] = query.abcClass;
    if (query?.highFoodCostOnly) params['highFoodCostOnly'] = true;
    if (query?.missingRecipeOnly) params['missingRecipeOnly'] = true;
    if (query?.sort) params['sort'] = query.sort;
    if (query?.descending !== undefined) params['descending'] = query.descending;
    return this.http.get<ItemSalesAnalytics>('/api/sales/analytics/items', { params });
  }

  salesBranches(from: string, to: string, options?: { branchId?: string | null }): Observable<BranchSalesAnalytics> {
    const params: Record<string, string> = { from, to };
    if (options?.branchId) params['branchId'] = options.branchId;
    return this.http.get<BranchSalesAnalytics>('/api/sales/analytics/branches', { params });
  }

  // One a day: a day entered already is refused, naming it.
  recordDailySales(id: string, date: string, lines: DailySaleLine[]): Observable<SalesReceipt> {
    return this.http.post<SalesReceipt>('/api/sales/daily', { id, date, lines });
  }

  dailySalesTemplate(): Observable<Blob> {
    return this.http.get('/api/sales/daily/template', { responseType: 'blob' });
  }

  importDailySales(date: string, file: File): Observable<DailySalesImportResult> {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<DailySalesImportResult>('/api/sales/daily/import', form, { params: { date } });
  }

  // A sheet of several days, each row with its Date: checked against the days' order, nothing recorded.
  previewBulkSales(file: File): Observable<BulkSalesImport> {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<BulkSalesImport>('/api/costing/sales/bulk-import-pos/preview', form);
  }

  // Recorded oldest day first, every day or none.
  bulkImportSales(file: File): Observable<BulkSalesImport> {
    const form = new FormData();
    form.append('file', file);
    return this.http.post<BulkSalesImport>('/api/costing/sales/bulk-import-pos', form);
  }

  staff(): Observable<Employee[]> {
    return this.http.get<Employee[]>('/api/staff');
  }

  saveStaff(id: string, name: string, jobTitle: string | null, isActive: boolean): Observable<Employee> {
    return this.http.put<Employee>(`/api/staff/${id}`, { name, jobTitle, isActive });
  }

  breakage(days: number): Observable<BreakageEntry[]> {
    return this.http.get<BreakageEntry[]>('/api/costing/breakage', { params: { days } });
  }

  recordBreakage(entry: BreakageInput): Observable<BreakageEntry> {
    return this.http.post<BreakageEntry>('/api/costing/breakage', entry);
  }

  access(): Observable<UserTabs[]> {
    return this.http.get<UserTabs[]>('/api/access');
  }

  // Null: back to the role's own.
  setTabs(userId: string, tabs: CostingTab[] | null): Observable<UserTabs> {
    return this.http.put<UserTabs>(`/api/access/${userId}`, { tabs });
  }
}
