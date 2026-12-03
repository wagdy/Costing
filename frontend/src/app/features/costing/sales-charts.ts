import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, input, output, signal } from '@angular/core';
import { BranchSalesRow, CategorySalesRow, ItemSalesRow, SalesQuadrant } from '../../core/costing/menu-sales.api';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { pieColors } from './spending-pie';

export const quadrantMeta: Record<
  SalesQuadrant | 'Uncosted',
  { en: string; ar: string; color: string; bg: string; fg: string }
> = {
  Star: { en: 'Star', ar: 'نجم', color: '#16a34a', bg: '#e6f4ea', fg: '#1e6b34' },
  Plowhorse: { en: 'Plowhorse', ar: 'حصان عمل', color: '#2563eb', bg: '#eef2ff', fg: '#4338ca' },
  Puzzle: { en: 'Puzzle', ar: 'لغز', color: '#d97706', bg: '#fff3d6', fg: '#8a5300' },
  Dog: { en: 'Dog', ar: 'ضعيف', color: '#dc2626', bg: '#fde7e7', fg: '#b3261e' },
  Uncosted: { en: 'Uncosted', ar: 'بدون تكلفة', color: '#64748b', bg: '#f1f5f9', fg: '#475569' },
};

// ---- 1. Categories: Revenue vs Contribution Margin grouped horizontal bar chart ----
@Component({
  selector: 'app-sales-category-bar-chart',
  imports: [DecimalPipe, MoneyPipe],
  template: `
    <div class="chart-card">
      <header class="chart-head">
        <div>
          <h3>Revenue vs. Margin <span class="inline-ar">الإيراد مقابل الهامش</span></h3>
          <small class="muted">Click any category bar to inspect its items · اضغط على أي فئة لعرض أصنافها</small>
        </div>
        <div class="chart-legend" aria-hidden="true">
          <span><i class="swatch rev"></i>Revenue · الإيراد</span>
          <span><i class="swatch margin"></i>Margin · الهامش</span>
        </div>
      </header>
      @if (bars().length) {
        <div class="svg-host" (mouseleave)="hovered.set(null)">
          <svg [attr.viewBox]="'0 0 560 ' + svgHeight()" role="img" aria-label="Category revenue and margin comparison">
            @for (b of bars(); track b.row.name; let i = $index) {
              <g
                class="bar-row"
                [class.dim]="hovered() !== null && hovered() !== i"
                (mouseenter)="hovered.set(i)"
                (click)="pickCategory.emit(b.row)"
              >
                <rect x="0" [attr.y]="b.y - 4" width="560" height="36" rx="6" class="row-hit" />
                <text x="8" [attr.y]="b.y + 12" class="row-label">{{ b.shortLabel }}</text>
                <text x="8" [attr.y]="b.y + 25" class="row-sub">{{ b.row.qtySold }} sold · {{ b.row.salesMixPercent | number: '1.0-1' }}%</text>
                <rect x="150" [attr.y]="b.y + 2" [attr.width]="b.revWidth" height="10" rx="5" class="bar-rev" />
                <rect x="150" [attr.y]="b.y + 15" [attr.width]="b.marginWidth" height="10" rx="5" class="bar-margin" />
                <text [attr.x]="156 + b.revWidth" [attr.y]="b.y + 11" class="bar-val">{{ b.row.revenue | money: 0 }}</text>
                <text [attr.x]="156 + b.marginWidth" [attr.y]="b.y + 24" class="bar-val muted-val">{{ b.row.contributionMargin | money: 0 }}</text>
              </g>
            }
          </svg>
          @if (hoveredRow(); as h) {
            <div class="chart-tip" role="tooltip" [style.top.px]="h.tipY">
              <strong>{{ h.row.name }}@if (h.row.nameAr) { <span class="inline-ar">{{ h.row.nameAr }}</span> }</strong>
              <div class="tip-grid">
                <span>Qty · الكمية</span><b>{{ h.row.qtySold }}</b>
                <span>Revenue · الإيراد</span><b>{{ h.row.revenue | money }}</b>
                <span>Margin · الهامش</span><b>{{ h.row.contributionMargin | money }}</b>
                <span>Food cost · التكلفة</span><b>{{ h.row.foodCostPercent === null ? '—' : (h.row.foodCostPercent | number: '1.1-1') + '%' }}</b>
              </div>
            </div>
          }
        </div>
      } @else {
        <p class="empty-chart">No category data in this period · لا توجد بيانات للفئات.</p>
      }
    </div>
  `,
  styles: `
    .chart-card {
      padding: 16px 18px;
      border-radius: 16px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: var(--mat-sys-surface-container-lowest, #fff);
      box-shadow: 0 2px 8px -4px rgb(15 23 42 / 8%), 0 1px 2px rgb(15 23 42 / 4%);
    }
    .chart-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px 12px;
      margin-bottom: 12px;
      h3 {
        margin: 0;
        font: var(--mat-sys-title-small);
        font-weight: 700;
        color: var(--app-slate-900, #0f172a);
      }
      small {
        font-size: 12px;
        color: var(--mat-sys-on-surface-variant);
      }
    }
    .chart-legend {
      display: flex;
      gap: 12px;
      font-size: 12px;
      color: var(--mat-sys-on-surface-variant);
      span {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .swatch {
        width: 10px;
        height: 10px;
        border-radius: 3px;
        display: inline-block;
      }
      .swatch.rev {
        background: #4f46e5;
      }
      .swatch.margin {
        background: #14b8a6;
      }
    }
    .svg-host {
      position: relative;
      width: 100%;
    }
    svg {
      display: block;
      width: 100%;
      height: auto;
    }
    .bar-row {
      cursor: pointer;
      transition: opacity 140ms ease;
      &.dim {
        opacity: 0.45;
      }
      &:hover .row-hit {
        fill: var(--app-slate-50, #f8fafc);
      }
    }
    .row-hit {
      fill: transparent;
      transition: fill 120ms ease;
    }
    .row-label {
      font-size: 12px;
      font-weight: 600;
      fill: var(--app-slate-900, #0f172a);
    }
    .row-sub {
      font-size: 10.5px;
      fill: var(--app-slate-500, #64748b);
    }
    .bar-rev {
      fill: #4f46e5;
    }
    .bar-margin {
      fill: #14b8a6;
    }
    .bar-val {
      font-size: 10.5px;
      font-weight: 600;
      fill: var(--app-slate-700, #334155);
      font-variant-numeric: tabular-nums;
    }
    .muted-val {
      fill: var(--app-slate-500, #64748b);
      font-weight: 500;
    }
    .chart-tip {
      position: absolute;
      inset-inline-end: 12px;
      z-index: 5;
      min-width: 210px;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--app-slate-200, #e2e8f0);
      background: #fff;
      box-shadow: 0 12px 28px -8px rgb(15 23 42 / 24%);
      font-size: 12px;
      pointer-events: none;
    }
    .tip-grid {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 3px 12px;
      margin-top: 6px;
      span {
        color: var(--app-slate-500, #64748b);
      }
      b {
        font-variant-numeric: tabular-nums;
      }
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      margin-inline-start: 6px;
    }
    .empty-chart {
      margin: 16px 0 6px;
      color: var(--mat-sys-on-surface-variant);
      font-size: 13px;
    }
  `,
})
export class SalesCategoryBarChart {
  readonly categories = input.required<readonly CategorySalesRow[]>();
  readonly pickCategory = output<CategorySalesRow>();

