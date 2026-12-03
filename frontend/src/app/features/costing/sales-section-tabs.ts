import { Component, input, output } from '@angular/core';
import { MatIconModule } from '@angular/material/icon';

export type SalesTab = 'daily' | 'categories' | 'items' | 'branches';

// Bold, high-contrast, sticky 4-column section switcher for the Sales Intelligence Hub.
// `:host` itself is sticky so it remains pinned right below the shell toolbar while scrolling
// through long Daily Log, Category, Item, or Branch tables.
@Component({
  selector: 'app-sales-section-tabs',
  imports: [MatIconModule],
  host: { class: 'sticky-tabs-shell no-print' },
  template: `
    <nav class="tabs-bar" role="tablist" aria-label="Sales analytics views">
      <button
        type="button"
        role="tab"
        class="nav-tab"
        [class.active]="activeTab() === 'daily'"
        [attr.aria-selected]="activeTab() === 'daily'"
        (click)="selectTab.emit('daily')"
      >
        <span class="tab-icon"><mat-icon>calendar_today</mat-icon></span>
        <span class="tab-copy">
          <span class="en">Daily Log</span>
          <span class="ar" lang="ar">سجل الأيام</span>
        </span>
        @if (dailyCount() !== null) {
          <span class="tab-count">{{ dailyCount() }}</span>
        }
      </button>

      <button
        type="button"
        role="tab"
        class="nav-tab"
        [class.active]="activeTab() === 'categories'"
        [attr.aria-selected]="activeTab() === 'categories'"
        (click)="selectTab.emit('categories')"
      >
        <span class="tab-icon"><mat-icon>donut_large</mat-icon></span>
        <span class="tab-copy">
          <span class="en">Categories Analysis</span>
          <span class="ar" lang="ar">تحليل الفئات</span>
        </span>
        @if (categoriesCount() !== null) {
          <span class="tab-count">{{ categoriesCount() }}</span>
        }
      </button>

      <button
        type="button"
        role="tab"
        class="nav-tab"
        [class.active]="activeTab() === 'items'"
        [attr.aria-selected]="activeTab() === 'items'"
        (click)="selectTab.emit('items')"
      >
        <span class="tab-icon"><mat-icon>restaurant_menu</mat-icon></span>
        <span class="tab-copy">
          <span class="en">Items Analysis</span>
          <span class="ar" lang="ar">تحليل الأصناف</span>
        </span>
        @if (itemsCount() !== null) {
          <span class="tab-count">{{ itemsCount() }}</span>
        }
      </button>

      <button
        type="button"
        role="tab"
        class="nav-tab"
        [class.active]="activeTab() === 'branches'"
        [attr.aria-selected]="activeTab() === 'branches'"
        (click)="selectTab.emit('branches')"
      >
        <span class="tab-icon"><mat-icon>storefront</mat-icon></span>
        <span class="tab-copy">
          <span class="en">Branches Analysis</span>
          <span class="ar" lang="ar">تحليل الفروع</span>
        </span>
        @if (branchesCount() !== null) {
          <span class="tab-count">{{ branchesCount() }}</span>
        }
      </button>
    </nav>
  `,
  styles: `
    :host {
      display: block;
      position: sticky;
      top: calc(var(--app-sticky-top, 64px) + 8px);
      z-index: 20;
      margin-bottom: 16px;
      border-radius: 15px;
      box-shadow: 0 8px 20px -12px rgb(15 23 42 / 24%);
    }
    .tabs-bar {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
      padding: 6px;
      border-radius: 14px;
      border: 1px solid #e2e8f0;
      background: rgb(255 255 255 / 96%);
      backdrop-filter: saturate(1.4) blur(10px);
      box-shadow: 0 2px 10px -4px rgb(15 23 42 / 10%), 0 1px 2px rgb(15 23 42 / 5%);
    }
    .nav-tab {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 52px;
      padding: 8px 14px;
      border: 1px solid transparent;
      border-radius: 10px;
      background: transparent;
      color: #1e293b;
      text-align: start;
      cursor: pointer;
      transition: background-color 150ms ease, color 150ms ease, border-color 150ms ease, box-shadow 150ms ease;

      .tab-icon {
        display: grid;
        place-items: center;
        width: 34px;
        height: 34px;
        border-radius: 9px;
        background: #f1f5f9;
        color: #475569;
        flex: none;
        transition: background-color 150ms ease, color 150ms ease;
        mat-icon {
          width: 19px;
          height: 19px;
          font-size: 19px;
        }
      }
      .tab-copy {
        display: grid;
        gap: 1px;
        min-width: 0;
        flex: 1 1 auto;
      }
      .en {
        font-size: 13.5px;
        font-weight: 700;
        line-height: 1.25;
        color: inherit;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ar {
        font-size: 11.5px;
        font-weight: 550;
        line-height: 1.25;
        color: #64748b;
        direction: rtl;
        unicode-bidi: isolate;
        text-align: start;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tab-count {
        flex: none;
        min-width: 24px;
        height: 22px;
        padding: 0 7px;
        border-radius: 999px;
        display: inline-grid;
        place-items: center;
        background: #f1f5f9;
        color: #334155;
        font-size: 11.5px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      &:hover:not(.active) {
        background: #f1f5f9;
        border-color: #e2e8f0;
        .tab-icon {
          background: #fff;
          color: #4f46e5;
        }
      }
      &:focus-visible {
        outline: 2px solid #6366f1;
        outline-offset: 1px;
      }
      &.active {
        background: linear-gradient(135deg, #4f46e5, #4338ca);
        border-color: #4338ca;
        color: #fff;
        box-shadow: 0 4px 12px rgb(79 70 229 / 28%);
        .tab-icon {
          background: rgb(255 255 255 / 18%);
          color: #fff;
        }
        .ar {
          color: rgb(255 255 255 / 86%);
        }
        .tab-count {
          background: rgb(255 255 255 / 22%);
          color: #fff;
        }
      }
    }

    @media (max-width: 959.98px) {
      :host {
        top: calc(var(--app-sticky-top, 56px) + 60px);
      }
      .tabs-bar {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    @media (max-width: 599.98px) {
      :host {
        position: static;
        box-shadow: none;
      }
      .nav-tab {
        padding: 8px 10px;
        gap: 8px;
        .tab-icon {
          width: 30px;
          height: 30px;
        }
        .en {
          font-size: 12.5px;
        }
      }
    }
  `,
})
export class SalesSectionTabs {
  readonly activeTab = input.required<SalesTab>();
  readonly dailyCount = input<number | null>(null);
  readonly categoriesCount = input<number | null>(null);
  readonly itemsCount = input<number | null>(null);
  readonly branchesCount = input<number | null>(null);
  readonly selectTab = output<SalesTab>();
}
