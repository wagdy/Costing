import { DatePipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { CostingApi, ExpenseItem } from '../../core/costing/costing.api';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, boolParam, numParam, sortParam, strParam } from '../../core/navigation/view-state';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { saveBlob } from '../../core/ui/save-blob';
import { ExpenseItemDialog, ExpenseItemDialogData } from './expense-item-dialog';
import { todayIso } from './financials';
import { SheetImportData, SheetImportDialog } from './sheet-import-dialog';
import { FilterOption, FilterSelect } from '../shared/filter-select';
import { SearchField } from '../shared/search-field';
import { SortOption, SortState, smartMatch, sortItems } from '../shared/smart-search';
import { SortControl } from '../shared/sort-control';
import { Pager, PageSize, pageOf } from '../shared/pager';

type ExpenseSort = 'name' | 'category' | 'spent' | 'last';

const expenseSorts: SortOption<ExpenseSort>[] = [
  { key: 'name', en: 'Name', ar: 'الاسم' },
  { key: 'category', en: 'Category', ar: 'القسم' },
  { key: 'spent', en: 'Total spent', ar: 'إجمالي المصروف', descending: true },
  { key: 'last', en: 'Last bought', ar: 'آخر شراء', descending: true },
];

// The expense items (المصروفات العمومية): what is bought but never stock (cleaning supplies,
// repairs, bills), each under a category that says where it counts in the profit and loss. They
// never appear on the stock list or in recipes. One on an invoice is archived rather than
// deleted, as a supplier is; either way it is asked first, in the row. To and from Excel, as the
// raw materials are: the list exported, and a sheet imported, each row an item added or changed.
@Component({
  selector: 'app-expense-items-page',
  imports: [
    Pager,
    FilterSelect,
    SearchField,
    SortControl,
    DatePipe,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    MoneyPipe,
    RouterLink,
  ],
  template: `
    @if (loading()) {
      <mat-progress-bar mode="indeterminate" />
    } @else if (error()) {
      <p class="error">{{ error() }}</p>
    } @else {
      <p class="note">
        Expenses bought on purchase invoices beside the stock. Posted, they are only their cost: never counted, never in a recipe. Each
        category's line takes them off the month's profit on the KPIs and the break-even worksheet.
        <span class="inline-ar">بنود تُشترى ولا تدخل المخزون: تُسجل بتكلفتها فقط.</span>
      </p>
      <div class="toolbar smart">
        <app-search-field [(value)]="search" placeholder="Name, Arabic name or category · الاسم أو القسم" />
        <div class="pills">
          <app-filter-select label="Category · القسم" icon="category" [options]="categoryFilters()" [(value)]="category" />
          <app-sort-control [options]="sorts" [(sort)]="sort" />
        </div>
      </div>
      <div class="toolbar">
        <mat-checkbox [ngModel]="showArchived()" (ngModelChange)="showArchived.set($event)">
          Show archived <span class="inline-ar">المؤرشفة</span>
        </mat-checkbox>
        <span class="spacer"></span>
        <a mat-button routerLink="/costing/purchases/categories" [queryParams]="{ tab: 'expenses' }"><mat-icon>category</mat-icon> Categories <span class="inline-ar">الأقسام</span></a>
        <button mat-stroked-button (click)="exportExcel()" [disabled]="busy()">
          <mat-icon>download</mat-icon> Export Excel <span class="inline-ar">تصدير إلى إكسل</span>
        </button>
        <button mat-stroked-button (click)="importExcel()" [disabled]="busy()">
          <mat-icon>upload_file</mat-icon> Import Excel <span class="inline-ar">استيراد من إكسل</span>
        </button>
        <button mat-flat-button (click)="add()"><mat-icon>add</mat-icon> Add expense item</button>
      </div>
      @if (busy()) {
        <mat-progress-bar mode="indeterminate" />
      }
      <div class="table-wrap">
        <table class="grid">
          <thead>
            <tr>
              <th>Expense item<span class="ar">بند المصروف</span></th>
              <th>Category<span class="ar">الفئة</span></th>
              <th>Counted in<span class="ar">الوحدة</span></th>
              <th class="num">Invoices<span class="ar">الفواتير</span></th>
              <th class="num">Spent<span class="ar">إجمالي المصروف</span></th>
              <th>Last invoice<span class="ar">آخر فاتورة</span></th>
              <th class="num"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (s of paged(); track s.id) {
              <tr [class.archived]="s.isArchived">
                <td>
                  {{ s.name }}
                  @if (s.isArchived) {
                    <span class="badge">Archived · مؤرشف</span>
                  }
                  @if (s.nameAr) {
                    <span class="ar">{{ s.nameAr }}</span>
                  }
                </td>
                <td>
                  {{ s.category }}
                  @if (s.misplaced) {
                    <div class="misplaced" title="Filed in a raw materials category before the kinds were kept apart">In a raw materials category: move it</div>
                  }
                </td>
                <td class="nowrap">{{ s.unit ?? '—' }}</td>
                <td class="num">{{ s.invoices }}</td>
                <td class="num">{{ s.postedTotal | money }}</td>
                <td class="nowrap">{{ s.lastPostedAtUtc ? (s.lastPostedAtUtc | date: 'd MMM y') : '—' }}</td>
                <td class="num actions">
                  @if (s.isArchived) {
                    <button mat-button (click)="restore(s)" [disabled]="saving()"><mat-icon>unarchive</mat-icon> Restore</button>
                  } @else {
                    <button mat-icon-button (click)="edit(s)" [attr.aria-label]="'Edit ' + s.name"><mat-icon>edit</mat-icon></button>
                    <button mat-icon-button class="danger" (click)="confirming.set(s.id)" [disabled]="confirming() === s.id"
                      [attr.aria-label]="'Delete ' + s.name">
                      <mat-icon>delete</mat-icon>
                    </button>
                  }
                </td>
              </tr>
              @if (confirming() === s.id) {
                <tr class="confirm-row">
                  <td colspan="7">
                    <div class="confirm">
                      <span class="ask">
                        @if (s.invoices) {
                          Archive {{ s.name }}? It is on {{ s.invoices }} {{ s.invoices === 1 ? 'invoice' : 'invoices' }}, so it is kept for them,
                          and in the reports, and taken off the list for new ones. It can be restored.
                        } @else {
                          Delete {{ s.name }} for good? It is on no invoice.
                        }
                      </span>
                      <span class="spacer"></span>
                      <button mat-button (click)="confirming.set(null)" [disabled]="saving()">Cancel</button>
                      <button mat-flat-button class="danger-fill" (click)="remove(s)" [disabled]="saving()">
                        {{ s.invoices ? 'Archive' : 'Delete' }}
                      </button>
                    </div>
                  </td>
                </tr>
              }
            } @empty {
              <tr>
                <td colspan="7" class="muted">
                  {{ items().length ? 'No expense item matches.' : 'No expense items yet. Add one here, such as Electricity or Cleaning supplies, or type a new name on an invoice.' }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      <app-pager [page]="pageNumber()" [pageSize]="pageSize" [total]="shown().length" (go)="pageNumber.set($event)" />
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    .asset-kind {
      min-width: 150px;
      font: var(--mat-sys-body-medium);
    }
    .search {
      min-width: 240px;
    }
    .misplaced {
      font-size: 0.85em;
      color: var(--mat-sys-error);
    }
        .badge {
      margin-left: 6px;
      padding: 1px 8px;
      border-radius: 999px;
      font: var(--mat-sys-label-small);
      background: var(--mat-sys-surface-container-highest);
      color: var(--mat-sys-on-surface-variant);
    }
    tr.archived td {
      color: var(--mat-sys-on-surface-variant);
    }
    .actions,
    .nowrap {
      white-space: nowrap;
    }
    tr.confirm-row td {
      background: var(--mat-sys-error-container);
      color: var(--mat-sys-on-error-container);
    }
    .confirm {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .spacer {
      flex: 1;
    }
    .danger {
      color: var(--mat-sys-error);
    }
    .danger-fill:not(:disabled) {
      background: var(--mat-sys-error);
      color: var(--mat-sys-on-error);
    }
    .visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0 0 0 0);
    }
  `,
})
export class ExpenseItemsPage {
  private readonly api = inject(CostingApi);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);

  // All of them, archived too; the archived are shown only when asked for.
  protected readonly items = signal<ExpenseItem[]>([]);
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  // An export being written.
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly search = signal('');
  protected readonly showArchived = signal(false);
  // The item whose delete is being asked about.
  protected readonly confirming = signal<string | null>(null);

  protected readonly category = signal('');
  protected readonly sorts = expenseSorts;
  protected readonly sort = signal<SortState<ExpenseSort>>({ key: 'name', direction: 1 });

  private readonly listed = computed(() => this.items().filter((s) => this.showArchived() || !s.isArchived));

  protected readonly categoryFilters = computed<FilterOption[]>(() => {
    const byId = new Map<string, FilterOption>();
    for (const item of this.listed()) {
      const entry = byId.get(item.categoryId) ?? { value: item.categoryId, label: item.categoryAr ? `${item.category} · ${item.categoryAr}` : item.category, count: 0 };
      entry.count = (entry.count ?? 0) + 1;
      byId.set(item.categoryId, entry);
    }
    return [{ value: '', label: 'All · الكل', count: this.listed().length }, ...[...byId.values()].sort((a, b) => a.label.localeCompare(b.label))];
  });

  // 25 a page.
  protected readonly pageNumber = signal(1);
  protected readonly pageSize = PageSize;
  protected readonly paged = computed(() => pageOf(this.shown(), this.pageNumber(), PageSize));

  protected readonly shown = computed(() => {
    const found = this.listed().filter(
      (s) => (!this.category() || s.categoryId === this.category()) && smartMatch(this.search(), s.name, s.nameAr, s.category, s.categoryAr, s.unit),
    );
    return sortItems(found, this.sort(), (s, key) => {
      switch (key) {
        case 'category':
          return s.category;
        case 'spent':
          return s.postedTotal;
        case 'last':
          return s.lastPostedAtUtc;
        default:
          return s.name;
      }
    }, (s) => s.name);
  });

  constructor() {
    bindViewState({
      query: {
        q: strParam(this.search),
        cat: strParam(this.category),
        archived: boolParam(this.showArchived),
        sort: sortParam(this.sort, { key: 'name', direction: 1 }),
        page: numParam(this.pageNumber, 1, { min: 1 }),
      },
      loading: () => this.loading(),
    });
    void this.load();
  }

  protected async add(): Promise<void> {
    if (await this.open({})) {
      await this.load();
    }
  }

  protected async exportExcel(): Promise<void> {
    this.busy.set(true);
    try {
      saveBlob(await firstValueFrom(this.api.exportExpenseItems()), `expense-items-${todayIso()}.xlsx`);
      this.notify.info('Expense items exported to Excel. · تم تصدير المصروفات إلى إكسل.');
    } catch (error) {
      this.notify.error(error, 'The expense items could not be exported. · تعذّر تصدير المصروفات.');
    } finally {
      this.busy.set(false);
    }
  }

  // A sheet imported in the dialog, which says what it did; the list read again when it changed it.
  protected async importExcel(): Promise<void> {
    const data: SheetImportData = {
      title: { en: 'Import expense items from Excel', ar: 'استيراد المصروفات العمومية من إكسل' },
      noun: { one: 'expense item', many: 'expense items', ar: 'بند المصروف' },
      rules: [
        {
          en: 'A name already on the list changes that expense item; a new name adds one.',
          ar: 'الاسم الموجود يعدّل البند، والاسم الجديد يضيف بندًا.',
        },
        { en: 'A blank cell leaves that detail as it is. A new category is added as a general expenses one.', ar: 'الخلية الفارغة تترك البيان كما هو. القسم الجديد يُضاف كقسم مصروفات عمومية.' },
        { en: 'What they cost is on the purchase invoices, never on the sheet.', ar: 'التكلفة تُسجل في فواتير الشراء وليس في الملف.' },
      ],
      templateName: 'expense-items-template.xlsx',
      template: () => this.api.expenseItemsTemplate(),
      upload: (file) => this.api.importExpenseItems(file),
    };
    const changed = await firstValueFrom(
      this.dialog.open<SheetImportDialog, SheetImportData, boolean>(SheetImportDialog, { data, width: '760px', maxWidth: '96vw' }).afterClosed(),
    );
    if (changed) {
      await this.load();
    }
  }

  protected async edit(item: ExpenseItem): Promise<void> {
    if (await this.open({ item })) {
      await this.load();
    }
  }

  protected async remove(item: ExpenseItem): Promise<void> {
    this.saving.set(true);
    try {
      const { outcome } = await firstValueFrom(this.api.deleteExpenseItem(item.id));
      this.notify.info(
        outcome === 'Archived' ? `${item.name} is archived: kept on its invoices and in the reports, off the list for new ones.` : `${item.name} is deleted.`,
      );
      this.confirming.set(null);
      await this.load();
    } catch (error) {
      this.notify.error(error, 'The expense item could not be removed.');
    } finally {
      this.saving.set(false);
    }
  }

  protected async restore(item: ExpenseItem): Promise<void> {
    this.saving.set(true);
    try {
      await firstValueFrom(this.api.restoreExpenseItem(item.id));
      this.notify.info(`${item.name} is back on the list.`);
      await this.load();
    } catch (error) {
      this.notify.error(error, 'The expense item could not be restored.');
    } finally {
      this.saving.set(false);
    }
  }

  private async open(data: ExpenseItemDialogData): Promise<ExpenseItem | undefined> {
    return firstValueFrom(
      this.dialog.open<ExpenseItemDialog, ExpenseItemDialogData, ExpenseItem>(ExpenseItemDialog, { data, width: '480px' }).afterClosed(),
    );
  }

  private async load(): Promise<void> {
    try {
      this.items.set(await firstValueFrom(this.api.expenseItems(true)));
    } catch (error) {
      this.error.set(errorMessage(error, 'The expense items could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
  }
}