  protected readonly hovered = signal<number | null>(null);

  protected readonly bars = computed(() => {
    const top = this.categories().slice(0, 8);
    const maxVal = Math.max(1, ...top.map((c) => Math.max(c.revenue, c.contributionMargin)));
    const maxBarWidth = 310;
    return top.map((row, idx) => ({
      row,
      y: 8 + idx * 42,
      shortLabel: row.name.length > 20 ? `${row.name.slice(0, 19)}…` : row.name,
      revWidth: Math.max(4, Math.round((row.revenue / maxVal) * maxBarWidth)),
      marginWidth: Math.max(2, Math.round((Math.max(0, row.contributionMargin) / maxVal) * maxBarWidth)),
    }));
  });

  protected readonly svgHeight = computed(() => Math.max(64, this.bars().length * 42 + 12));

  protected readonly hoveredRow = computed(() => {
    const idx = this.hovered();
    if (idx === null) return null;
    const bar = this.bars()[idx];
    if (!bar) return null;
    return { row: bar.row, tipY: Math.max(4, bar.y - 6) };
  });
}

// ---- 2. Items: Menu Engineering Matrix Scatter/Quadrant Chart ----
@Component({
  selector: 'app-sales-matrix-chart',
  imports: [DecimalPipe, MoneyPipe],
  template: `
    <div class="chart-card">
      <header class="chart-head">
        <div>
          <h3>
            Menu Engineering Matrix <span class="inline-ar">مصفوفة هندسة المنيو</span>
            <span class="scope-pill">
              {{ thresholdScope() === 'Category' ? ('Category avg · متوسط الفئة' + (categoryName() ? ': ' + categoryName() : '')) : 'Menu-wide avg · متوسط المنيو' }}
            </span>
          </h3>
          <small class="muted">
            70% popularity rule ({{ popularityThreshold() === null ? '—' : (popularityThreshold()! | number: '1.1-2') + '%' }})
            vs. avg unit margin ({{ averageMargin() === null ? '—' : (averageMargin()! | money) }})
            · Uncosted items excluded
          </small>
        </div>
        <div class="quad-chips">
          @for (q of quadrants; track q) {
            <button
              type="button"
              class="q-chip"
              [class.active]="selectedQuadrant() === q"
              [style.--q-bg]="meta[q].bg"
              [style.--q-fg]="meta[q].fg"
              [style.--q-dot]="meta[q].color"
              (click)="toggleQuadrant.emit(q)"
            >
              <i class="dot"></i>
              {{ meta[q].en }} · <span lang="ar">{{ meta[q].ar }}</span>
              <b>{{ counts()[q] }}</b>
            </button>
          }
        </div>
      </header>

      @if (points().length) {
        <div class="svg-host" (mouseleave)="hovered.set(null)">
          <svg viewBox="0 0 680 280" role="img" aria-label="Menu engineering matrix: popularity versus unit contribution margin">
            <!-- Soft quadrant fills -->
            <rect [attr.x]="plot.x" [attr.y]="plot.y" [attr.width]="guideX() - plot.x" [attr.height]="guideY() - plot.y" fill="#eff6ff" opacity="0.55" />
            <rect [attr.x]="guideX()" [attr.y]="plot.y" [attr.width]="plot.x + plot.w - guideX()" [attr.height]="guideY() - plot.y" fill="#ecfdf5" opacity="0.65" />
            <rect [attr.x]="plot.x" [attr.y]="guideY()" [attr.width]="guideX() - plot.x" [attr.height]="plot.y + plot.h - guideY()" fill="#fef2f2" opacity="0.55" />
            <rect [attr.x]="guideX()" [attr.y]="guideY()" [attr.width]="plot.x + plot.w - guideX()" [attr.height]="plot.y + plot.h - guideY()" fill="#fffbeb" opacity="0.65" />

            <!-- Plot border -->
            <rect [attr.x]="plot.x" [attr.y]="plot.y" [attr.width]="plot.w" [attr.height]="plot.h" fill="none" stroke="#cbd5e1" stroke-width="1" rx="6" />

            <!-- Threshold dashed guides -->
            <line [attr.x1]="guideX()" [attr.y1]="plot.y" [attr.x2]="guideX()" [attr.y2]="plot.y + plot.h" stroke="#64748b" stroke-dasharray="4 4" stroke-width="1.2" />
            <line [attr.x1]="plot.x" [attr.y1]="guideY()" [attr.x2]="plot.x + plot.w" [attr.y2]="guideY()" stroke="#64748b" stroke-dasharray="4 4" stroke-width="1.2" />

            <!-- Quadrant corner labels -->
            <text [attr.x]="plot.x + 8" [attr.y]="plot.y + 16" class="q-lbl" fill="#4338ca">Plowhorse · حصان عمل</text>
            <text [attr.x]="plot.x + plot.w - 8" [attr.y]="plot.y + 16" text-anchor="end" class="q-lbl" fill="#1e6b34">Star · نجم</text>
            <text [attr.x]="plot.x + 8" [attr.y]="plot.y + plot.h - 8" class="q-lbl" fill="#b3261e">Dog · ضعيف</text>
            <text [attr.x]="plot.x + plot.w - 8" [attr.y]="plot.y + plot.h - 8" text-anchor="end" class="q-lbl" fill="#8a5300">Puzzle · لغز</text>

            <!-- Axis titles -->
            <text [attr.x]="plot.x + plot.w / 2" y="272" text-anchor="middle" class="axis-lbl">Unit Contribution Margin · هامش مساهمة الوحدة →</text>
            <text x="14" [attr.y]="plot.y + plot.h / 2" text-anchor="middle" class="axis-lbl" [attr.transform]="'rotate(-90 14 ' + (plot.y + plot.h / 2) + ')'">
              Popularity % · الشعبية ↑
            </text>

            <!-- Data points -->
            @for (pt of points(); track pt.row.itemCode; let i = $index) {
              <circle
                [attr.cx]="pt.cx"
                [attr.cy]="pt.cy"
                [attr.r]="hovered() === i ? pt.r + 2.5 : pt.r"
                [attr.fill]="pt.color"
                [attr.opacity]="hovered() !== null && hovered() !== i ? 0.35 : 0.88"
                stroke="#fff"
                stroke-width="1.5"
                class="dot-pt"
                (mouseenter)="hovered.set(i)"
                (click)="pt.row.quadrant && toggleQuadrant.emit(pt.row.quadrant)"
              />
            }
          </svg>

          @if (hoveredPoint(); as p) {
            <div class="chart-tip" role="tooltip" [style.left.%]="p.tipLeft" [style.top.%]="p.tipTop">
              <div class="tip-head">
                <strong>{{ p.row.name }}</strong>
                <span class="q-mini" [style.background]="meta[p.row.quadrant ?? 'Uncosted'].bg" [style.color]="meta[p.row.quadrant ?? 'Uncosted'].fg">
                  {{ meta[p.row.quadrant ?? 'Uncosted'].en }} · {{ p.row.abcClass }}
                </span>
              </div>
              @if (p.row.nameAr) {
                <div class="tip-ar" lang="ar" dir="rtl">{{ p.row.nameAr }}</div>
              }
              <div class="tip-grid">
                <span>Qty · الكمية</span><b>{{ p.row.qtySold }} ({{ p.row.popularityPercent | number: '1.1-1' }}%)</b>
                <span>Revenue · الإيراد</span><b>{{ p.row.revenue | money }}</b>
                <span>Unit Margin · الهامش</span><b>{{ p.row.unitMargin === null ? '—' : (p.row.unitMargin | money) }}</b>
                <span>Food Cost · التكلفة</span><b>{{ p.row.foodCostPercent === null ? '—' : (p.row.foodCostPercent | number: '1.1-1') + '%' }}</b>
              </div>
            </div>
          }
        </div>
      } @else {
        <p class="empty-chart">No costed items to plot yet · لا توجد أصناف مسعّرة بالوصفة لعرض المصفوفة.</p>
      }
    </div>
  `,
  styles: `
    .chart-card {
      padding: 16px 18px;
      border-radius: 16px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: var(--mat-sys-surface-container-lowest, #fff);
      box-shadow: 0 2px 8px -4px rgb(15 23 42 / 8%), 0 1px 2px rgb(15 23 42 / 4%);
      margin-bottom: 14px;
    }
    .chart-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px 14px;
      margin-bottom: 12px;
      h3 {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin: 0 0 2px;
        font: var(--mat-sys-title-small);
        font-weight: 700;
        color: var(--app-slate-900, #0f172a);
      }
      small {
        font-size: 12px;
        color: var(--mat-sys-on-surface-variant);
      }
    }
    .scope-pill {
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--app-indigo-50, #eef2ff);
      color: var(--app-indigo-700, #4338ca);
    }
    .quad-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .q-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: 999px;
      border: 1px solid transparent;
      background: var(--q-bg);
      color: var(--q-fg);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: transform 120ms ease, box-shadow 120ms ease;
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: var(--q-dot);
      }
      b {
        margin-inline-start: 2px;
        font-variant-numeric: tabular-nums;
      }
      &.active {
        border-color: currentColor;
        box-shadow: 0 0 0 2px color-mix(in srgb, currentColor 18%, transparent);
      }
    }
    .svg-host {
      position: relative;
      width: 100%;
    }
    svg {
      display: block;
      width: 100%;
      height: auto;
      max-height: 300px;
    }
    .q-lbl {
      font-size: 11px;
      font-weight: 700;
    }
    .axis-lbl {
      font-size: 11px;
      fill: var(--app-slate-500, #64748b);
      font-weight: 500;
    }
    .dot-pt {
      cursor: pointer;
      transition: r 120ms ease, opacity 120ms ease;
    }
    .chart-tip {
      position: absolute;
      z-index: 6;
      transform: translate(-50%, calc(-100% - 10px));
      min-width: 220px;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--app-slate-200, #e2e8f0);
      background: #fff;
      box-shadow: 0 14px 28px -8px rgb(15 23 42 / 25%);
      font-size: 12px;
      pointer-events: none;
    }
    .tip-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .q-mini {
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 10.5px;
      font-weight: 700;
      white-space: nowrap;
    }
    .tip-ar {
      color: var(--app-slate-500, #64748b);
      font-size: 11.5px;
      margin-top: 2px;
    }
    .tip-grid {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 3px 12px;
      margin-top: 6px;
      span {
        color: var(--app-slate-500, #64748b);
      }
      b {
        font-variant-numeric: tabular-nums;
      }
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
    }
    .empty-chart {
      margin: 12px 0 4px;
      color: var(--mat-sys-on-surface-variant);
      font-size: 13px;
    }
  `,
})
export class SalesMatrixChart {
  readonly items = input.required<readonly ItemSalesRow[]>();
  readonly popularityThreshold = input<number | null>(null);
  readonly averageMargin = input<number | null>(null);
  readonly thresholdScope = input<'Menu' | 'Category'>('Menu');
  readonly categoryName = input<string | null>(null);
  readonly selectedQuadrant = input<string>('');
  readonly toggleQuadrant = output<SalesQuadrant>();

