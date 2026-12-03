import { DatePipe, DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { LiveItemCost, LiveSalesApi, LiveSalesDashboard } from '../../core/costing/live-sales';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, boolParam, enumParam, strParam } from '../../core/navigation/view-state';
import { Company } from '../../core/settings/company';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { PieSlice, SpendingPie, pieColors } from './spending-pie';

type Range = 'today' | 'yesterday' | 'week' | 'day';
type ItemSort = 'netRevenue' | 'qtySold' | 'itemName' | 'foodCostPercent';

const RefreshEvery = 15_000;

// Reports → Live daily sales & cash flow (المبيعات اليومية اللحظية): the branch's day as it stands at
// its POS, every 15 seconds while today is shown (paused on request, and while the page is hidden),
// never redrawn whole (the numbers change in place); the ways it was paid and where it came from, hour by hour, item by item, every expense once; alerts when something is off; a
// print-out and a CSV. The POS out of reach: its last snapshot, said so in amber.
@Component({
  selector: 'app-live-sales-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, DecimalPipe, FormsModule, MatButtonModule, MatIconModule, MoneyPipe, RouterLink, SpendingPie],
  template: `
    <header class="head">
      <div class="title">
        <h1>Live daily sales &amp; cash flow <span class="inline-ar">المبيعات اليومية اللحظية</span></h1>
        <p class="sub">
          @switch (pulse()) {
            @case ('live') { <span class="pill live"><span class="dot"></span>Live · مباشر</span> }
            @case ('paused') { <span class="pill paused"><mat-icon>pause</mat-icon>Paused · متوقف</span> }
            @case ('snapshot') { <span class="pill snapshot"><mat-icon>history</mat-icon>Snapshot · نسخة محفوظة</span> }
            @default { <span class="pill">{{ d()?.from === d()?.to ? 'Closed day · يوم مغلق' : 'Range · فترة' }}</span> }
          }
          @if (d()?.asOfUtc; as at) { <span class="muted">as of {{ clock(at) }} ({{ zoneName() }})</span> }
          @if (d()?.branch; as b) { <span class="muted">· {{ b }}</span> }
        </p>
      </div>
      <div class="actions no-print">
        @if (canPulse()) {
          <button mat-stroked-button (click)="paused.set(!paused())"><mat-icon>{{ paused() ? 'play_arrow' : 'pause' }}</mat-icon> {{ paused() ? 'Resume · استئناف' : 'Pause · إيقاف' }}</button>
        }
        <button mat-stroked-button (click)="load()" [disabled]="loading()"><mat-icon>refresh</mat-icon> Refresh</button>
        <button mat-stroked-button (click)="print()" [disabled]="!d()?.kpis"><mat-icon>print</mat-icon> Print / PDF</button>
        <button mat-stroked-button (click)="csv()" [disabled]="!d()?.kpis"><mat-icon>download</mat-icon> Excel (CSV)</button>
      </div>
    </header>

    <div class="filters no-print" role="group" aria-label="Day">
      <button type="button" class="chip" [class.on]="range() === 'today'" (click)="pick('today')">Today · اليوم</button>
      <button type="button" class="chip" [class.on]="range() === 'yesterday'" (click)="pick('yesterday')">Yesterday · أمس</button>
      <button type="button" class="chip" [class.on]="range() === 'week'" (click)="pick('week')">Last 7 days · آخر 7 أيام</button>
      <input type="date" [ngModel]="day()" (ngModelChange)="pickDay($event)" [max]="today()" aria-label="Day" />
    </div>

    @switch (d()?.status) {
      @case ('Cached') { <p class="banner amber" role="status"><mat-icon>cloud_off</mat-icon>{{ d()?.message }}</p> }
      @case ('Unreachable') { <p class="banner amber" role="status"><mat-icon>cloud_off</mat-icon>{{ d()?.message }}</p> }
      @case ('NotLinked') {
        <p class="banner info" role="status"><mat-icon>link</mat-icon>{{ d()?.message }} <a routerLink="/settings/pos-integration">Settings → POS integration</a></p>
      }
    }
    @if (error(); as e) { <p class="banner amber" role="status"><mat-icon>error</mat-icon>{{ e }}</p> }

    @if (d()?.alerts?.length) {
      <ul class="alerts" aria-label="Alerts">
        @for (a of d()!.alerts; track a.kind) {
          <li [class]="a.severity"><mat-icon>{{ a.severity === 'critical' ? 'report' : 'warning' }}</mat-icon>{{ a.en }} <span class="ar">{{ a.ar }}</span></li>
        }
      </ul>
    }

    @if (d()?.kpis; as k) {
      <section class="kpis" aria-label="Key figures">
        <div class="kpi">
          <span class="k">Grand total sales · إجمالي المبيعات</span>
          <strong>{{ k.grandTotal | money: 0 }}</strong>
          <span class="deltas">
            @if (k.grandTotalVsYesterday !== null) { <span class="delta" [class.up]="k.grandTotalVsYesterday >= 0">{{ arrow(k.grandTotalVsYesterday) }} vs yesterday</span> }
            @if (k.grandTotalVsLastWeek !== null) { <span class="delta" [class.up]="k.grandTotalVsLastWeek >= 0">{{ arrow(k.grandTotalVsLastWeek) }} vs last week</span> }
          </span>
        </div>
        <div class="kpi">
          <span class="k">Net sales · صافي المبيعات <small>before service &amp; VAT</small></span>
          <strong>{{ k.netSales | money: 0 }}</strong>
          <span class="muted">{{ k.ordersCount }} orders · avg check {{ k.averageCheck | money: 0 }}</span>
        </div>
        <div class="kpi">
          <span class="k">Open checks now · الشيكات المفتوحة</span>
          <strong>{{ k.openChecksCount }}</strong>
          <span class="muted">running {{ k.openChecksTotal | money: 0 }}</span>
        </div>
        <div class="kpi">
          <span class="k">VAT {{ k.vatPercent }}% &amp; service {{ k.servicePercent }}% <span class="ar" dir="rtl">الضريبة والخدمة</span></span>
          <strong>{{ k.vat | money: 0 }} <small>VAT</small></strong>
          <span class="muted">{{ k.service | money: 0 }} service</span>
        </div>
        <div class="kpi">
          <span class="k">Day's expenses · مصروفات اليوم</span>
          <strong>{{ k.totalExpenses | money: 0 }}</strong>
          <span class="muted">{{ k.cashExpenses | money: 0 }} out of the cash</span>
        </div>
        <div class="kpi">
          <span class="k">Net cash left · صافي الكاش المتبقي</span>
          <strong [class.neg]="k.netCashRemaining < 0">{{ k.netCashRemaining | money: 0 }}</strong>
          <span class="muted">drawer expected {{ k.expectedCashInDrawer | money: 0 }} (with float)</span>
        </div>
        <div class="kpi">
          <span class="k">Food cost · تكلفة الخامات <small>est.</small></span>
          <strong [class.neg]="k.foodCostPercent !== null && k.foodCostTargetPercent > 0 && k.foodCostPercent > k.foodCostTargetPercent">
            {{ k.foodCostPercent === null ? '—' : (k.foodCostPercent | number: '1.1-1') + '%' }}</strong>
          <span class="muted">COGS {{ k.estimatedCogs | money: 0 }} · margin {{ k.estimatedGrossProfit | money: 0 }} · target {{ k.foodCostTargetPercent }}%
            · covers {{ k.costedRevenueShare }}% of sales</span>
        </div>
      </section>

      @if (d()?.pos; as p) {
        <div class="two">
          <section class="card">
            <app-spending-pie heading="Payments" headingAr="طرق الدفع" [slices]="paymentSlices()" shareOf="of what was collected" />
            @if (p.payments.aggregators.length) {
              <table class="grid compact">
                <thead><tr><th>App · التطبيق</th><th class="num">Orders</th><th class="num">Total</th><th class="num">Commission</th><th class="num">To collect</th></tr></thead>
                <tbody>
                  @for (a of p.payments.aggregators; track a.platform) {
                    <tr><td>{{ a.platform }}</td><td class="num">{{ a.orders }}</td><td class="num">{{ a.total | money: 0 }}</td>
                      <td class="num">{{ a.commission | money: 0 }} <small>({{ a.commissionPercent }}%)</small></td><td class="num">{{ a.net | money: 0 }}</td></tr>
                  }
                </tbody>
              </table>
            }
            @if (p.payments.creditInvoices) {
              <p class="muted">Supplier invoices on credit today: {{ p.payments.creditInvoices | money: 0 }} (never out of the drawer).</p>
            }
          </section>
          <section class="card">
            <app-spending-pie heading="Channels" headingAr="قنوات البيع" [slices]="channelSlices()" shareOf="of the grand total" />
            <table class="grid compact">
              <thead><tr><th>Channel</th><th class="num">Orders</th><th class="num">Total</th><th class="num">Share</th></tr></thead>
              <tbody>
                @for (c of channelRows(); track c.en) {
                  <tr><td>{{ c.en }} <span class="ar">{{ c.ar }}</span></td><td class="num">{{ c.count }}</td><td class="num">{{ c.total | money: 0 }}</td><td class="num">{{ c.share }}%</td></tr>
                }
              </tbody>
            </table>
          </section>
        </div>

        @if (p.discounts?.length) {
          <section class="card discounts">
            <h2>POS Discounts Breakdown · تفاصيل خصومات نقطة البيع</h2>
            <table class="grid compact">
              <thead><tr><th>Discount · الخصم</th><th>Kind · النوع</th><th class="num">Count · العدد</th><th class="num">Amount · القيمة</th></tr></thead>
              <tbody>
                @for (x of p.discounts; track x.kind + x.name) {
                  <tr>
                    <td>{{ x.name }}@if (x.nameAr && x.nameAr !== x.name) { <span class="ar">{{ x.nameAr }}</span> }</td>
                    <td>{{ discountKinds[x.kind].en }} <span class="ar">{{ discountKinds[x.kind].ar }}</span></td>
                    <td class="num">{{ x.count }}</td>
                    <td class="num">{{ x.amount | money }}</td>
                  </tr>
                }
              </tbody>
              <tfoot>
                <tr><th colspan="2">The day's discounts · إجمالي الخصومات</th><th class="num">{{ discountCount() }}</th><th class="num">{{ discountTotal() | money }}</th></tr>
              </tfoot>
            </table>
          </section>
        }

        <section class="card">
          <div class="card-head">
            <h2>Hour by hour · المبيعات بالساعة</h2>
            @if (p.yesterdayHourly) {
              <label class="toggle no-print"><input type="checkbox" [ngModel]="showYesterday()" (ngModelChange)="showYesterday.set($event)" /> Yesterday's curve</label>
            }
          </div>
          <div class="hours" role="img" [attr.aria-label]="'Peak hour ' + peakHour()">
            <svg viewBox="0 0 960 220" preserveAspectRatio="none">
              @for (h of hourBars(); track h.hour) {
                <rect class="bar" [class.peak]="h.peak" [attr.x]="h.x" [attr.y]="h.y" [attr.width]="h.w" [attr.height]="h.h" rx="4">
                  <title>{{ h.hour }}:00 · {{ h.orders }} orders · {{ h.total | money: 0 }}</title>
                </rect>
              }
              @if (showYesterday() && yesterdayLine()) {
                <polyline class="yesterday" [attr.points]="yesterdayLine()" />
              }
            </svg>
            <div class="hour-axis">@for (h of [0, 6, 12, 18, 23]; track h) { <span [style.left.%]="(h / 23) * 100">{{ h }}:00</span> }</div>
          </div>
          <p class="muted">Peak: {{ peakHour() }}. Bars: the grand total paid each hour@if (showYesterday() && yesterdayLine()) {; line: yesterday}.</p>
        </section>

        <section class="card">
          <h2>Items sold · تفاصيل الأصناف المباعة</h2>
          <div class="tops">
            @for (i of topItems(); track i.itemCode) {
              <div class="top">
                <span class="name">{{ i.itemName }}@if (i.sizeName) { <small>({{ i.sizeName }})</small> }</span>
                <span class="track"><span class="fill" [style.width.%]="topShare(i)"></span></span>
                <span class="val">{{ i.netRevenue | money: 0 }} · {{ i.qtySold }}</span>
              </div>
            }
          </div>
          <div class="table-tools no-print">
            <input type="search" [ngModel]="query()" (ngModelChange)="query.set($event)" placeholder="Find an item · بحث" aria-label="Find an item" />
            <span class="muted">Sort:</span>
            @for (s of sorts; track s.key) {
              <button type="button" class="chip small" [class.on]="sort() === s.key" (click)="sort.set(s.key)">{{ s.en }}</button>
            }
          </div>
          <div class="table-wrap">
            <table class="grid">
              <thead><tr><th>Item · الصنف</th><th>Category</th><th class="num">Qty</th><th class="num">Revenue</th><th class="num">% of sales</th><th class="num">Est. cost</th><th class="num">Margin</th><th class="num">Food cost</th></tr></thead>
              <tbody>
                @for (i of itemRows(); track i.itemCode) {
                  <tr>
                    <td>{{ i.itemName }}@if (i.sizeName) { <small> ({{ i.sizeName }})</small> } <small class="muted">{{ i.itemCode }}</small></td>
                    <td>{{ i.categoryName }}</td>
                    <td class="num">{{ i.qtySold }}</td>
                    <td class="num">{{ i.netRevenue | money: 0 }}</td>
                    <td class="num">{{ i.sharePercent }}%</td>
                    <td class="num">{{ i.hasRecipe ? (i.estimatedCost | money: 0) : '—' }}</td>
                    <td class="num">{{ i.hasRecipe ? (i.estimatedMargin | money: 0) : '—' }}</td>
                    <td class="num" [class.neg]="i.foodCostPercent !== null && i.foodCostPercent > (d()?.kpis?.foodCostTargetPercent ?? 100)">
                      {{ i.foodCostPercent === null ? 'no recipe' : i.foodCostPercent + '%' }}</td>
                  </tr>
                } @empty {
                  <tr><td colspan="8" class="muted">Nothing sold yet. · لم يُبع شيء بعد.</td></tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }

      <section class="card">
        <h2>Day's expenses · مصروفات اليوم</h2>
        @if (d()?.expenseCategories?.length) {
          <div class="cats">
            @for (c of d()!.expenseCategories; track c.category) {
              <span class="cat"><strong>{{ c.amount | money: 0 }}</strong> {{ c.category }} <small>({{ c.count }})</small></span>
            }
          </div>
        }
        <div class="table-wrap">
          <table class="grid">
            <thead><tr><th>Time</th><th>Description · البيان</th><th>Category</th><th class="num">Amount</th><th>Source</th><th>Recorded by</th></tr></thead>
            <tbody>
              @for (e of d()?.expenses ?? []; track e.id) {
                <tr [class.credit]="!e.isCash">
                  <td>{{ e.time }}</td><td>{{ e.description }}</td><td>{{ e.category }}</td><td class="num">{{ e.amount | money: 0 }}</td>
                  <td><span class="src" [class.pos]="e.source.startsWith('POS')">{{ e.source }}</span></td><td>{{ e.recordedBy }}</td>
                </tr>
              } @empty {
                <tr><td colspan="6" class="muted">No expenses recorded. · لا توجد مصروفات.</td></tr>
              }
            </tbody>
          </table>
        </div>
      </section>

      @if (d()?.days?.length) {
        <section class="card">
          <h2>Day by day · يوماً بيوم</h2>
          <table class="grid compact">
            <thead><tr><th>Day</th><th class="num">Grand total</th><th class="num">Net sales</th><th class="num">Orders</th><th class="num">Avg check</th></tr></thead>
            <tbody>
              @for (x of d()!.days!; track x.date) {
                <tr><td>{{ x.date | date: 'EEE d MMM' }}</td><td class="num">{{ x.grandTotal | money: 0 }}</td><td class="num">{{ x.netSales | money: 0 }}</td>
                  <td class="num">{{ x.ordersCount }}</td><td class="num">{{ x.averageCheck | money: 0 }}</td></tr>
              }
            </tbody>
          </table>
        </section>
      }
    } @else if (loading()) {
      <p class="muted">Reading the POS… · جارٍ القراءة</p>
    }
  `,
  styleUrl: '../shared/pages.scss',
  styles: `
    .head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
    h1 { margin: 0; font: var(--mat-sys-headline-small); font-weight: 650; }
    h2 { margin: 0 0 10px; font: var(--mat-sys-title-medium); font-weight: 650; }
    .sub { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 6px 0 0; }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; }
    .muted { color: var(--app-slate-500, #64748b); }
    .ar { margin-inline-start: 4px; font-size: 0.9em; opacity: 0.75; unicode-bidi: isolate; }
    .pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; background: var(--app-slate-100, #f1f5f9); font-size: 13px; font-weight: 600; }
    .pill mat-icon { width: 16px; height: 16px; font-size: 16px; }
    .pill.live { background: #dcfce7; color: #166534; }
    .pill.live .dot { width: 8px; height: 8px; border-radius: 50%; background: #16a34a; animation: pulse 1.6s ease-in-out infinite; }
    .pill.snapshot { background: #fef3c7; color: #92400e; }
    @keyframes pulse { 50% { opacity: 0.3; } }
    @media (prefers-reduced-motion: reduce) { .pill.live .dot { animation: none; } }
    .filters { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 12px; }
    .chip { min-height: 38px; padding: 0 14px; border: 1px solid var(--app-slate-300, #cbd5e1); border-radius: 999px; background: #fff; font: inherit; cursor: pointer; }
    .chip.small { min-height: 30px; padding: 0 10px; font-size: 13px; }
    .chip.on { border-color: var(--app-indigo-600, #4f46e5); background: var(--app-indigo-50, #eef2ff); color: var(--app-indigo-700, #4338ca); font-weight: 600; }
    input[type='date'], input[type='search'] { height: 38px; padding: 0 10px; border: 1px solid var(--app-slate-300, #cbd5e1); border-radius: 10px; font: inherit; }
    .banner { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; padding: 10px 14px; border-radius: 12px; }
    .banner.amber { background: #fef3c7; color: #92400e; }
    .banner.info { background: var(--app-indigo-50, #eef2ff); color: var(--app-indigo-700, #4338ca); }
    .alerts { display: grid; gap: 6px; margin: 0 0 12px; padding: 0; list-style: none; }
    .alerts li { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 10px; background: #fef3c7; color: #92400e; }
    .alerts li.critical { background: #fee2e2; color: #991b1b; }
    .kpis { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; margin-bottom: 12px; }
    .kpi { display: grid; gap: 4px; align-content: start; padding: 14px; border-radius: 14px; border: 1px solid var(--app-line, #e2e8f0); background: #fff; box-shadow: var(--app-card-shadow); }
    .kpi .k { font-size: 13px; color: var(--app-slate-600, #475569); }
    .kpi strong { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; }
    .kpi strong small { font-size: 13px; font-weight: 500; color: var(--app-slate-500, #64748b); }
    .kpi .muted { font-size: 12.5px; }
    .neg { color: #b91c1c; }
    .deltas { display: flex; flex-wrap: wrap; gap: 6px; }
    .delta { padding: 2px 8px; border-radius: 999px; background: #fee2e2; color: #991b1b; font-size: 12px; font-weight: 600; }
    .delta.up { background: #dcfce7; color: #166534; }
    .card { margin-bottom: 12px; padding: 14px; border-radius: 16px; border: 1px solid var(--app-line, #e2e8f0); background: #fff; box-shadow: var(--app-card-shadow); }
    .card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; }
    .two .card { margin-bottom: 0; }
    .two + .card { margin-top: 12px; }
    table.compact { margin-top: 8px; }
    .num { text-align: end; font-variant-numeric: tabular-nums; }
    .hours { position: relative; padding-bottom: 20px; }
    .hours svg { display: block; width: 100%; height: 220px; }
    .bar { fill: var(--app-indigo-200, #c7d2fe); }
    .bar.peak { fill: var(--app-indigo-600, #4f46e5); }
    .yesterday { fill: none; stroke: #eb6834; stroke-width: 2; stroke-dasharray: 5 4; }
    .hour-axis { position: absolute; bottom: 0; left: 0; right: 0; height: 18px; font-size: 11px; color: var(--app-slate-500, #64748b); }
    .hour-axis span { position: absolute; transform: translateX(-50%); }
    .toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
    .tops { display: grid; gap: 6px; margin-bottom: 12px; }
    .top { display: grid; grid-template-columns: minmax(120px, 1.2fr) 2fr auto; align-items: center; gap: 10px; font-size: 13.5px; }
    .top .track { height: 12px; border-radius: 999px; background: var(--app-slate-100, #f1f5f9); overflow: hidden; }
    .top .fill { display: block; height: 100%; border-radius: 999px; background: var(--app-indigo-600, #4f46e5); }
    .top .val { font-variant-numeric: tabular-nums; color: var(--app-slate-600, #475569); }
    .table-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
    .cats { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
    .cat { padding: 6px 10px; border-radius: 10px; background: var(--app-slate-100, #f1f5f9); font-size: 13px; }
    .src { padding: 2px 8px; border-radius: 999px; background: var(--app-slate-100, #f1f5f9); font-size: 12px; }
    .src.pos { background: var(--app-indigo-50, #eef2ff); color: var(--app-indigo-700, #4338ca); }
    tr.credit td { color: var(--app-slate-500, #64748b); }
    @media print {
      .no-print { display: none !important; }
      .card, .kpi { box-shadow: none; break-inside: avoid; }
    }
  `,
})
export class LiveSalesPage {
  // The kinds of discount the POS gives, as the breakdown names them.
  protected readonly discountKinds = {
    Rule: { en: 'Named discount', ar: 'خصم جاهز' },
    Manual: { en: "Cashier's own", ar: 'خصم يدوي' },
    Points: { en: 'Points', ar: 'نقاط' },
  } as const;
  protected readonly discountCount = computed(() => (this.d()?.pos?.discounts ?? []).reduce((n, x) => n + x.count, 0));
  protected readonly discountTotal = computed(() => Math.round((this.d()?.pos?.discounts ?? []).reduce((n, x) => n + x.amount, 0) * 100) / 100);

