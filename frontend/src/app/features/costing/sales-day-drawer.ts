import { A11yModule } from '@angular/cdk/a11y';
import { DatePipe } from '@angular/common';
import { Component, computed, effect, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { SalesReceipt } from '../../core/costing/menu-sales.api';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { SearchField } from '../shared/search-field';
import { smartMatch } from '../shared/smart-search';

// Slide-over detail drawer for one day/receipt on the Daily Log tab: lists every sold item cleanly
// without cramping the main log table, and keeps the Void workflow accessible inside.
@Component({
  selector: 'app-sales-day-drawer',
  imports: [A11yModule, DatePipe, MatButtonModule, MatIconModule, MoneyPipe, SearchField],
  template: `
    @if (receipt(); as s) {
      <div class="drawer-backdrop no-print" (click)="close.emit()" aria-hidden="true"></div>
      <aside
        class="drawer no-print"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sales-drawer-title"
        [cdkTrapFocus]="true"
        (keydown.escape)="close.emit()"
      >
        <header class="drawer-head">
          <div class="head-text">
            <h2 id="sales-drawer-title">
              {{ s.businessDate | date: 'EEE, d MMM y' }}
              <span class="inline-ar">تفاصيل اليوم</span>
            </h2>
            <p class="muted small">
              {{ s.source === 'DailySummary' ? 'Daily summary · ملخص يومي' : s.reference ? 'Bill ' + s.reference : 'Bill' }}
              · {{ s.enteredBy }}
              @if (branchName(); as bn) {
                · <strong>{{ bn }}</strong>
              }
            </p>
            @if (s.voidedAtUtc) {
              <span class="tag bad">Voided · ملغاة</span>
            } @else if (voidPending()) {
              <span class="pending-badge">Void requested · طلب إلغاء</span>
            }
          </div>
          <button mat-icon-button type="button" (click)="close.emit()" aria-label="Close day details">
            <mat-icon>close</mat-icon>
          </button>
        </header>

        <div class="drawer-stats">
          <div class="stat">
            <span>Lines · الأصناف</span>
            <strong>{{ s.lines.length }}</strong>
          </div>
          <div class="stat">
            <span>Quantity · الكمية</span>
            <strong>{{ totalQty() }}</strong>
          </div>
          <div class="stat key">
            <span>At menu prices · بأسعار المنيو</span>
            <strong>{{ s.subtotal | money }}</strong>
          </div>
        </div>

        @if (s.lines.length > 6) {
          <div class="drawer-search">
            <app-search-field [(value)]="query" placeholder="Filter sold items · ابحث في أصناف اليوم" />
          </div>
        }

        <div class="drawer-body">
          <table class="grid compact" aria-label="Day sold items">
            <thead>
              <tr>
                <th>Item<span class="ar">الصنف</span></th>
                <th class="num">Qty<span class="ar">الكمية</span></th>
                <th class="num">Total<span class="ar">الإجمالي</span></th>
              </tr>
            </thead>
            <tbody>
              @for (l of filteredLines(); track l.publicId) {
                <tr [class.off]="!l.onBill">
                  <td>
                    <strong>{{ l.menuItemName }}</strong>
                    @if (l.variantName) {
                      <span class="muted"> ({{ l.variantName }})</span>
                    }
                    @if (!l.onBill) {
                      <div><span class="tag warn">{{ l.voided }}</span></div>
                    }
                  </td>
                  <td class="num">{{ l.quantity }}</td>
                  <td class="num">{{ l.lineTotal | money }}</td>
                </tr>
              } @empty {
                <tr><td colspan="3" class="empty">No matching items · لا توجد أصناف مطابقة.</td></tr>
              }
            </tbody>
          </table>
        </div>

        @if (canVoid() && !s.voidedAtUtc && !voidPending()) {
          <footer class="drawer-foot">
            <button mat-stroked-button type="button" class="danger-btn" (click)="voidSale.emit(s)">
              <mat-icon>undo</mat-icon> Void this day's sales · إلغاء مبيعات اليوم
            </button>
          </footer>
        }
      </aside>
    }
  `,
  styles: `
    .drawer-backdrop {
      position: fixed;
      inset: 0;
      z-index: 50;
      background: rgb(15 23 42 / 42%);
      animation: drawer-fade 160ms ease;
    }
    .drawer {
      position: fixed;
      top: 0;
      bottom: 0;
      inset-inline-end: 0;
      z-index: 51;
      display: flex;
      flex-direction: column;
      width: min(480px, 94vw);
      background: var(--mat-sys-surface-container-lowest, #fff);
      box-shadow: -12px 0 36px -8px rgb(15 23 42 / 28%);
      animation: drawer-slide 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .drawer-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      padding-block: 16px 12px;
      padding-inline: 20px 16px;
      border-bottom: 1px solid var(--app-line, #e2e8f0);
      h2 {
        margin: 0 0 2px;
        font: var(--mat-sys-title-medium);
        font-weight: 650;
      }
      p {
        margin: 0 0 6px;
      }
    }
    .drawer-stats {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      padding: 12px 20px;
      background: var(--app-slate-50, #f8fafc);
      border-bottom: 1px solid var(--app-line, #e2e8f0);
      .stat {
        display: grid;
        gap: 2px;
        padding: 8px 10px;
        border-radius: 10px;
        background: #fff;
        border: 1px solid var(--app-line, #e2e8f0);
        span {
          font-size: 11px;
          color: var(--mat-sys-on-surface-variant);
        }
        strong {
          font-size: 15px;
          font-variant-numeric: tabular-nums;
        }
        &.key {
          background: var(--app-indigo-50, #eef2ff);
          border-color: var(--app-indigo-200, #c7d2fe);
          strong {
            color: var(--app-indigo-700, #4338ca);
          }
        }
      }
    }
    .drawer-search {
      padding: 10px 20px 4px;
    }
    .drawer-body {
      flex: 1;
      overflow-y: auto;
      padding: 8px 20px 16px;
      overscroll-behavior: contain;
    }
    table.compact th,
    table.compact td {
      padding: 8px 10px;
      font-size: 13px;
    }
    tr.off td {
      opacity: 0.6;
    }
    .drawer-foot {
      padding: 12px 20px;
      border-top: 1px solid var(--app-line, #e2e8f0);
      background: var(--app-slate-50, #f8fafc);
      display: flex;
      justify-content: flex-end;
    }
    .danger-btn {
      color: var(--mat-sys-error);
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      margin-inline-start: 6px;
    }
    .ar {
      display: block;
      direction: rtl;
      text-align: start;
      font-size: 0.85em;
      opacity: 0.75;
    }
    .small {
      font-size: 12.5px;
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    @keyframes drawer-fade {
      from {
        opacity: 0;
      }
    }
    @keyframes drawer-slide {
      from {
        transform: translateX(28px);
        opacity: 0.6;
      }
    }
  `,
})
export class SalesDayDrawer {
  readonly receipt = input<SalesReceipt | null>(null);
  readonly branchName = input<string | null>(null);
  readonly canVoid = input(false);
  readonly voidPending = input(false);
  readonly close = output<void>();
  readonly voidSale = output<SalesReceipt>();

  protected readonly query = signal('');

  constructor() {
    effect(() => {
      this.receipt();
      this.query.set('');
    });
  }

  protected readonly totalQty = computed(() =>
    (this.receipt()?.lines ?? []).filter((l) => l.onBill).reduce((sum, l) => sum + l.quantity, 0),
  );

  protected readonly filteredLines = computed(() => {
    const lines = this.receipt()?.lines ?? [];
    const q = this.query();
    return q.trim() ? lines.filter((l) => smartMatch(q, l.menuItemName, l.variantName)) : lines;
  });
}