  protected readonly quadrants: SalesQuadrant[] = ['Star', 'Plowhorse', 'Puzzle', 'Dog'];
  protected readonly meta = quadrantMeta;
  protected readonly plot = { x: 42, y: 12, w: 622, h: 234 };
  protected readonly hovered = signal<number | null>(null);

  protected readonly costed = computed(() => this.items().filter((i) => !i.isUncosted && i.quadrant !== null && i.unitMargin !== null));

  protected readonly counts = computed<Record<SalesQuadrant, number>>(() => {
    const c: Record<SalesQuadrant, number> = { Star: 0, Plowhorse: 0, Puzzle: 0, Dog: 0 };
    for (const item of this.costed()) {
      if (item.quadrant) c[item.quadrant] += 1;
    }
    return c;
  });

  private readonly bounds = computed(() => {
    const rows = this.costed();
    const avgM = this.averageMargin() ?? 0;
    const popT = this.popularityThreshold() ?? 5;
    const margins = rows.map((r) => r.unitMargin ?? 0);
    const pops = rows.map((r) => r.popularityPercent);
    const minM = Math.min(0, avgM * 0.5, ...margins);
    const maxM = Math.max(avgM * 1.6, 10, ...margins) * 1.08;
    const maxPop = Math.max(popT * 1.8, 10, ...pops) * 1.1;
    return { minM, maxM: maxM <= minM ? minM + 10 : maxM, maxPop: Math.max(1, maxPop), avgM, popT };
  });