  private readonly api = inject(LiveSalesApi);
  private readonly company = inject(Company);

  protected readonly d = signal<LiveSalesDashboard | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly paused = signal(false);
  protected readonly range = signal<Range>('today');
  protected readonly day = signal(this.todayIso());
  protected readonly showYesterday = signal(true);
  protected readonly query = signal('');
  protected readonly sort = signal<ItemSort>('netRevenue');
  protected readonly sorts: { key: ItemSort; en: string }[] = [
    { key: 'netRevenue', en: 'Revenue' },
    { key: 'qtySold', en: 'Qty' },
    { key: 'foodCostPercent', en: 'Food cost' },
    { key: 'itemName', en: 'Name' },
  ];

  protected readonly today = computed(() => this.todayIso());
  protected readonly canPulse = computed(() => !!this.d()?.isLive);
  protected readonly pulse = computed(() => {
    const d = this.d();
    if (!d) return 'none';
    if (d.status === 'Cached') return 'snapshot';
    if (!d.isLive) return 'none';
    return this.paused() ? 'paused' : 'live';
  });

  protected readonly paymentSlices = computed<PieSlice[]>(() => {
    const p = this.d()?.pos?.payments;
    if (!p) return [];
    return [
      { key: 'cash', en: 'Cash', ar: 'كاش', amount: p.cash, color: pieColors[0] },
      { key: 'card', en: 'Visa / card', ar: 'فيزا', amount: p.card, color: pieColors[1] },
      { key: 'apps', en: 'Delivery apps', ar: 'التطبيقات', amount: p.aggregatorsTotal, color: pieColors[2] },
      { key: 'wallet', en: 'Wallet', ar: 'محفظة', amount: p.wallet, color: pieColors[3] },
      { key: 'credit', en: 'Credit (staff meals)', ar: 'آجل', amount: p.staffMeals, color: pieColors[4] },
    ].filter((s) => s.amount > 0);
  });

