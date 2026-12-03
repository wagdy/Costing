import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { Permissions } from '../../core/auth/permissions';
import {
  BranchSalesAnalytics,
  CategorySalesAnalytics,
  CategorySalesRow,
  ItemSalesAnalytics,
  ItemSalesRow,
  MenuSalesApi,
  SalesOverviewAnalytics,
  SalesQuadrant,
  SalesReceipt,
  SalesReport,
} from '../../core/costing/menu-sales.api';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, boolParam, enumParam, nullableNumParam, sortParam, strParam } from '../../core/navigation/view-state';
import { Company } from '../../core/settings/company';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { saveBlob } from '../../core/ui/save-blob';
import { debounced } from '../shared/debounced';
import { FilterOption, FilterSelect } from '../shared/filter-select';
import { SearchField } from '../shared/search-field';
import { SortOption, SortState } from '../shared/smart-search';
import { SortControl } from '../shared/sort-control';
import { Approvals } from './approvals';
import { DailySalesDialog, DailySalesDialogData, DailySalesImportDialog } from './daily-sales-dialogs';
import { BusinessDay } from './financials';
import { InfoTip } from './info-tip';
import { SalesBranchTrendChart, SalesCategoryBarChart, SalesMatrixChart, quadrantMeta } from './sales-charts';
import {
  SalesDatePicker,
  computeComparisonRange,
  formatArabicRange,
  formatHumanRange,
} from './sales-date-picker';
import { SalesDayDrawer } from './sales-day-drawer';
import { SalesSectionTabs, SalesTab } from './sales-section-tabs';
import { PieSlice, SpendingPie } from './spending-pie';

type DatePreset = 'today' | '7d' | '30d' | 'month';
type ItemSortKey = 'revenue' | 'qty' | 'margin' | 'unitMargin' | 'foodCost' | 'trend' | 'name';

const itemSorts: SortOption<ItemSortKey>[] = [
  { key: 'revenue', en: 'Revenue', ar: 'الإيراد', descending: true },
  { key: 'margin', en: 'Total margin', ar: 'إجمالي الهامش', descending: true },
  { key: 'qty', en: 'Qty sold', ar: 'الكمية المباعة', descending: true },
  { key: 'foodCost', en: 'Food cost %', ar: 'نسبة التكلفة', descending: true },
  { key: 'unitMargin', en: 'Unit margin', ar: 'هامش الوحدة', descending: true },
  { key: 'trend', en: 'Trend %', ar: 'النمو', descending: true },
  { key: 'name', en: 'Name', ar: 'الاسم' },
];

const previewLinesCount = 3;

