import { Component, computed, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';

// A long list's pages (25 rows a page as the lists ask): where it is, how many in all, and the
// previous and next pages. Nothing when it all fits on one page.
@Component({
  selector: 'app-pager',
  imports: [MatButtonModule, MatIconModule],
  template: `
    @if (pages() > 1) {
      <nav class="pager" aria-label="Pages · الصفحات">
        <button mat-stroked-button type="button" [disabled]="page() <= 1" (click)="go.emit(page() - 1)" aria-label="Previous page">
          <mat-icon>chevron_left</mat-icon> Previous · السابق
        </button>
        <span class="where" aria-live="polite">
          {{ first() }}–{{ last() }} of {{ total() }} · صفحة {{ page() }} من {{ pages() }}
        </span>
        <button mat-stroked-button type="button" [disabled]="page() >= pages()" (click)="go.emit(page() + 1)" aria-label="Next page">
          Next · التالي <mat-icon iconPositionEnd>chevron_right</mat-icon>
        </button>
      </nav>
    }
  `,
  styles: `
    .pager {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 8px 12px;
      margin: 12px 0 4px;
    }
    .where {
      color: var(--mat-sys-on-surface-variant);
      font-size: 13px;
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class Pager {
  readonly page = input.required<number>();
  readonly pageSize = input.required<number>();
  readonly total = input.required<number>();
  readonly go = output<number>();

  protected readonly pages = computed(() => Math.max(1, Math.ceil(this.total() / Math.max(1, this.pageSize()))));
  protected readonly first = computed(() => (this.total() === 0 ? 0 : (this.page() - 1) * this.pageSize() + 1));
  protected readonly last = computed(() => Math.min(this.total(), this.page() * this.pageSize()));
}

// A page of a list held whole here (rows already loaded): page n of size rows.
export function pageOf<T>(rows: readonly T[], page: number, size: number): T[] {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(Math.max(1, page), pages);
  return rows.slice((at - 1) * size, at * size);
}

export const PageSize = 25;