  protected readonly guideX = computed(() => {
    const { minM, maxM, avgM } = this.bounds();
    const ratio = Math.min(0.82, Math.max(0.18, (avgM - minM) / (maxM - minM)));
    return Math.round(this.plot.x + ratio * this.plot.w);
  });

  protected readonly guideY = computed(() => {
    const { maxPop, popT } = this.bounds();
    const ratio = Math.min(0.82, Math.max(0.18, popT / maxPop));
    return Math.round(this.plot.y + (1 - ratio) * this.plot.h);
  });

  protected readonly points = computed(() => {
    const rows = this.costed();
    if (!rows.length) return [];
    const { minM, maxM, maxPop } = this.bounds();
    const maxRev = Math.max(1, ...rows.map((r) => r.revenue));
    return rows.map((row) => {
      const mx = Math.min(1, Math.max(0, ((row.unitMargin ?? 0) - minM) / (maxM - minM)));
      const py = Math.min(1, Math.max(0, row.popularityPercent / maxPop));
      const cx = this.plot.x + 8 + mx * (this.plot.w - 16);
      const cy = this.plot.y + this.plot.h - 8 - py * (this.plot.h - 16);
      const r = 4.5 + Math.sqrt(row.revenue / maxRev) * 7;
      return {
        row,
        cx: Math.round(cx * 10) / 10,
        cy: Math.round(cy * 10) / 10,
        r: Math.round(r * 10) / 10,
        color: quadrantMeta[row.quadrant ?? 'Uncosted'].color,
      };
    });
  });