  protected readonly channelRows = computed(() => {
    const c = this.d()?.pos?.channels;
    if (!c) return [];
    return [
      { en: 'Dine-in', ar: 'صالة', ...c.dineIn, share: c.dineIn.sharePercent, color: pieColors[0] },
      { en: 'Takeaway', ar: 'تيك أواي', ...c.takeaway, share: c.takeaway.sharePercent, color: pieColors[1] },
      { en: 'Delivery', ar: 'دليفري', ...c.delivery, share: c.delivery.sharePercent, color: pieColors[3] },
      { en: 'Delivery apps', ar: 'التطبيقات', ...c.aggregators, share: c.aggregators.sharePercent, color: pieColors[2] },
    ];
  });

  protected readonly channelSlices = computed<PieSlice[]>(() =>
    this.channelRows().filter((c) => c.total > 0).map((c) => ({ key: c.en, en: c.en, ar: c.ar, amount: c.total, color: c.color })),
  );

  protected readonly hourBars = computed(() => {
    const hours = this.d()?.pos?.hourly ?? [];
    const peak = Math.max(1, ...hours.map((h) => h.grandTotal), ...(this.showYesterday() ? (this.d()?.pos?.yesterdayHourly ?? []).map((h) => h.grandTotal) : []));
    const best = hours.reduce((a, h) => (h.grandTotal > (a?.grandTotal ?? 0) ? h : a), hours[0]);
    const step = 960 / 24;
    return hours.map((h) => {
      const height = (h.grandTotal / peak) * 200;
      return { hour: h.hour, orders: h.ordersCount, total: h.grandTotal, x: h.hour * step + 4, w: step - 8, h: Math.max(height, h.grandTotal ? 2 : 0), y: 210 - height, peak: h === best && h.grandTotal > 0 };
    });
  });