function shiftIso(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function firstOfMonthIso(iso: string): string {
  return `${iso.slice(0, 8)}01`;
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Sales Intelligence Hub (مركز ذكاء المبيعات): executive sales analytics across days, categories,
// menu items (ABC + Kasavana-Smith Menu Engineering), and branches, while preserving daily sales
// entry, Excel/POS import, and void approval workflows.
@Component({
  selector: 'app-sales-page',
  imports: [
    DatePipe,
    DecimalPipe,
    FilterSelect,
    FormsModule,
    InfoTip,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatProgressBarModule,
    MatSelectModule,
    MatTooltipModule,
    MoneyPipe,
    SalesBranchTrendChart,
    SalesCategoryBarChart,
    SalesDatePicker,
    SalesDayDrawer,
    SalesMatrixChart,
    SalesSectionTabs,
    SearchField,
    SortControl,
    SpendingPie,
  ],
  template: `
    <!-- Row 1: Executive Page Header & Primary Actions -->
    <header class="hub-header no-print">
      <div class="title-block">
        <h1>
          Sales <span class="title-ar" lang="ar">المبيعات</span>
        </h1>
        @if (comparisonLabel(); as cmp) {
          <p class="compare-sub">
            <mat-icon aria-hidden="true">compare_arrows</mat-icon>
            <span>Comparing vs. <strong>{{ cmp.en }}</strong></span>
            <span class="sep">·</span>
            <span class="ar" lang="ar">مقارنة بـ <strong>{{ cmp.ar }}</strong></span>
          </p>
        }
      </div>

      <div class="header-actions">
        <button mat-stroked-button type="button" (click)="exportCsv()" [disabled]="!canExport()" class="export-btn">
          <mat-icon>download</mat-icon> Export CSV <span class="inline-ar">تصدير</span>
        </button>
        @if (canChange) {
          <button mat-stroked-button type="button" (click)="importDay()">
            <mat-icon>upload_file</mat-icon> Import sales <span class="inline-ar">استيراد المبيعات</span>
          </button>
          <app-info-tip tip="bulkSalesImport" />
          <button mat-flat-button type="button" class="primary-cta" (click)="enterDay()">
            <mat-icon>add</mat-icon> Daily sales summary <span class="inline-ar">ملخص المبيعات اليومية</span>
          </button>
        }
      </div>
    </header>

    <!-- Row 2: Elevated Smart Date & Branch Control Bar -->
    <section class="control-bar no-print" aria-label="Sales date and branch filters">
      <div class="control-left">
        <app-sales-date-picker
          [from]="from()"
          [to]="to()"
          [today]="today()"
          (rangeChange)="pick($event.from, $event.to)"
        />
        <span class="bar-divider" aria-hidden="true"></span>
        <div class="quick-chips" role="group" aria-label="Quick date presets">
          <button type="button" class="qchip" [class.on]="activePreset() === 'today'" (click)="applyPreset('today')">
            Today <span lang="ar">اليوم</span>
          </button>
          <button type="button" class="qchip" [class.on]="activePreset() === '7d'" (click)="applyPreset('7d')">
            7D <span lang="ar">٧ أيام</span>
          </button>
          <button type="button" class="qchip" [class.on]="activePreset() === '30d'" (click)="applyPreset('30d')">
            30D <span lang="ar">٣٠ يوم</span>
          </button>
          <button type="button" class="qchip" [class.on]="activePreset() === 'month'" (click)="applyPreset('month')">
            This Month <span lang="ar">الشهر</span>
          </button>
        </div>
      </div>

      @if (overview()?.branchScope?.canChooseBranch) {
        <div class="control-right">
          <mat-form-field subscriptSizing="dynamic" class="branch-select" appearance="outline">
            <mat-label>Branch · الفرع</mat-label>
            <mat-icon matPrefix class="branch-prefix">storefront</mat-icon>
            <mat-select [ngModel]="branchId()" (ngModelChange)="selectBranch($event)" aria-label="Branch">
              <mat-option value="">All branches · كل الفروع</mat-option>
              @for (b of overview()!.branchScope.branches; track b.id) {
                <mat-option [value]="b.id">{{ b.name }}@if (b.nameAr) { · {{ b.nameAr }} }</mat-option>
              }
            </mat-select>
          </mat-form-field>
        </div>
      }
    </section>

    @if (loading()) {
      <mat-progress-bar mode="indeterminate" class="main-progress" />
    }
    @if (error(); as message) {
      <p class="error">{{ message }}</p>
    } @else {
      <!-- 5 Executive KPI Cards -->
      <section class="kpi-grid" aria-label="Sales overview key indicators">
        <article class="kpi-card primary">
          <div class="kpi-head">
            <span class="kpi-label">Total Sales <span class="inline-ar">إجمالي المبيعات</span></span>
            @if (isEmptyPeriod()) {
              <span class="empty-pill">No entries yet · لا توجد قيود بعد</span>
            } @else if (overview()?.revenueDeltaPercent !== null && overview()?.revenueDeltaPercent !== undefined) {
              @let d = overview()!.revenueDeltaPercent!;
              <span class="delta" [class.up]="d > 0" [class.down]="d < 0">{{ formatDelta(d) }}</span>
            }
          </div>
          <strong>{{ kpiTotalSales() | money }}</strong>
          <div class="kpi-foot">
            <span class="muted">At menu prices · بأسعار المنيو</span>
            @if ((overview()?.voided?.count ?? 0) > 0) {
              <span class="void-pill">{{ overview()!.voided.count }} voided ({{ overview()!.voided.value | money: 0 }})</span>
            }
          </div>
        </article>

        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-label">Items Sold <span class="inline-ar">الأصناف المباعة</span></span>
            @if (isEmptyPeriod()) {
              <span class="neutral-dash" aria-label="No comparison yet">—</span>
            } @else if (overview()?.itemsDeltaPercent !== null && overview()?.itemsDeltaPercent !== undefined) {
              @let d = overview()!.itemsDeltaPercent!;
              <span class="delta" [class.up]="d > 0" [class.down]="d < 0">{{ formatDelta(d) }}</span>
            }
          </div>
          <strong>{{ kpiItemsSold() | number: '1.0-0' }}</strong>
          <div class="kpi-foot">
            <span class="muted">{{ kpiActiveDays() }} active {{ kpiActiveDays() === 1 ? 'day' : 'days' }} · أيام نشطة</span>
          </div>
        </article>

        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-label">Daily Average <span class="inline-ar">المتوسط اليومي</span></span>
            @if (isEmptyPeriod()) {
              <span class="neutral-dash" aria-label="No comparison yet">—</span>
            } @else if (overview()?.dailyAverageDeltaPercent !== null && overview()?.dailyAverageDeltaPercent !== undefined) {
              @let d = overview()!.dailyAverageDeltaPercent!;
              <span class="delta" [class.up]="d > 0" [class.down]="d < 0">{{ formatDelta(d) }}</span>
            }
          </div>
          <strong>{{ kpiDailyAverage() | money }}</strong>
          <div class="kpi-foot">
            <span class="muted">Per active day · لكل يوم عمل</span>
          </div>
        </article>

        <article class="kpi-card" [class.fc-healthy]="foodCostHealth() === 'healthy'" [class.fc-high]="foodCostHealth() === 'high'">
          <div class="kpi-head">
            <span class="kpi-label">Food Cost % <span class="inline-ar">نسبة التكلفة</span></span>
            @if (isEmptyPeriod()) {
              <span class="neutral-dash" aria-label="No comparison yet">—</span>
            } @else if (overview()?.foodCostPercentDelta !== null && overview()?.foodCostPercentDelta !== undefined) {
              @let d = overview()!.foodCostPercentDelta!;
              <span class="delta" [class.up]="d < 0" [class.down]="d > 0">{{ d > 0 ? '+' : '' }}{{ d | number: '1.1-1' }} pts</span>
            }
          </div>
          <strong>{{ overview()?.foodCostPercent === null || overview()?.foodCostPercent === undefined ? '—' : (overview()!.foodCostPercent! | number: '1.1-1') + '%' }}</strong>
          <div class="kpi-foot">
            <span class="muted">Cost {{ (overview()?.theoreticalFoodCost ?? 0) | money: 0 }} · Target {{ overview()?.foodCostTargetPercent ?? 30 }}%</span>
            @if (foodCostHealth() === 'healthy') {
              <span class="health ok">Healthy · صحي</span>
            } @else if (foodCostHealth() === 'high') {
              <span class="health bad">Above target · مرتفع</span>
            }
          </div>
        </article>

        <article class="kpi-card">
          <div class="kpi-head">
            <span class="kpi-label">Contribution Margin <span class="inline-ar">هامش المساهمة</span></span>
            @if (isEmptyPeriod()) {
              <span class="neutral-dash" aria-label="No comparison yet">—</span>
            } @else if (overview()?.marginDeltaPercent !== null && overview()?.marginDeltaPercent !== undefined) {
              @let d = overview()!.marginDeltaPercent!;
              <span class="delta" [class.up]="d > 0" [class.down]="d < 0">{{ formatDelta(d) }}</span>
            }
          </div>
          <strong>{{ (overview()?.totalContributionMargin ?? 0) | money }}</strong>
          <div class="kpi-foot">
            <span class="muted">
              @if (overview()?.contributionMarginPercent !== null && overview()?.contributionMarginPercent !== undefined) {
                {{ overview()!.contributionMarginPercent! | number: '1.1-1' }}% margin · صافي الهامش
              } @else {
                Revenue − recipe cost
              }
            </span>
          </div>
        </article>
      </section>

      <!-- Uncosted Warning Strip (docked cleanly above tabs without shifting the 4-column grid) -->
      @if ((overview()?.uncostedItemsCount ?? 0) > 0) {
        <div class="alerts-dock no-print">
          <button type="button" class="uncosted-alert" (click)="openMissingRecipes()">
            <mat-icon>warning_amber</mat-icon>
            <span>
              {{ overview()!.uncostedItemsCount }} uncosted {{ overview()!.uncostedItemsCount === 1 ? 'item' : 'items' }}
              <span class="sep">·</span>
              <span lang="ar">أصناف بدون تكلفة</span>
            </span>
            <span class="alert-cta">Review · مراجعة →</span>
          </button>
        </div>
      }

      <!-- Bold, High-Contrast, Sticky Section Navigation Tabs -->
      <app-sales-section-tabs
        [activeTab]="activeTab()"
        [dailyCount]="dailyTabCount()"
        [categoriesCount]="categoriesTabCount()"
        [itemsCount]="itemsTabCount()"
        [branchesCount]="branchesTabCount()"
        (selectTab)="selectTab($event)"
      />

      @if (tabLoading()) {
        <mat-progress-bar mode="indeterminate" class="tab-progress" />
      }

      <!-- TAB 1: DAILY LOG -->
      @if (activeTab() === 'daily') {
        @if (report(); as r) {
          <div class="table-wrap">
            <table class="grid daily-table" aria-label="Sales daily log">
              <thead>
                <tr>
                  <th>Day<span class="ar">اليوم</span></th>
                  @if (showBranchColumn()) {
                    <th>Branch<span class="ar">الفرع</span></th>
                  }
                  <th>Items sold<span class="ar">الأصناف المباعة</span></th>
                  <th class="num">Quantity<span class="ar">الكمية</span></th>
                  <th class="num">At menu prices<span class="ar">بأسعار المنيو</span></th>
                  <th><span class="visually-hidden">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                @for (s of r.receipts; track s.id) {
                  <tr
                    class="clickable"
                    [class.voided]="s.voidedAtUtc"
                    [class.focused]="s.id === receipt() || s.id === drawerReceiptId()"
                    [attr.id]="'sale-' + s.id"
                    (click)="openDrawer(s)"
                  >
                    <td class="nowrap">
                      <strong>{{ s.businessDate | date: 'EEE d MMM' }}</strong>
                      <div class="muted small">
                        {{ s.source === 'DailySummary' ? 'Daily summary' : s.reference ? 'Bill ' + s.reference : 'Bill' }} · {{ s.enteredBy }}
                      </div>
                      @if (s.voidedAtUtc) {
                        <span class="tag bad">Voided<span class="ar">ملغاة</span></span>
                      } @else if (approvals.pendingFor(s.id)) {
                        <span class="pending-badge">Void requested<span class="ar">طلب إلغاء</span></span>
                      }
                    </td>
                    @if (showBranchColumn()) {
                      <td class="nowrap">
                        <span class="branch-badge">{{ branchNameOf(s.branchId) }}</span>
                      </td>
                    }
                    <td>
                      <div class="item-pills">
                        @for (l of s.lines.slice(0, previewLinesCount); track l.publicId) {
                          <span class="item-pill" [class.off]="!l.onBill">
                            <b>{{ l.quantity }}×</b> {{ l.menuItemName }}{{ l.variantName ? ' (' + l.variantName + ')' : '' }}
                          </span>
                        }
                        @if (s.lines.length > previewLinesCount) {
                          <span class="more-chip">+{{ s.lines.length - previewLinesCount }} more · عرض الكل</span>
                        }
                      </div>
                    </td>
                    <td class="num">{{ quantityOf(s) }}</td>
                    <td class="num"><strong>{{ s.subtotal | money }}</strong></td>
                    <td class="num actions" (click)="$event.stopPropagation()">
                      <button mat-icon-button type="button" (click)="openDrawer(s)" aria-label="View day items" matTooltip="View all items · عرض الأصناف">
                        <mat-icon>chevron_right</mat-icon>
                      </button>
                      @if (canChange && !s.voidedAtUtc && !approvals.pendingFor(s.id)) {
                        <button mat-icon-button type="button" (click)="voidSale(s)" [attr.aria-label]="'Void the sales of ' + s.businessDate" matTooltip="Void · إلغاء">
                          <mat-icon>undo</mat-icon>
                        </button>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td [attr.colspan]="showBranchColumn() ? 6 : 5" class="empty">
                      No sales in these days. Enter a day's sales summary, or import the day's sheet.
                      <span class="note-ar" lang="ar" dir="rtl">لا توجد مبيعات في هذه الأيام. أدخل ملخص مبيعات اليوم أو استورد ملف اليوم.</span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }

      <!-- TAB 2: CATEGORIES ANALYSIS -->
      @if (activeTab() === 'categories') {
        @if (categoriesReport(); as cr) {
          <div class="charts-two">
            <app-spending-pie
              heading="Sales Mix by Category"
              headingAr="توزيع المبيعات حسب الفئة"
              shareOf="of sales"
              empty="No category sales in this period · لا توجد مبيعات للفئات."
              [slices]="categorySlices()"
            />
            <app-sales-category-bar-chart [categories]="cr.categories" (pickCategory)="drillIntoCategory($event)" />
          </div>

          <div class="table-wrap">
            <table class="grid" aria-label="Categories sales analysis">
              <thead>
                <tr>
                  <th>Category<span class="ar">الفئة</span></th>
                  <th class="num">Active items<span class="ar">الأصناف</span></th>
                  <th class="num">Qty sold<span class="ar">الكمية</span></th>
                  <th class="num">Revenue<span class="ar">الإيراد</span></th>
                  <th class="num">Sales mix<span class="ar">النسبة</span></th>
                  <th class="num">Food cost<span class="ar">التكلفة</span></th>
                  <th class="num">Food cost %<span class="ar">نسبة التكلفة</span></th>
                  <th class="num">Margin<span class="ar">الهامش</span></th>
                  <th class="num">Trend<span class="ar">النمو</span></th>
                </tr>
              </thead>
              <tbody>
                @for (c of cr.categories; track c.name) {
                  <tr class="clickable" (click)="drillIntoCategory(c)">
                    <td>
                      <strong>{{ c.name }}</strong>
                      @if (c.nameAr) {
                        <div class="muted small" lang="ar" dir="rtl">{{ c.nameAr }}</div>
                      }
                      @if (c.uncostedItemsCount > 0) {
                        <span class="mini-warn">{{ c.uncostedItemsCount }} uncosted</span>
                      }
                    </td>
                    <td class="num">{{ c.activeItemsCount }}</td>
                    <td class="num">{{ c.qtySold | number: '1.0-0' }}</td>
                    <td class="num"><strong>{{ c.revenue | money }}</strong></td>
                    <td class="num">{{ c.salesMixPercent | number: '1.1-1' }}%</td>
                    <td class="num">{{ c.foodCost | money }}</td>
                    <td class="num">
                      @if (c.foodCostPercent === null) {
                        <span class="muted">—</span>
                      } @else {
                        <span class="fc-pill" [class.high]="c.foodCostPercent > cr.foodCostTargetPercent">
                          {{ c.foodCostPercent | number: '1.1-1' }}%
                        </span>
                      }
                    </td>
                    <td class="num"><strong>{{ c.contributionMargin | money }}</strong></td>
                    <td class="num">
                      @if (c.trendPercent === null) {
                        <span class="muted">—</span>
                      } @else {
                        <span class="delta" [class.up]="c.trendPercent > 0" [class.down]="c.trendPercent < 0">
                          {{ formatDelta(c.trendPercent) }}
                        </span>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td colspan="9" class="empty">
                      No category sales in this period.
                      <span class="note-ar" lang="ar" dir="rtl">لا توجد مبيعات فئات في هذه الفترة.</span>
                    </td>
                  </tr>
                }
              </tbody>
              @if (cr.categories.length) {
                <tfoot>
                  <tr>
                    <td>Total · الإجمالي</td>
                    <td class="num"></td>
                    <td class="num">{{ cr.totalQtySold | number: '1.0-0' }}</td>
                    <td class="num">{{ cr.totalRevenue | money }}</td>
                    <td class="num">100%</td>
                    <td class="num">{{ cr.totalFoodCost | money }}</td>
                    <td class="num">{{ cr.totalRevenue > 0 ? ((cr.totalFoodCost * 100 / cr.totalRevenue) | number: '1.1-1') + '%' : '—' }}</td>
                    <td class="num">{{ cr.totalContributionMargin | money }}</td>
                    <td class="num"></td>
                  </tr>
                </tfoot>
              }
            </table>
          </div>
        }
      }

      <!-- TAB 3: ITEMS ANALYSIS (SMART MENU ENGINEERING + ABC) -->
      @if (activeTab() === 'items') {
        @if (itemsReport(); as ir) {
          <!-- Smart Insights Strip -->
          <section class="insights-strip" aria-label="Smart item highlights">
            <article class="insight ok">
              <div class="ins-icon"><mat-icon>emoji_events</mat-icon></div>
              <div class="ins-body">
                <span class="ins-label">Top Profit Item · الأعلى ربحاً</span>
                @if (ir.topProfitItem; as tp) {
                  <strong>{{ tp.name }}@if (tp.nameAr) { <span class="inline-ar">{{ tp.nameAr }}</span> }</strong>
                  <small>Margin {{ tp.contributionMargin | money }} · {{ tp.qtySold }} sold · FC {{ tp.foodCostPercent | number: '1.1-1' }}%</small>
                } @else {
                  <strong class="muted">No costed items yet</strong>
                }
              </div>
            </article>

            <article class="insight info">
              <div class="ins-icon"><mat-icon>local_fire_department</mat-icon></div>
              <div class="ins-body">
                <span class="ins-label">Top Volume Item · الأكثر مبيعاً</span>
                @if (ir.topVolumeItem; as tv) {
                  <strong>{{ tv.name }}@if (tv.nameAr) { <span class="inline-ar">{{ tv.nameAr }}</span> }</strong>
                  <small>{{ tv.qtySold | number: '1.0-0' }} sold · Revenue {{ tv.revenue | money }}</small>
                } @else {
                  <strong class="muted">No sales yet</strong>
                }
              </div>
            </article>

            <article class="insight warn">
              <div class="ins-icon"><mat-icon>warning</mat-icon></div>
              <div class="ins-body">
                <span class="ins-label">Highest Food Cost Alert · تنبيه أعلى تكلفة</span>
                @if (ir.highestCostAlert; as hc) {
                  <strong>{{ hc.name }}@if (hc.nameAr) { <span class="inline-ar">{{ hc.nameAr }}</span> }</strong>
                  <small>Food cost {{ hc.foodCostPercent | number: '1.1-1' }}% (target {{ ir.foodCostTargetPercent }}%) · Rev {{ hc.revenue | money }}</small>
                } @else {
                  <strong class="muted">No costed items yet</strong>
                }
              </div>
            </article>
          </section>

          <!-- Dedicated Smart Search & Filter Bar -->
          <div class="toolbar smart items-bar no-print">
            <app-search-field [(value)]="itemSearch" placeholder="Search EN/AR name or item code · ابحث بالاسم أو الكود" />
            <div class="pills">
              <app-filter-select
                label="Category · الفئة"
                icon="category"
                [options]="categoryFilterOptions()"
                [value]="itemCategoryId() === null ? '' : '' + itemCategoryId()"
                (valueChange)="setItemCategory($event)"
              />
              <app-filter-select label="Quadrant · التصنيف" icon="grid_view" [options]="quadrantFilterOptions" [(value)]="itemQuadrant" />
              <app-filter-select label="ABC" icon="stacked_bar_chart" [options]="abcFilterOptions" [(value)]="itemAbc" />
              <button type="button" class="toggle-pill warn" [class.on]="highFoodCostOnly()" (click)="highFoodCostOnly.set(!highFoodCostOnly())">
                <mat-icon>trending_up</mat-icon> High cost ({{ ir.highFoodCostCount }})
              </button>
              <button type="button" class="toggle-pill" [class.on]="missingRecipeOnly()" (click)="missingRecipeOnly.set(!missingRecipeOnly())">
                <mat-icon>help_outline</mat-icon> Uncosted ({{ ir.uncostedItemsCount }})
              </button>
              <app-sort-control [options]="itemSorts" [(sort)]="itemSort" />
              @if (hasItemFilters()) {
                <button mat-button type="button" class="clear-btn" (click)="clearItemFilters()">Clear · مسح</button>
              }
            </div>
          </div>

          <!-- Menu Engineering Matrix Chart -->
          <app-sales-matrix-chart
            [items]="ir.items"
            [popularityThreshold]="ir.popularityThresholdPercent"
            [averageMargin]="ir.averageContributionMargin"
            [thresholdScope]="ir.thresholdScope"
            [categoryName]="ir.categoryName"
            [selectedQuadrant]="itemQuadrant()"
            (toggleQuadrant)="toggleQuadrant($event)"
          />

          <p class="shown-count muted">
            Showing {{ ir.filteredItemsCount }} of {{ ir.totalItemsCount }} items ({{ ir.costedItemsCount }} costed, {{ ir.uncostedItemsCount }} uncosted)
            · عرض {{ ir.filteredItemsCount }} من {{ ir.totalItemsCount }} صنف
          </p>

          <div class="table-wrap">
            <table class="grid dense items-table" aria-label="Menu items sales analysis">
              <thead>
                <tr>
                  <th>Item<span class="ar">الصنف</span></th>
                  <th class="num">Qty<span class="ar">الكمية</span></th>
                  <th class="num">Mix<span class="ar">النسبة</span></th>
                  <th class="num">Price<span class="ar">السعر</span></th>
                  <th class="num">Revenue<span class="ar">الإيراد</span></th>
                  <th class="num">Cost<span class="ar">التكلفة</span></th>
                  <th class="num">FC %<span class="ar">التكلفة٪</span></th>
                  <th class="num">Margin<span class="ar">الهامش</span></th>
                  <th class="num">Trend<span class="ar">النمو</span></th>
                  <th>ABC<span class="ar">فئة</span></th>
                  <th>Quadrant<span class="ar">هندسة المنيو</span></th>
                </tr>
              </thead>
              <tbody>
                @for (item of ir.items; track item.itemCode) {
                  <tr>
                    <td>
                      <div class="item-title">
                        <span class="code-chip">{{ item.itemCode }}</span>
                        <strong>{{ item.name }}</strong>
                      </div>
                      @if (item.nameAr) {
                        <div class="muted small" lang="ar" dir="rtl">{{ item.nameAr }}</div>
                      }
                      <div class="muted tiny">{{ item.category }}@if (item.categoryAr) { · {{ item.categoryAr }} }</div>
                    </td>
                    <td class="num">{{ item.qtySold | number: '1.0-0' }}</td>
                    <td class="num">{{ item.salesMixPercent | number: '1.1-1' }}%</td>
                    <td class="num">{{ item.unitMenuPrice | money }}</td>
                    <td class="num"><strong>{{ item.revenue | money }}</strong></td>
                    <td class="num">
                      @if (item.isUncosted) {
                        <span class="muted">—</span>
                      } @else {
                        <div>{{ item.totalFoodCost | money }}</div>
                        <small class="muted">{{ item.unitRecipeCost | money }}/ea</small>
                      }
                    </td>
                    <td class="num">
                      @if (item.foodCostPercent === null) {
                        <span class="muted">—</span>
                      } @else {
                        <span class="fc-pill" [class.high]="item.foodCostPercent > ir.foodCostTargetPercent">
                          {{ item.foodCostPercent | number: '1.1-1' }}%
                        </span>
                      }
                    </td>
                    <td class="num">
                      @if (item.totalContributionMargin === null) {
                        <span class="muted">—</span>
                      } @else {
                        <div><strong>{{ item.totalContributionMargin | money }}</strong></div>
                        <small class="muted">{{ item.unitMargin | money }}/ea</small>
                      }
                    </td>
                    <td class="num">
                      @if (item.trendPercent === null) {
                        <span class="muted">—</span>
                      } @else {
                        <span class="delta" [class.up]="item.trendPercent > 0" [class.down]="item.trendPercent < 0">
                          {{ formatDelta(item.trendPercent) }}
                        </span>
                      }
                    </td>
                    <td>
                      <span class="abc-badge" [class]="'abc-' + item.abcClass">{{ item.abcClass }}</span>
                    </td>
                    <td>
                      @if (item.isUncosted || !item.quadrant) {
                        <span class="quad-badge" [style.background]="qMeta.Uncosted.bg" [style.color]="qMeta.Uncosted.fg">
                          {{ qMeta.Uncosted.en }} · <span lang="ar">{{ qMeta.Uncosted.ar }}</span>
                        </span>
                        <div class="tiny muted">{{ !item.hasRecipe ? 'No recipe · بلا وصفة' : 'Missing prices · أسعار ناقصة' }}</div>
                      } @else {
                        <span class="quad-badge" [style.background]="qMeta[item.quadrant].bg" [style.color]="qMeta[item.quadrant].fg">
                          {{ qMeta[item.quadrant].en }} · <span lang="ar">{{ qMeta[item.quadrant].ar }}</span>
                        </span>
                      }
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td colspan="11" class="empty">
                      No items match your filters.
                      <span class="note-ar" lang="ar" dir="rtl">لا توجد أصناف تطابق معايير البحث.</span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }

      <!-- TAB 4: BRANCHES ANALYSIS -->
      @if (activeTab() === 'branches') {
        @if (branchesReport(); as br) {
          @if (!br.isMultiBranch && br.branches.length === 1) {
            <p class="single-branch-banner">
              <mat-icon>storefront</mat-icon>
              <span>
                Single-branch view: <strong>{{ br.branches[0].name }}</strong>
                @if (br.branches[0].nameAr) { <span class="inline-ar">{{ br.branches[0].nameAr }}</span> }
                — daily sales &amp; margin performance across the selected period.
              </span>
            </p>
          }

          <!-- Branch Comparison Cards -->
          <section class="branch-cards" aria-label="Branch performance summary">
            @for (b of br.branches; track b.branchId) {
              <article class="branch-card">
                <header>
                  <div>
                    <h3>{{ b.name }}@if (b.nameAr) { <span class="inline-ar">{{ b.nameAr }}</span> }</h3>
                    <small class="muted">{{ b.daysEntered }} active {{ b.daysEntered === 1 ? 'day' : 'days' }} · {{ b.qtySold | number: '1.0-0' }} sold</small>
                  </div>
                  <div class="b-badges">
                    @if (br.isMultiBranch) {
                      <span class="share-pill">{{ b.sharePercent | number: '1.1-1' }}% share</span>
                    }
                    @if (b.trendPercent !== null) {
                      <span class="delta" [class.up]="b.trendPercent > 0" [class.down]="b.trendPercent < 0">{{ formatDelta(b.trendPercent) }}</span>
                    }
                  </div>
                </header>
                <div class="b-metrics">
                  <div>
                    <span>Revenue · الإيراد</span>
                    <strong>{{ b.revenue | money }}</strong>
                  </div>
                  <div>
                    <span>Daily Avg · اليومي</span>
                    <strong>{{ b.dailyAverage | money }}</strong>
                  </div>
                  <div>
                    <span>Food Cost · التكلفة</span>
                    <strong [class.bad-text]="(b.foodCostPercent ?? 0) > br.foodCostTargetPercent">
                      {{ b.foodCostPercent === null ? '—' : (b.foodCostPercent | number: '1.1-1') + '%' }}
                    </strong>
                  </div>
                  <div>
                    <span>Margin · الهامش</span>
                    <strong>{{ b.contributionMargin | money }}</strong>
                  </div>
                </div>
                <footer class="b-tops">
                  <span><b>Top Category:</b> {{ b.topCategory ?? '—' }}</span>
                  <span><b>Top Item:</b> {{ b.topItem ?? '—' }}</span>
                </footer>
              </article>
            }
          </section>

          <!-- Daily Trend Chart -->
          <app-sales-branch-trend-chart [dates]="br.dates" [branches]="br.branches" [isMulti]="br.isMultiBranch" />

          <!-- Branch Comparison Table -->
          <div class="table-wrap">
            <table class="grid" aria-label="Branch sales comparison">
              <thead>
                <tr>
                  <th>Branch<span class="ar">الفرع</span></th>
                  <th class="num">Days<span class="ar">الأيام</span></th>
                  <th class="num">Qty<span class="ar">الكمية</span></th>
                  <th class="num">Revenue<span class="ar">الإيراد</span></th>
                  @if (br.isMultiBranch) {
                    <th class="num">Share<span class="ar">الحصة</span></th>
                  }
                  <th class="num">Daily avg<span class="ar">المتوسط</span></th>
                  <th class="num">Food cost<span class="ar">التكلفة</span></th>
                  <th class="num">Margin<span class="ar">الهامش</span></th>
                  <th>Top category &amp; item<span class="ar">الأعلى مبيعاً</span></th>
                </tr>
              </thead>
              <tbody>
                @for (b of br.branches; track b.branchId) {
                  <tr>
                    <td>
                      <strong>{{ b.name }}</strong>
                      @if (b.nameAr) {
                        <div class="muted small" lang="ar" dir="rtl">{{ b.nameAr }}</div>
                      }
                    </td>
                    <td class="num">{{ b.daysEntered }}</td>
                    <td class="num">{{ b.qtySold | number: '1.0-0' }}</td>
                    <td class="num"><strong>{{ b.revenue | money }}</strong></td>
                    @if (br.isMultiBranch) {
                      <td class="num">{{ b.sharePercent | number: '1.1-1' }}%</td>
                    }
                    <td class="num">{{ b.dailyAverage | money }}</td>
                    <td class="num">
                      <div>{{ b.foodCost | money }}</div>
                      @if (b.foodCostPercent !== null) {
                        <small class="fc-pill" [class.high]="b.foodCostPercent > br.foodCostTargetPercent">{{ b.foodCostPercent | number: '1.1-1' }}%</small>
                      }
                    </td>
                    <td class="num"><strong>{{ b.contributionMargin | money }}</strong></td>
                    <td>
                      <div class="small"><b>{{ b.topCategory ?? '—' }}</b></div>
                      <div class="muted tiny">{{ b.topItem ?? '—' }}</div>
                    </td>
                  </tr>
                } @empty {
                  <tr>
                    <td [attr.colspan]="br.isMultiBranch ? 9 : 8" class="empty">
                      No branch sales data in this period.
                      <span class="note-ar" lang="ar" dir="rtl">لا توجد مبيعات فروع في هذه الفترة.</span>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }

      <p class="note">
        Sales are for stock deduction, recipe food cost, and menu profitability analysis: each item sold deducts stock by its recipe,
        and analytics read revenue at menu prices excluding voided sales. Cash, card, tax, and register reconciliation remain in Financials → Takings.
        <span class="note-ar" lang="ar" dir="rtl">المبيعات مخصصة لخصم المخزون وحساب تكلفة الوصفات وتحليل ربحية المنيو: كل صنف مباع يخصم المخزون بوصفته، وتقرأ التحليلات المبيعات بأسعار المنيو مع استبعاد الفواتير الملغاة. أما الكاش والفيزا والضريبة ومطابقة الخزنة فتُسجل في توريد الإيراد بالماليات.</span>
      </p>
    }

    <!-- Slide-over Day Details Drawer -->
    <app-sales-day-drawer
      [receipt]="drawerReceipt()"
      [branchName]="drawerReceipt() ? branchNameOf(drawerReceipt()!.branchId) : null"
      [canVoid]="canChange"
      [voidPending]="drawerReceipt() ? !!approvals.pendingFor(drawerReceipt()!.id) : false"
      (close)="drawerReceiptId.set(null)"
      (voidSale)="voidSale($event)"
    />
  `,
  styleUrl: './costing.scss',
  styles: `
    /* Row 1: Executive Header */
    .hub-header {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: 12px 16px;
      margin-bottom: 12px;
    }
    .title-block {
      display: grid;
      gap: 3px;
      h1 {
        margin: 0;
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: 10px;
        font: var(--mat-sys-headline-medium);
        font-weight: 750;
        letter-spacing: -0.02em;
        color: #0f172a;
      }
      .title-ar {
        font-size: 0.72em;
        font-weight: 600;
        color: #64748b;
        direction: rtl;
        unicode-bidi: isolate;
      }
    }
    .compare-sub {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
      margin: 0;
      font-size: 12.5px;
      color: #475569;
      mat-icon { width: 15px; height: 15px; font-size: 15px; color: #6366f1; }
      strong { color: #1e293b; font-weight: 650; }
      .sep { opacity: 0.45; }
      .ar { direction: rtl; unicode-bidi: isolate; }
    }
    .header-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .primary-cta {
      background: linear-gradient(135deg, #4f46e5, #4338ca);
      color: #fff;
      box-shadow: 0 4px 12px rgb(79 70 229 / 22%);
    }

    /* Row 2: Elevated Smart Filter & Date Control Bar */
    .control-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px 14px;
      padding: 10px 14px;
      margin-bottom: 14px;
      border-radius: 16px;
      border: 1px solid #e2e8f0;
      background: #fff;
      box-shadow: 0 2px 8px -2px rgb(15 23 42 / 7%), 0 1px 2px rgb(15 23 42 / 4%);
    }
    .control-left,
    .control-right {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .bar-divider { width: 1px; height: 26px; background: #e2e8f0; }
    .quick-chips {
      display: inline-flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      padding: 3px;
      border-radius: 11px;
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
    }
    .qchip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: 0;
      background: transparent;
      color: #334155;
      font: var(--mat-sys-label-medium);
      font-weight: 650;
      padding: 6px 10px;
      border-radius: 8px;
      cursor: pointer;
      white-space: nowrap;
      transition: background-color 140ms, color 140ms, box-shadow 140ms;
      span { font-size: 11px; font-weight: 500; opacity: 0.72; }
      &:hover { color: #0f172a; background: rgb(255 255 255 / 65%); }
      &.on {
        background: #fff;
        color: #4338ca;
        box-shadow: 0 1px 3px rgb(15 23 42 / 12%);
        span { opacity: 0.9; }
      }
    }
    .branch-select {
      width: 220px;
      .branch-prefix { width: 18px; height: 18px; font-size: 18px; color: #4f46e5; margin-inline-end: 4px; }
    }
    .main-progress { margin-bottom: 10px; border-radius: 999px; }

    /* 5 Executive KPI Cards */
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
      gap: 10px;
      margin-bottom: 14px;
    }
    .kpi-card {
      display: grid;
      gap: 4px;
      padding: 15px 16px;
      border-radius: 16px;
      border: 1px solid #e2e8f0;
      background: #fff;
      box-shadow: 0 2px 8px -4px rgb(15 23 42 / 8%), 0 1px 2px rgb(15 23 42 / 4%);
      transition: border-color 140ms;
      &:hover { border-color: #cbd5e1; }
      &.primary { background: linear-gradient(135deg, #eef2ff, #fff 74%); border-color: #c7d2fe; }
      &.fc-healthy { border-color: #86efac; }
      &.fc-high { border-color: #fca5a5; strong { color: var(--mat-sys-error); } }
      strong {
        font: var(--mat-sys-headline-small);
        font-weight: 750;
        font-variant-numeric: tabular-nums;
        letter-spacing: -0.015em;
        color: #0f172a;
      }
    }
    .kpi-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 22px; }
    .kpi-label { font: var(--mat-sys-label-medium); font-weight: 650; color: #475569; }
    .kpi-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; font-size: 12px; }
    .empty-pill {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      background: #f1f5f9;
      border: 1px solid #e2e8f0;
      color: #475569;
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
    }
    .neutral-dash { color: #94a3b8; font-size: 13px; font-weight: 700; padding-inline: 4px; }
    .delta {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      background: #f1f5f9;
      color: #475569;
      &.up { background: #e6f4ea; color: #1e6b34; }
      &.down { background: #fde7e7; color: #b3261e; }
    }
    .void-pill, .health { padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 650; white-space: nowrap; }
    .void-pill, .health.bad { background: #fde7e7; color: #b3261e; }
    .health.ok { background: #e6f4ea; color: #1e6b34; }

    /* Uncosted warning docked cleanly above tabs */
    .alerts-dock { display: flex; justify-content: flex-end; margin-bottom: 10px; }
    .uncosted-alert {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 7px 14px;
      border-radius: 999px;
      border: 1px solid #f59e0b;
      background: #fffbeb;
      color: #92400e;
      font-size: 12.5px;
      font-weight: 650;
      cursor: pointer;
      &:hover { background: #fef3c7; }
      mat-icon { width: 17px; height: 17px; font-size: 17px; color: #d97706; }
      .sep { opacity: 0.45; margin-inline: 3px; }
      .alert-cta { padding: 1px 8px; border-radius: 999px; background: rgb(245 158 11 / 18%); color: #78350f; font-size: 11.5px; font-weight: 700; }
    }

    .tab-progress {
      margin-bottom: 10px;
    }

    /* Daily Log */
    tr.focused td {
      background: color-mix(in srgb, var(--mat-sys-primary) 10%, transparent);
    }
    tr.focused td:first-child {
      box-shadow: inset 3px 0 0 var(--mat-sys-primary);
    }
    tr.voided td {
      opacity: 0.6;
    }
    .item-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .item-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 8px;
      background: var(--app-slate-100, #f1f5f9);
      font-size: 12px;
      color: var(--app-slate-700, #334155);
      &.off {
        opacity: 0.6;
        text-decoration: line-through;
      }
    }
    .more-chip {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 8px;
      background: var(--app-indigo-50, #eef2ff);
      color: var(--app-indigo-700, #4338ca);
      font-size: 12px;
      font-weight: 600;
    }
    .branch-badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--app-slate-100, #f1f5f9);
      font-size: 12px;
      font-weight: 600;
    }

    /* Categories Tab */
    .charts-two {
      display: grid;
      grid-template-columns: minmax(260px, 340px) minmax(0, 1fr);
      gap: 14px;
      margin-bottom: 14px;
      align-items: start;
    }
    .mini-warn {
      display: inline-block;
      margin-top: 2px;
      padding: 1px 6px;
      border-radius: 6px;
      background: #fff3d6;
      color: #8a5300;
      font-size: 10.5px;
      font-weight: 600;
    }
    .fc-pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: #e6f4ea;
      color: #1e6b34;
      &.high {
        background: #fde7e7;
        color: #b3261e;
      }
    }

    /* Items Tab: Smart Insights & Filters */
    .insights-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 10px;
      margin-bottom: 14px;
    }
    .insight {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 12px 14px;
      border-radius: 14px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: #fff;
      .ins-icon {
        display: grid;
        place-items: center;
        width: 34px;
        height: 34px;
        border-radius: 10px;
        flex: none;
      }
      &.ok .ins-icon {
        background: #e6f4ea;
        color: #1e6b34;
      }
      &.info .ins-icon {
        background: #eef2ff;
        color: #4338ca;
      }
      &.warn .ins-icon {
        background: #fff3d6;
        color: #8a5300;
      }
      .ins-body {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .ins-label {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.02em;
        color: var(--app-slate-500, #64748b);
      }
      strong {
        font-size: 14px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      small {
        font-size: 12px;
        color: var(--app-slate-600, #475569);
      }
    }
    .items-bar {
      margin-bottom: 12px;
    }
    .toggle-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      height: 36px;
      padding: 0 11px;
      border-radius: 999px;
      border: 1px solid var(--app-line-strong, #cbd5e1);
      background: #fff;
      color: var(--app-slate-700, #334155);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      mat-icon {
        width: 16px;
        height: 16px;
        font-size: 16px;
      }
      &.on {
        background: var(--app-indigo-50, #eef2ff);
        border-color: var(--app-indigo-500, #6366f1);
        color: var(--app-indigo-700, #4338ca);
      }
      &.warn.on {
        background: #fde7e7;
        border-color: #dc2626;
        color: #b3261e;
      }
    }
    .item-title {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .code-chip {
      padding: 1px 6px;
      border-radius: 6px;
      background: var(--app-slate-100, #f1f5f9);
      color: var(--app-slate-600, #475569);
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .abc-badge {
      display: inline-grid;
      place-items: center;
      width: 24px;
      height: 24px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 700;
      &.abc-A {
        background: #eef2ff;
        color: #4338ca;
      }
      &.abc-B {
        background: #e0f4f3;
        color: #0b6b66;
      }
      &.abc-C {
        background: #f1f5f9;
        color: #475569;
      }
    }
    .quad-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 650;
      white-space: nowrap;
    }

    /* Branches Tab */
    .single-branch-banner {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0 0 12px;
      padding: 10px 14px;
      border-radius: 12px;
      background: var(--app-indigo-50, #eef2ff);
      color: var(--app-indigo-900, #312e81);
      font-size: 13px;
    }
    .branch-cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
      gap: 12px;
      margin-bottom: 14px;
    }
    .branch-card {
      display: grid;
      gap: 12px;
      padding: 14px 16px;
      border-radius: 16px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: #fff;
      box-shadow: var(--app-card-shadow);
      header {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
        h3 {
          margin: 0 0 2px;
          font: var(--mat-sys-title-small);
          font-weight: 650;
        }
      }
      .b-badges {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        justify-content: flex-end;
      }
      .share-pill {
        padding: 2px 8px;
        border-radius: 999px;
        background: var(--app-indigo-50, #eef2ff);
        color: var(--app-indigo-700, #4338ca);
        font-size: 11px;
        font-weight: 700;
      }
      .b-metrics {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 10px;
        span {
          display: block;
          font-size: 11px;
          color: var(--app-slate-500, #64748b);
        }
        strong {
          font-size: 15px;
          font-variant-numeric: tabular-nums;
        }
        .bad-text {
          color: var(--mat-sys-error);
        }
      }
      .b-tops {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 14px;
        padding-top: 8px;
        border-top: 1px solid var(--app-line, #e2e8f0);
        font-size: 12px;
        color: var(--app-slate-600, #475569);
      }
    }

    .small {
      font-size: 0.85em;
    }
    .tiny {
      font-size: 11px;
    }
    .nowrap {
      white-space: nowrap;
    }

    @media (max-width: 1119.98px) {
      .bar-divider,
      .quick-chips {
        display: none;
      }
    }
    @media (max-width: 959.98px) {
      .charts-two {
        grid-template-columns: 1fr;
      }
    }
    @media (max-width: 599.98px) {
      .control-right,
      .branch-select {
        width: 100%;
      }
    }
  `,
})
export class SalesPage {
  private readonly company = inject(Company);
  private readonly api = inject(MenuSalesApi);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  private readonly businessDay = inject(BusinessDay);
  protected readonly approvals = inject(Approvals);
  protected readonly canChange = inject(AuthService).can(Permissions.InventoryManage);
  protected readonly previewLinesCount = previewLinesCount;
  protected readonly qMeta = quadrantMeta;
  protected readonly itemSorts = itemSorts;

  // Deep-link inputs from stock card: open the day and show its receipt in the drawer.
  readonly day = input<string | undefined>(undefined);
  readonly receipt = input<string | undefined>(undefined);

  // Core toolbar & tab state (persisted via bindViewState).
  protected readonly today = signal('');
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly branchId = signal('');
  protected readonly activeTab = signal<SalesTab>('daily');

  // Items Analysis filter state (persisted via bindViewState).
  protected readonly itemSearch = signal('');
  private readonly settledItemSearch = debounced(this.itemSearch, 250);
  protected readonly itemCategoryId = signal<number | null>(null);
  protected readonly itemQuadrant = signal('');
  protected readonly itemAbc = signal('');
  protected readonly highFoodCostOnly = signal(false);
  protected readonly missingRecipeOnly = signal(false);
  protected readonly itemSort = signal<SortState<ItemSortKey>>({ key: 'revenue', direction: -1 });

  // Data signals.
  protected readonly report = signal<SalesReport | null>(null);
  protected readonly overview = signal<SalesOverviewAnalytics | null>(null);
  protected readonly categoriesReport = signal<CategorySalesAnalytics | null>(null);
  protected readonly itemsReport = signal<ItemSalesAnalytics | null>(null);
  protected readonly branchesReport = signal<BranchSalesAnalytics | null>(null);
  protected readonly loading = signal(true);
  protected readonly tabLoading = signal(false);
  protected readonly error = signal<string | null>(null);

  // Slide-over drawer for Daily Log.
  protected readonly drawerReceiptId = signal<string | null>(null);
  protected readonly drawerReceipt = computed<SalesReceipt | null>(
    () => (this.report()?.receipts ?? []).find((r) => r.id === this.drawerReceiptId()) ?? null,
  );

  // KPIs fall back gracefully to report() totals if analytics endpoint isn't mocked in legacy tests.
  protected readonly kpiActiveDays = computed(
    () => this.overview()?.activeDays ?? new Set((this.report()?.receipts ?? []).filter((r) => !r.voidedAtUtc).map((r) => r.businessDate)).size,
  );
  protected readonly kpiItemsSold = computed(() => this.overview()?.totalItemsSold ?? this.report()?.totals.items ?? 0);
  protected readonly kpiTotalSales = computed(() => this.overview()?.totalSales ?? this.report()?.totals.subtotal ?? 0);
  protected readonly kpiDailyAverage = computed(() => {
    const ov = this.overview();
    if (ov) return ov.dailyAverage;
    const days = this.kpiActiveDays();
    return days > 0 ? this.kpiTotalSales() / days : 0;
  });

  protected readonly foodCostHealth = computed<'healthy' | 'high' | 'none'>(() => {
    const ov = this.overview();
    if (!ov || ov.foodCostPercent === null) return 'none';
    return ov.foodCostPercent <= ov.foodCostTargetPercent ? 'healthy' : 'high';
  });

  // Suppress alarming red -100% deltas when the chosen period has no sales entered yet (e.g., Today).
  protected readonly isEmptyPeriod = computed(
    () => !this.loading() && this.kpiTotalSales() <= 0 && this.kpiItemsSold() <= 0,
  );

  // Live bilingual comparison window subtitle (e.g., "20 Nov – 26 Nov · ٢٠ نوفمبر – ٢٦ نوفمبر").
  protected readonly comparisonLabel = computed<{ en: string; ar: string } | null>(() => {
    const ov = this.overview();
    const prevFrom = ov?.previousFrom ?? computeComparisonRange(this.from(), this.to())?.from;
    const prevTo = ov?.previousTo ?? computeComparisonRange(this.from(), this.to())?.to;
    if (!prevFrom || !prevTo) return null;
    return {
      en: formatHumanRange(prevFrom, prevTo, false),
      ar: formatArabicRange(prevFrom, prevTo, false),
    };
  });

  // Live counters displayed inside the 4 section tabs once their data is loaded.
  protected readonly dailyTabCount = computed<number | null>(() =>
    this.report() || this.overview() ? this.kpiActiveDays() : null,
  );
  protected readonly categoriesTabCount = computed<number | null>(() =>
    this.categoriesReport() ? this.categoriesReport()!.categories.length : null,
  );
  protected readonly itemsTabCount = computed<number | null>(() =>
    this.itemsReport() ? this.itemsReport()!.totalItemsCount : null,
  );
  protected readonly branchesTabCount = computed<number | null>(() => {
    if (this.branchesReport()) return this.branchesReport()!.branches.length;
    const scope = this.overview()?.branchScope;
    return scope ? scope.branches.length : null;
  });

  protected readonly activePreset = computed<DatePreset | null>(() => {
    const t = this.today();
    const f = this.from();
    const to = this.to();
    if (!t || !f || !to || to !== t) return null;
    if (f === t) return 'today';
    if (f === shiftIso(t, -6)) return '7d';
    if (f === shiftIso(t, -29)) return '30d';
    if (f === firstOfMonthIso(t)) return 'month';
    return null;
  });

  protected readonly showBranchColumn = computed(() => {
    const scope = this.overview()?.branchScope;
    return !!scope?.isMultiBranch && !this.branchId() && (scope.branches.length > 1);
  });

  protected readonly categorySlices = computed<PieSlice[]>(() =>
    (this.categoriesReport()?.categories ?? []).map((c) => ({
      key: `${c.categoryId}-${c.name}`,
      en: c.name,
      ar: c.nameAr,
      amount: c.revenue,
    })),
  );

  protected readonly categoryFilterOptions = computed<FilterOption[]>(() => {
    const cats = this.categoriesReport()?.categories ?? [];
    const seen = new Map<number, { name: string; nameAr: string | null }>();
    for (const c of cats) {
      if (c.categoryId > 0) seen.set(c.categoryId, { name: c.name, nameAr: c.nameAr });
    }
    for (const item of this.itemsReport()?.items ?? []) {
      if (item.categoryId > 0 && !seen.has(item.categoryId)) {
        seen.set(item.categoryId, { name: item.category, nameAr: item.categoryAr });
      }
    }
    return [
      { value: '', label: 'All categories · كل الفئات' },
      ...[...seen.entries()].map(([id, c]) => ({ value: `${id}`, label: c.nameAr ? `${c.name} · ${c.nameAr}` : c.name })),
    ];
  });

  protected readonly quadrantFilterOptions: FilterOption[] = [
    { value: '', label: 'All · الكل' },
    { value: 'Star', label: 'Star · نجم' },
    { value: 'Plowhorse', label: 'Plowhorse · حصان عمل' },
    { value: 'Puzzle', label: 'Puzzle · لغز' },
    { value: 'Dog', label: 'Dog · ضعيف' },
    { value: 'Uncosted', label: 'Uncosted · بدون تكلفة' },
  ];

  protected readonly abcFilterOptions: FilterOption[] = [
    { value: '', label: 'All · الكل' },
    { value: 'A', label: 'Class A (Top 80%)' },
    { value: 'B', label: 'Class B (Next 15%)' },
    { value: 'C', label: 'Class C (Last 5%)' },
  ];

  protected readonly hasItemFilters = computed(
    () =>
      !!this.itemSearch().trim() ||
      this.itemCategoryId() !== null ||
      !!this.itemQuadrant() ||
      !!this.itemAbc() ||
      this.highFoodCostOnly() ||
      this.missingRecipeOnly(),
  );

  protected readonly canExport = computed(() => {
    switch (this.activeTab()) {
      case 'daily':
        return (this.report()?.receipts.length ?? 0) > 0;
      case 'categories':
        return (this.categoriesReport()?.categories.length ?? 0) > 0;
      case 'items':
        return (this.itemsReport()?.items.length ?? 0) > 0;
      case 'branches':
        return (this.branchesReport()?.branches.length ?? 0) > 0;
    }
  });

  private readonly reloadTick = signal(0);
  private ready = false;
  private itemRequestSeq = 0;

  constructor() {
    bindViewState({
      query: {
        from: strParam(this.from),
        to: strParam(this.to),
        tab: enumParam(this.activeTab, 'daily', ['daily', 'categories', 'items', 'branches']),
        branch: strParam(this.branchId),
        cat: nullableNumParam(this.itemCategoryId),
        q: strParam(this.itemSearch),
        quad: strParam(this.itemQuadrant),
        abc: strParam(this.itemAbc),
        highFc: boolParam(this.highFoodCostOnly),
        missing: boolParam(this.missingRecipeOnly),
        sort: sortParam(this.itemSort, { key: 'revenue', direction: -1 }),
      },
      loading: () => this.loading(),
    });

    // Reload Items Analysis whenever any item filter/sort/period changes while on the Items tab.
    effect(() => {
      this.reloadTick();
      const tab = this.activeTab();
      const from = this.from();
      const to = this.to();
      const branch = this.branchId();
      const cat = this.itemCategoryId();
      const search = this.settledItemSearch();
      const quad = this.itemQuadrant();
      const abc = this.itemAbc();
      const highFc = this.highFoodCostOnly();
      const missing = this.missingRecipeOnly();
      const sort = this.itemSort();
      if (!this.ready || tab !== 'items' || !from || !to) return;
      untracked(() => void this.loadItems(from, to, branch || null, cat, search, quad, abc, highFc, missing, sort));
    });

    void this.init();
    void this.approvals.refresh();
  }

  private async init(): Promise<void> {
    const today = await this.businessDay.today();
    this.today.set(today);
    const day = this.day();
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
      this.from.set(day);
      this.to.set(day);
      this.activeTab.set('daily');
      const receipt = this.receipt();
      if (receipt) {
        this.drawerReceiptId.set(receipt);
      }
      this.ready = true;
      await this.loadAll();
      if (receipt) {
        setTimeout(() => document.getElementById(`sale-${receipt}`)?.scrollIntoView({ block: 'center' }));
      }
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(this.from()) || !/^\d{4}-\d{2}-\d{2}$/.test(this.to())) {
      this.to.set(today);
      this.from.set(shiftIso(today, -6));
    }
    this.ready = true;
    await this.loadAll();
  }

  protected pick(from: string, to: string): void {
    if (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to) {
      this.from.set(from);
      this.to.set(to);
      void this.loadAll();
    }
  }

  protected applyPreset(preset: DatePreset): void {
    const t = this.today();
    if (!t) return;
    const start = preset === 'today' ? t : preset === '7d' ? shiftIso(t, -6) : preset === '30d' ? shiftIso(t, -29) : firstOfMonthIso(t);
    this.pick(start, t);
  }

  protected selectBranch(branchId: string): void {
    this.branchId.set(branchId ?? '');
    void this.loadAll();
  }

  protected selectTab(tab: SalesTab): void {
    if (this.activeTab() === tab) return;
    this.activeTab.set(tab);
    void this.loadTab(tab);
  }

  protected drillIntoCategory(category: CategorySalesRow): void {
    this.itemCategoryId.set(category.categoryId > 0 ? category.categoryId : null);
    this.itemQuadrant.set('');
    this.itemAbc.set('');
    this.highFoodCostOnly.set(false);
    this.missingRecipeOnly.set(false);
    this.activeTab.set('items');
  }

  protected openMissingRecipes(): void {
    this.clearItemFilters();
    this.missingRecipeOnly.set(true);
    this.activeTab.set('items');
    void this.loadTab('items');
  }

  protected setItemCategory(value: string): void {
    const parsed = value ? Number(value) : null;
    this.itemCategoryId.set(parsed && Number.isFinite(parsed) ? parsed : null);
  }

  protected toggleQuadrant(q: SalesQuadrant): void {
    this.itemQuadrant.set(this.itemQuadrant() === q ? '' : q);
  }

  protected clearItemFilters(): void {
    this.itemSearch.set('');
    this.itemCategoryId.set(null);
    this.itemQuadrant.set('');
    this.itemAbc.set('');
    this.highFoodCostOnly.set(false);
    this.missingRecipeOnly.set(false);
  }

  protected openDrawer(sale: SalesReceipt): void {
    this.drawerReceiptId.set(sale.id);
  }

  protected quantityOf(sale: SalesReceipt): number {
    return sale.lines.filter((l) => l.onBill).reduce((sum, l) => sum + l.quantity, 0);
  }

  protected branchNameOf(branchId?: string): string | null {
    if (!branchId) return null;
    const found = this.overview()?.branchScope?.branches.find((b) => b.id === branchId);
    return found ? found.name : null;
  }

  protected formatDelta(value: number): string {
    const sign = value > 0 ? '+' : '';
    return `${sign}${value.toFixed(1)}%`;
  }

  protected async enterDay(): Promise<void> {
    const menu = await firstValueFrom(this.api.menu());
    if (!menu.items.some((i) => !i.isDeleted)) {
      this.notify.error(null, 'The menu has no items yet: add them on Menu, or put recipes on it from Recipes. · أضف أصنافًا للمنيو أولًا.');
      return;
    }
    const sale = await firstValueFrom(
      this.dialog
        .open<DailySalesDialog, DailySalesDialogData, SalesReceipt>(DailySalesDialog, {
          data: { menu, today: await this.businessDay.today() },
          width: '760px',
          maxWidth: '96vw',
          disableClose: true,
        })
        .afterClosed(),
    );
    if (sale) {
      this.notify.info(
        `Sales of ${sale.businessDate} saved: ${this.quantityOf(sale)} sold, ${this.company.money(sale.subtotal)} at menu prices, their stock taken.`,
      );
      await this.loadAll();
    }
  }

  protected async importDay(): Promise<void> {
    const imported = await firstValueFrom(
      this.dialog
        .open<DailySalesImportDialog, { today: string }, boolean>(DailySalesImportDialog, {
          data: { today: await this.businessDay.today() },
          width: '640px',
          maxWidth: '96vw',
        })
        .afterClosed(),
    );
    if (imported) {
      await this.loadAll();
    }
  }

  protected async voidSale(sale: SalesReceipt): Promise<void> {
    const what = sale.source === 'DailySummary' || !sale.reference ? `the sales of ${sale.businessDate}` : `sale ${sale.reference}`;
    if ((await this.approvals.delete('Sale', sale.id, what)) === 'Applied') {
      if (this.drawerReceiptId() === sale.id) {
        this.drawerReceiptId.set(null);
      }
      await this.loadAll();
    }
  }

  protected exportCsv(): void {
    const tab = this.activeTab();
    const lines: string[][] = [];
    if (tab === 'daily' && this.report()) {
      lines.push(['Business Date', 'Source', 'Entered By', 'Status', 'Quantity', 'Subtotal (Menu Prices)']);
      for (const s of this.report()!.receipts) {
        lines.push([
          s.businessDate,
          s.source,
          s.enteredBy,
          s.voidedAtUtc ? 'Voided' : 'Active',
          String(this.quantityOf(s)),
          s.subtotal.toFixed(2),
        ]);
      }
    } else if (tab === 'categories' && this.categoriesReport()) {
      lines.push(['Category', 'Category (AR)', 'Active Items', 'Qty Sold', 'Revenue', 'Sales Mix %', 'Food Cost', 'Food Cost %', 'Contribution Margin', 'Trend %']);
      for (const c of this.categoriesReport()!.categories) {
        lines.push([
          c.name, c.nameAr ?? '', String(c.activeItemsCount), String(c.qtySold), c.revenue.toFixed(2),
          c.salesMixPercent.toFixed(1), c.foodCost.toFixed(2), c.foodCostPercent?.toFixed(1) ?? '',
          c.contributionMargin.toFixed(2), c.trendPercent?.toFixed(1) ?? '',
        ]);
      }
    } else if (tab === 'items' && this.itemsReport()) {
      lines.push(['Code', 'Item', 'Item (AR)', 'Category', 'Qty Sold', 'Sales Mix %', 'Unit Price', 'Revenue', 'Unit Cost', 'Total Cost', 'Food Cost %', 'Unit Margin', 'Total Margin', 'Trend %', 'ABC', 'Quadrant']);
      for (const i of this.itemsReport()!.items) {
        lines.push([
          i.itemCode, i.name, i.nameAr ?? '', i.category, String(i.qtySold), i.salesMixPercent.toFixed(1),
          i.unitMenuPrice.toFixed(2), i.revenue.toFixed(2), i.unitRecipeCost?.toFixed(2) ?? '', i.totalFoodCost?.toFixed(2) ?? '',
          i.foodCostPercent?.toFixed(1) ?? '', i.unitMargin?.toFixed(2) ?? '', i.totalContributionMargin?.toFixed(2) ?? '',
          i.trendPercent?.toFixed(1) ?? '', i.abcClass, i.quadrant ?? 'Uncosted',
        ]);
      }
    } else if (tab === 'branches' && this.branchesReport()) {
      lines.push(['Branch', 'Branch (AR)', 'Active Days', 'Qty Sold', 'Revenue', 'Share %', 'Daily Average', 'Food Cost', 'Food Cost %', 'Contribution Margin', 'Top Category', 'Top Item']);
      for (const b of this.branchesReport()!.branches) {
        lines.push([
          b.name, b.nameAr ?? '', String(b.daysEntered), String(b.qtySold), b.revenue.toFixed(2),
          b.sharePercent.toFixed(1), b.dailyAverage.toFixed(2), b.foodCost.toFixed(2),
          b.foodCostPercent?.toFixed(1) ?? '', b.contributionMargin.toFixed(2), b.topCategory ?? '', b.topItem ?? '',
        ]);
      }
    }
    if (lines.length <= 1) return;
    const csv = '\uFEFF' + lines.map((row) => row.map(csvCell).join(',')).join('\r\n');
    saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `sales-${tab}-${this.from()}-to-${this.to()}.csv`);
  }

  private async loadAll(): Promise<void> {
    const from = this.from();
    const to = this.to();
    if (!from || !to) return;
    this.loading.set(true);
    this.error.set(null);
    const branch = this.branchId() || null;

    try {
      const ovCall = typeof this.api.salesOverview === 'function'
        ? firstValueFrom(this.api.salesOverview(from, to, { branchId: branch })).catch(() => null)
        : Promise.resolve(null);

      const salesCall = firstValueFrom(
        this.api.sales(from, to, branch ? { branchId: branch } : { allBranches: true }),
      );

      const [ov, salesReport] = await Promise.all([ovCall, salesCall]);
      this.overview.set(ov);
      this.report.set(salesReport);
      // Clear cached secondary tabs so they refresh for the new period/branch.
      this.categoriesReport.set(null);
      this.itemsReport.set(null);
      this.branchesReport.set(null);
      if (this.activeTab() === 'items') {
        this.reloadTick.update((n) => n + 1);
      }
      await this.loadTab(this.activeTab());
    } catch (error) {
      this.error.set(errorMessage(error, 'The sales could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
  }

  private async loadTab(tab: SalesTab): Promise<void> {
    const from = this.from();
    const to = this.to();
    const branch = this.branchId() || null;
    if (!from || !to) return;

    if (tab === 'daily') return;

    if (tab === 'categories' && typeof this.api.salesCategories === 'function') {
      if (this.categoriesReport()) return;
      this.tabLoading.set(true);
      try {
        this.categoriesReport.set(await firstValueFrom(this.api.salesCategories(from, to, { branchId: branch })));
      } catch (error) {
        this.notify.error(error, 'Category analytics could not be loaded.');
      } finally {
        this.tabLoading.set(false);
      }
    } else if (tab === 'items') {
      // Load categories in background for the category dropdown if not loaded yet.
      // Item rows themselves are loaded reactively by the effect() above.
      if (!this.categoriesReport() && typeof this.api.salesCategories === 'function') {
        void firstValueFrom(this.api.salesCategories(from, to, { branchId: branch }))
          .then((cr) => this.categoriesReport.set(cr))
          .catch(() => undefined);
      }
    } else if (tab === 'branches' && typeof this.api.salesBranches === 'function') {
      if (this.branchesReport()) return;
      this.tabLoading.set(true);
      try {
        this.branchesReport.set(await firstValueFrom(this.api.salesBranches(from, to, { branchId: branch })));
      } catch (error) {
        this.notify.error(error, 'Branch analytics could not be loaded.');
      } finally {
        this.tabLoading.set(false);
      }
    }
  }

  private async loadItems(
    from: string,
    to: string,
    branchId: string | null,
    categoryId: number | null,
    search: string,
    quadrant: string,
    abcClass: string,
    highFoodCostOnly: boolean,
    missingRecipeOnly: boolean,
    sort: SortState<ItemSortKey>,
  ): Promise<void> {
    if (typeof this.api.salesItems !== 'function') return;
    const seq = ++this.itemRequestSeq;
    this.tabLoading.set(true);
    try {
      const result = await firstValueFrom(
        this.api.salesItems(from, to, {
          branchId,
          categoryId,
          search,
          quadrant: quadrant || undefined,
          abcClass: abcClass || undefined,
          highFoodCostOnly,
          missingRecipeOnly,
          sort: sort.key,
          descending: sort.direction === -1,
        }),
      );
      if (seq === this.itemRequestSeq) {
        this.itemsReport.set(result);
      }
    } catch (error) {
      if (seq === this.itemRequestSeq) {
        this.notify.error(error, 'Item analytics could not be loaded.');
      }
    } finally {
      if (seq === this.itemRequestSeq) {
        this.tabLoading.set(false);
      }
    }
  }
}