  protected readonly hoveredPoint = computed(() => {
    const idx = this.hovered();
    if (idx === null) return null;
    const pt = this.points()[idx];
    if (!pt) return null;
    return {
      row: pt.row,
      tipLeft: Math.min(82, Math.max(18, (pt.cx / 680) * 100)),
      tipTop: Math.max(26, (pt.cy / 280) * 100),
    };
  });
}

// ---- 3. Branches: Multi-Branch (or Single-Branch Revenue & Margin) Daily Trend Line Chart ----
@Component({
  selector: 'app-sales-branch-trend-chart',
  imports: [DatePipe, MoneyPipe],
  template: `
    <div class="chart-card">
      <header class="chart-head">
        <div>
          <h3>
            @if (isMulti()) {
              Branch Daily Sales Trend <span class="inline-ar">اتجاه المبيعات اليومية للفروع</span>
            } @else {
              Daily Revenue &amp; Margin Trend <span class="inline-ar">اتجاه الإيراد والهامش اليومي</span>
            }
          </h3>
          <small class="muted">Hover any day to inspect daily revenue, quantity, and margin · مرر المؤشر على أي يوم للتفاصيل</small>
        </div>
        <div class="chart-legend">
          @for (s of series(); track s.key) {
            <span><i class="swatch" [style.background]="s.color"></i>{{ s.label }}@if (s.labelAr) { <small lang="ar">{{ s.labelAr }}</small> }</span>
          }
        </div>
      </header>

      @if (dates().length && series().length) {
        <div class="svg-host" (mouseleave)="hoveredDay.set(null)">
          <svg viewBox="0 0 720 230" role="img" aria-label="Daily sales trend chart">
            <!-- Horizontal gridlines -->
            @for (g of gridLines(); track g.y) {
              <line x1="58" [attr.y1]="g.y" x2="704" [attr.y2]="g.y" stroke="#e2e8f0" stroke-width="1" />
              <text x="52" [attr.y]="g.y + 4" text-anchor="end" class="y-lbl">{{ g.label }}</text>
            }

            <!-- Area for primary series -->
            @if (series().length === 1 || !isMulti()) {
              <path [attr.d]="series()[0].area" [attr.fill]="series()[0].color" opacity="0.1" />
            }

            <!-- Series lines -->
            @for (s of series(); track s.key) {
              <path [attr.d]="s.path" fill="none" [attr.stroke]="s.color" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
            }

            <!-- Hover vertical guide -->
            @if (hoveredDay() !== null) {
              <line [attr.x1]="xAt(hoveredDay()!)" y1="16" [attr.x2]="xAt(hoveredDay()!)" y2="196" stroke="#94a3b8" stroke-dasharray="3 3" stroke-width="1" />
            }

            <!-- Interactive day dots & invisible hover hit columns -->
            @for (d of dates(); track d; let i = $index) {
              <rect
                [attr.x]="hitX(i)"
                y="12"
                [attr.width]="hitWidth()"
                height="190"
                fill="transparent"
                class="day-hit"
                (mouseenter)="hoveredDay.set(i)"
              />
              @for (s of series(); track s.key) {
                <circle
                  [attr.cx]="xAt(i)"
                  [attr.cy]="s.points[i].y"
                  [attr.r]="hoveredDay() === i ? 5 : dates().length <= 14 ? 3.2 : 0"
                  [attr.fill]="s.color"
                  stroke="#fff"
                  stroke-width="1.5"
                  pointer-events="none"
                />
              }
            }

            <!-- X axis date labels -->
            @for (tick of xTicks(); track tick.index) {
              <text [attr.x]="xAt(tick.index)" y="216" text-anchor="middle" class="x-lbl">{{ tick.date | date: 'd MMM' }}</text>
            }
          </svg>

          @if (hoveredDetail(); as hd) {
            <div class="chart-tip" role="tooltip" [style.left.%]="hd.leftPercent">
              <strong>{{ hd.date | date: 'EEE, d MMM y' }}</strong>
              <div class="tip-list">
                @for (item of hd.entries; track item.key) {
                  <div class="tip-row">
                    <span><i class="swatch" [style.background]="item.color"></i>{{ item.label }}</span>
                    <b>{{ item.value | money }}</b>
                  </div>
                  @if (item.sub) {
                    <small class="tip-sub">{{ item.sub }}</small>
                  }
                }
              </div>
            </div>
          }
        </div>
      } @else {
        <p class="empty-chart">No daily trend data in this period · لا توجد بيانات يومية.</p>
      }
    </div>
  `,
  styles: `
    .chart-card {
      padding: 16px 18px;
      border-radius: 16px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: var(--mat-sys-surface-container-lowest, #fff);
      box-shadow: 0 2px 8px -4px rgb(15 23 42 / 8%), 0 1px 2px rgb(15 23 42 / 4%);
      margin-bottom: 14px;
    }
    .chart-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px 14px;
      margin-bottom: 10px;
      h3 {
        margin: 0;
        font: var(--mat-sys-title-small);
        font-weight: 700;
        color: var(--app-slate-900, #0f172a);
      }
      small {
        font-size: 12px;
        color: var(--mat-sys-on-surface-variant);
      }
    }
    .chart-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 14px;
      font-size: 12px;
      color: var(--app-slate-700, #334155);
      span {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      small {
        opacity: 0.72;
      }
    }
    .swatch {
      width: 10px;
      height: 10px;
      border-radius: 3px;
      display: inline-block;
      flex: none;
    }
    .svg-host {
      position: relative;
      width: 100%;
    }
    svg {
      display: block;
      width: 100%;
      height: auto;
      max-height: 250px;
    }
    .y-lbl,
    .x-lbl {
      font-size: 10.5px;
      fill: var(--app-slate-500, #64748b);
      font-variant-numeric: tabular-nums;
    }
    .day-hit {
      cursor: crosshair;
    }
    .chart-tip {
      position: absolute;
      top: 10px;
      z-index: 6;
      transform: translateX(-50%);
      min-width: 210px;
      padding: 10px 12px;
      border-radius: 12px;
      border: 1px solid var(--app-slate-200, #e2e8f0);
      background: #fff;
      box-shadow: 0 12px 26px -8px rgb(15 23 42 / 24%);
      font-size: 12px;
      pointer-events: none;
    }
    .tip-list {
      display: grid;
      gap: 4px;
      margin-top: 6px;
    }
    .tip-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      span {
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      b {
        font-variant-numeric: tabular-nums;
      }
    }
    .tip-sub {
      color: var(--app-slate-500, #64748b);
      font-size: 11px;
      margin-top: -2px;
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      margin-inline-start: 6px;
    }
    .empty-chart {
      margin: 12px 0 4px;
      color: var(--mat-sys-on-surface-variant);
      font-size: 13px;
    }
  `,
})
export class SalesBranchTrendChart {
  readonly dates = input.required<readonly string[]>();
  readonly branches = input.required<readonly BranchSalesRow[]>();
  readonly isMulti = input(false);