  protected readonly yesterdayLine = computed(() => {
    const y = this.d()?.pos?.yesterdayHourly;
    if (!y?.length) return null;
    const peak = Math.max(1, ...(this.d()?.pos?.hourly ?? []).map((h) => h.grandTotal), ...y.map((h) => h.grandTotal));
    const step = 960 / 24;
    return y.map((h) => `${h.hour * step + step / 2},${210 - (h.grandTotal / peak) * 200}`).join(' ');
  });

  protected readonly peakHour = computed(() => {
    const best = this.hourBars().find((h) => h.peak);
    return best ? `${best.hour}:00–${best.hour + 1}:00 (${this.company.money(best.total, 0)})` : 'none yet';
  });

  protected readonly topItems = computed(() => [...(this.d()?.items ?? [])].sort((a, b) => b.netRevenue - a.netRevenue).slice(0, 10));

  protected readonly itemRows = computed(() => {
    const q = this.query().trim().toLowerCase();
    const sort = this.sort();
    const rows = (this.d()?.items ?? []).filter(
      (i) => !q || [i.itemName, i.itemNameAr, i.categoryName, i.itemCode].some((v) => v?.toLowerCase().includes(q)),
    );
    return [...rows].sort((a, b) =>
      sort === 'itemName' ? a.itemName.localeCompare(b.itemName) : sort === 'foodCostPercent' ? (b.foodCostPercent ?? -1) - (a.foodCostPercent ?? -1) : b[sort] - a[sort],
    );
  });

  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    bindViewState({
      query: {
        range: enumParam(this.range, 'today', ['today', 'yesterday', 'week', 'day']),
        day: strParam(this.day, this.todayIso()),
        q: strParam(this.query),
        sort: enumParam(this.sort, 'netRevenue', ['netRevenue', 'qtySold', 'itemName', 'foodCostPercent']),
        yest: boolParam(this.showYesterday, true),
      },
      loading: () => this.loading() || (!this.d() && !this.error()),
    });
    void this.load();
    // Every 15 seconds while a day with today in it is shown, not paused, and the page is in front.
    this.timer = setInterval(() => {
      if (this.d()?.isLive && !this.paused() && !this.loading() && (typeof document === 'undefined' || document.visibilityState === 'visible')) void this.load(true);
    }, RefreshEvery);
    inject(DestroyRef).onDestroy(() => this.timer && clearInterval(this.timer));
  }

  protected pick(range: Range): void {
    this.range.set(range);
    if (range === 'today') this.day.set(this.todayIso());
    if (range === 'yesterday') this.day.set(this.shift(this.todayIso(), -1));
    if (range === 'week') this.day.set(this.todayIso());
    void this.load();
  }

  protected pickDay(day: string): void {
    if (!day) return;
    this.day.set(day);
    this.range.set(day === this.todayIso() ? 'today' : day === this.shift(this.todayIso(), -1) ? 'yesterday' : 'day');
    void this.load();
  }

  // Quietly (quiet: the auto-refresh): the numbers change in place, the page never jumps.
  async load(quiet = false): Promise<void> {
    const to = this.day();
    const from = this.range() === 'week' ? this.shift(to, -6) : to;
    if (!quiet) this.loading.set(true);
    try {
      this.d.set(await firstValueFrom(this.api.get(from, to, from === to)));
      this.error.set(null);
    } catch (error) {
      this.error.set(errorMessage(error, 'Costing could not be reached: the figures shown are the last read.'));
    } finally {
      this.loading.set(false);
    }
  }

  protected arrow(change: number): string {
    return `${change >= 0 ? '+' : ''}${change.toFixed(1)}% ${change >= 0 ? '▲' : '▼'}`;
  }

  protected topShare(i: LiveItemCost): number {
    const top = this.topItems()[0]?.netRevenue ?? 0;
    return top ? (i.netRevenue / top) * 100 : 0;
  }

  // A moment as the restaurant's clock shows it (its time zone, Cairo by default).
  protected clock(iso: string): string {
    return new Intl.DateTimeFormat('en-GB', { timeZone: this.zoneName(), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));
  }

  protected zoneName(): string {
    return this.company.settings().timeZoneId || 'Africa/Cairo';
  }

  protected print(): void {
    window.print();
  }

  // Everything on the page as one CSV (opens in Excel): the figures, the flow, the items, the expenses.
  protected csv(): void {
    const d = this.d();
    if (!d?.kpis) return;
    const rows: (string | number | null)[][] = [['Live daily sales', `${d.from} to ${d.to}`, d.branch ?? ''], []];
    rows.push(['Figure', 'Amount']);
    for (const [key, value] of Object.entries(d.kpis)) rows.push([key, value as number | null]);
    if (d.flow) {
      rows.push([], ['Money flow', 'Amount']);
      for (const [key, value] of Object.entries(d.flow)) rows.push([key, value as number]);
    }
    rows.push([], ['Item', 'Code', 'Category', 'Qty', 'Revenue', 'Share %', 'Est. cost', 'Margin', 'Food cost %']);
    for (const i of d.items) rows.push([i.itemName + (i.sizeName ? ` (${i.sizeName})` : ''), i.itemCode, i.categoryName, i.qtySold, i.netRevenue, i.sharePercent, i.estimatedCost, i.estimatedMargin, i.foodCostPercent]);
    rows.push([], ['Time', 'Description', 'Category', 'Amount', 'Source', 'Recorded by']);
    for (const e of d.expenses) rows.push([e.time, e.description, e.category, e.amount, e.source, e.recordedBy]);
    const text = '﻿' + rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : `"${String(c).replace(/"/g, '""')}"`)).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `live-daily-sales-${d.from}${d.to !== d.from ? '_' + d.to : ''}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  private todayIso(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: this.zoneName(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  private shift(iso: string, days: number): string {
    const [y, m, d] = iso.split('-').map(Number);
    const at = new Date(Date.UTC(y, m - 1, d + days));
    return at.toISOString().slice(0, 10);
  }
}