  protected readonly hoveredDay = signal<number | null>(null);

  private readonly pad = { left: 58, right: 16, top: 16, bottom: 34 };
  private readonly width = 720;
  private readonly height = 230;

  protected readonly maxVal = computed(() => {
    const vals = this.branches().flatMap((b) => b.dailySeries.flatMap((d) => [d.revenue, d.contributionMargin]));
    return Math.max(100, ...vals) * 1.1;
  });

  protected xAt(index: number): number {
    const count = this.dates().length;
    const usable = this.width - this.pad.left - this.pad.right;
    if (count <= 1) return this.pad.left + usable / 2;
    return Math.round((this.pad.left + (index / (count - 1)) * usable) * 10) / 10;
  }

  protected hitWidth(): number {
    const count = Math.max(1, this.dates().length);
    return (this.width - this.pad.left - this.pad.right) / count;
  }

  protected hitX(index: number): number {
    return this.xAt(index) - this.hitWidth() / 2;
  }

  private yAt(value: number): number {
    const usable = this.height - this.pad.top - this.pad.bottom;
    const ratio = Math.min(1, Math.max(0, value / this.maxVal()));
    return Math.round((this.pad.top + (1 - ratio) * usable) * 10) / 10;
  }

  protected readonly gridLines = computed(() => {
    const max = this.maxVal();
    return [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const val = max * t;
      return {
        y: this.yAt(val),
        label: val >= 1000 ? `${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k` : `${Math.round(val)}`,
      };
    });
  });

  protected readonly series = computed(() => {
    const branches = this.branches();
    const dates = this.dates();
    if (!branches.length || !dates.length) return [];
    const baseY = this.yAt(0);

    const buildLine = (key: string, label: string, labelAr: string | null, color: string, values: number[]) => {
      const pts = values.map((v, i) => ({ x: this.xAt(i), y: this.yAt(v), v }));
      const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
      const area = `${path} L${pts[pts.length - 1].x},${baseY} L${pts[0].x},${baseY} Z`;
      return { key, label, labelAr, color, points: pts, path, area };
    };

    if (!this.isMulti() && branches.length === 1) {
      const b = branches[0];
      return [
        buildLine('rev', 'Revenue', 'الإيراد', '#4f46e5', b.dailySeries.map((d) => d.revenue)),
        buildLine('margin', 'Contribution Margin', 'هامش المساهمة', '#14b8a6', b.dailySeries.map((d) => d.contributionMargin)),
      ];
    }

    return branches.map((b, i) =>
      buildLine(b.branchId, b.name, b.nameAr, pieColors[i % pieColors.length], b.dailySeries.map((d) => d.revenue)),
    );
  });

  protected readonly xTicks = computed(() => {
    const dates = this.dates();
    if (dates.length <= 7) return dates.map((date, index) => ({ date, index }));
    const step = Math.ceil(dates.length / 7);
    const out: { date: string; index: number }[] = [];
    for (let i = 0; i < dates.length; i += step) out.push({ date: dates[i], index: i });
    if (out[out.length - 1]?.index !== dates.length - 1) out.push({ date: dates[dates.length - 1], index: dates.length - 1 });
    return out;
  });

  protected readonly hoveredDetail = computed(() => {
    const idx = this.hoveredDay();
    if (idx === null) return null;
    const date = this.dates()[idx];
    if (!date) return null;
    const branches = this.branches();
    const entries =
      !this.isMulti() && branches.length === 1
        ? (() => {
            const pt = branches[0].dailySeries[idx];
            return pt
              ? [
                  { key: 'rev', label: 'Revenue · الإيراد', color: '#4f46e5', value: pt.revenue, sub: `${pt.qtySold} items sold` },
                  { key: 'margin', label: 'Margin · الهامش', color: '#14b8a6', value: pt.contributionMargin, sub: null },
                ]
              : [];
          })()
        : branches.map((b, i) => {
            const pt = b.dailySeries[idx];
            return {
              key: b.branchId,
              label: b.name,
              color: pieColors[i % pieColors.length],
              value: pt?.revenue ?? 0,
              sub: pt ? `${pt.qtySold} sold · margin ${Math.round(pt.contributionMargin)}` : null,
            };
          });
    return {
      date,
      leftPercent: Math.min(78, Math.max(22, (this.xAt(idx) / this.width) * 100)),
      entries,
    };
  });
}
