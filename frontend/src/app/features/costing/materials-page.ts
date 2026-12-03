import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import { CostingApi, ApprovalRequest, MaterialCost, MaterialDirectory, MaterialPage, MaterialQuery, UnitOfMeasure, unitLabels } from '../../core/costing/costing.api';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, numParam, sortParam, strParam } from '../../core/navigation/view-state';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { Approvals, pendingLabel } from './approvals';
import { saveBlob } from '../../core/ui/save-blob';
import { MaterialDialog, MaterialDialogResult } from './material-dialog';
import { MaterialHistoryDialog } from './material-history-dialog';
import { InfoTip } from './info-tip';
import { showStockCard } from './stock-card-dialog';
import { SheetImportData, SheetImportDialog } from './sheet-import-dialog';
import { todayIso } from './financials';
import { FilterOption, FilterSelect } from '../shared/filter-select';
import { SearchField } from '../shared/search-field';
import { SortOption, SortState } from '../shared/smart-search';
import { SortControl } from '../shared/sort-control';
import { Pager, PageSize } from '../shared/pager';
import { debounced } from '../shared/debounced';
import { NoStation, Stations, stationName } from './stations';

type MaterialSort = 'name' | 'category' | 'cost' | 'stock' | 'value' | 'reorder';

const materialSorts: SortOption<MaterialSort>[] = [
  { key: 'name', en: 'Name', ar: 'الاسم' },
  { key: 'category', en: 'Category', ar: 'القسم' },
  { key: 'cost', en: 'Cost per unit', ar: 'تكلفة الوحدة', descending: true },
  { key: 'stock', en: 'Stock on hand', ar: 'الرصيد', descending: true },
  { key: 'value', en: 'Stock value', ar: 'قيمة المخزون', descending: true },
  { key: 'reorder', en: 'Reorder status', ar: 'حالة إعادة الطلب' },
];

const unitGroups: Record<UnitOfMeasure, string> = { Gram: 'Weight · وزن', Millilitre: 'Volume · حجم', Piece: 'Pieces · قطع' };

// Raw materials and what they cost: AP$ per purchase unit (the weighted average of what was paid),
// the default yield, and EP$ after it. Stock on hand and its value too. To and from Excel: the list
// exported, and a sheet imported (the template filled in, or an export edited or brought from
// another installation), each row a material added or changed.
//
// Never the whole list at once: the page opens on the categories (each with how many materials and
// what their stock is worth), a category shows its materials 25 a page, filtered by unit and
// station; the search finds any material in any category, a page at a time too. The server does the
// filtering and the paging, so each answer is a page.
@Component({
  selector: 'app-materials-page',
  imports: [
    DatePipe,
    DecimalPipe,
    FilterSelect,
    InfoTip,
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatMenuModule,
    MatProgressBarModule,
    MatSelectModule,
    MatTooltipModule,
    MoneyPipe,
    Pager,
    SearchField,
    SortControl,
  ],
  template: `
    <div class="toolbar smart">
      <app-search-field [(value)]="search" placeholder="Name, Arabic name or code: every category · البحث في كل الأقسام" />
      @if (view() !== 'directory') {
        <div class="pills">
          @if (view() === 'list') {
            <app-filter-select label="Category · القسم" icon="category" [options]="categoryFilters()" [value]="category()" (valueChange)="openCategory($event)" />
          }
          <app-filter-select label="Unit · الوحدة" icon="straighten" [options]="unitFilters()" [(value)]="unitFilter" />
          <app-filter-select label="Station · القسم التشغيلي" icon="soup_kitchen" [options]="stationFilters()" [(value)]="station" />
          <app-sort-control [options]="sorts" [(sort)]="sort" />
        </div>
      }
    </div>
    <div class="toolbar">
      @if (view() !== 'directory') {
        <button mat-stroked-button type="button" class="back" (click)="backToCategories()">
          <mat-icon>arrow_back</mat-icon> Categories · الأقسام
        </button>
        <span class="muted shown-count" role="status">
          @if (view() === 'search') {
            {{ result()?.total ?? 0 }} found in every category<span class="inline-ar">نتائج البحث في كل الأقسام</span>
          } @else {
            {{ categoryLabel() }}: {{ result()?.total ?? 0 }} materials<span class="inline-ar">خامة</span>
          }
        </span>
      } @else if (directory(); as d) {
        <span class="muted shown-count">{{ d.total }} materials in {{ d.categories.length }} categories<span class="inline-ar">خامة في {{ d.categories.length }} قسم</span></span>
      }
      <span class="spacer"></span>
      <span class="muted">
        Stock value · قيمة المخزون: <strong>{{ (directory()?.stockValue ?? 0) | money }}</strong>
        @if (view() !== 'directory' && result(); as r) {
          <span> · shown {{ r.stockValue | money }}</span>
        }
      </span>
      @if (stations.active().length && view() !== 'directory') {
        <button mat-stroked-button [matMenuTriggerFor]="stationMenu" [disabled]="busy() || !result()?.total">
          <mat-icon>soup_kitchen</mat-icon> Station for the {{ result()?.total ?? 0 }} shown<span class="inline-ar">تعيين القسم للمعروض</span>
        </button>
        <mat-menu #stationMenu="matMenu">
          @for (s of stations.active(); track s.id) {
            <button mat-menu-item (click)="setStationForAll(s.id)">{{ s.name }}{{ s.nameAr ? ' · ' + s.nameAr : '' }}</button>
          }
          <button mat-menu-item (click)="setStationForAll(null)">None (shared) · بدون قسم</button>
        </mat-menu>
      }
      <button mat-stroked-button (click)="exportExcel()" [disabled]="busy()">
        <mat-icon>download</mat-icon> Export Excel<span class="inline-ar">تصدير إلى إكسل</span>
      </button>
      <button mat-stroked-button (click)="importExcel()" [disabled]="busy()">
        <mat-icon>upload_file</mat-icon> Import Excel<span class="inline-ar">استيراد من إكسل</span>
      </button>
      <button mat-flat-button (click)="edit(null)"><mat-icon>add</mat-icon> New material</button>
    </div>
    @if (busy() || pageLoading()) {
      <mat-progress-bar mode="indeterminate" />
    }
    @if (loading()) {
      <mat-progress-bar mode="indeterminate" />
    } @else if (error()) {
      <p class="error" role="alert">{{ error() }}</p>
    } @else if (directory()?.total === 0) {
      <p class="note">No raw materials yet. Add each ingredient you buy, with its price, then give the dishes their recipes. · لا توجد خامات بعد.</p>
    } @else if (view() === 'directory') {
      <!-- The categories the page opens on: one tap shows that category's materials. -->
      <div class="directory" aria-label="Categories · الأقسام">
        <button type="button" class="dir-card all" (click)="openCategory(All)">
          <strong>All materials · كل الخامات</strong>
          <span class="muted">{{ directory()?.total }} materials, 25 a page</span>
        </button>
        @for (c of directory()?.categories ?? []; track c.id) {
          <button type="button" class="dir-card" (click)="openCategory(c.id)" [attr.aria-label]="c.name + ', ' + c.count + ' materials'">
            <strong>{{ c.name }}</strong>
            <span class="count">{{ c.count }} {{ c.count === 1 ? 'material' : 'materials' }} · {{ c.count }} خامة</span>
            <span class="value">{{ c.stockValue | money }}</span>
            @if (c.needReorder) {
              <span class="reorder">{{ c.needReorder }} to reorder · إعادة طلب</span>
            }
          </button>
        }
      </div>
    } @else if (pageError(); as message) {
      <p class="error" role="alert">{{ message }} <button mat-button type="button" (click)="reloadPage()">Try again · إعادة المحاولة</button></p>
    } @else if (result() && !shown().length) {
      <p class="note">No material matches. · لا توجد خامات مطابقة.</p>
    } @else {
      <div class="table-wrap">
        <table class="grid">
          <thead>
            <tr>
              <th>Code<span class="ar">الكود</span></th>
              <th>Material<span class="ar">الخامة</span></th>
              <th>Category<span class="ar">الفئة</span></th>
              <th>Station <app-info-tip tip="kitchenStation" /><span class="ar">القسم التشغيلي</span></th>
              <th>Bought by<span class="ar">وحدة الشراء</span></th>
              <th class="num">AP$ / unit <app-info-tip tip="apUnit" /><span class="ar">تكلفة الشراء</span></th>
              <th class="num">Yield % <app-info-tip tip="yieldPercent" /><span class="ar">نسبة الصافي</span></th>
              <th class="num">EP$ / unit <app-info-tip tip="epUnit" /><span class="ar">تكلفة الصافي</span></th>
              <th class="num">On hand<span class="ar">الرصيد</span></th>
              <th class="num">Stock value <app-info-tip tip="stockValue" /><span class="ar">قيمة المخزون</span></th>
              <th class="num">Last price paid <app-info-tip tip="lastPrice" /><span class="ar">آخر سعر</span></th>
              <th class="num"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (m of shown(); track m.id) {
              <tr class="clickable" [class.pending-deletion]="!!pendingOf(m)" (click)="edit(m)">
                <td class="code">{{ m.code ?? '' }}</td>
                <td>
                  {{ m.name }}
                  @if (m.kind === 'Prep') {
                    <span class="badge" title="Made in the kitchen: its cost comes from its batches">Prep · نصف مصنع</span>
                  }
                  @if (pendingOf(m); as p) {
                    <div><span class="pending-badge">{{ pendingLabel(p).en }}<span class="ar">{{ pendingLabel(p).ar }}</span></span>
                      <span class="muted small"> by {{ p.requestedBy }}, {{ p.requestedAtUtc | date: 'd MMM' }}</span></div>
                  }
                </td>
                <td>
                  {{ m.category ?? '' }}
                  @if (m.misplaced) {
                    <div class="misplaced" title="Filed in a general expenses category before the kinds were kept apart">In an expenses category: move it</div>
                  }
                </td>
                <td class="station" (click)="$event.stopPropagation()">
                  <mat-select class="station-select" [value]="m.kitchenStationId ?? ''" (selectionChange)="setStation([m], $event.value || null)"
                    [disabled]="busy()" [aria-label]="'Station of ' + m.name" panelWidth="auto">
                    <mat-option value="">{{ stations.shared()?.name ?? 'Shared' }} (none)</mat-option>
                    @for (s of stations.active(); track s.id) {
                      @if (!s.isShared) {
                        <mat-option [value]="s.id">{{ s.name }}</mat-option>
                      }
                    }
                  </mat-select>
                </td>
                <td>{{ m.purchaseUnit }} <span class="muted">({{ m.purchaseUnitSize | number: '1.0-3' }} {{ unit(m) }})</span></td>
                <td class="num">
                  @if (m.costPerPurchaseUnit !== null) {
                    {{ m.costPerPurchaseUnit | money }}
                  } @else {
                    <span class="error">No price</span>
                  }
                </td>
                <td class="num">{{ m.defaultYieldPercent | number: '1.0-2' }}%</td>
                <td class="num">{{ m.costPerPurchaseUnit === null ? '' : (ep(m) | money) }}</td>
                <td class="num" [class.error]="m.quantityOnHand < 0">
                  {{ m.quantityOnHand / m.purchaseUnitSize | number: '1.0-3' }} {{ m.purchaseUnit }}
                </td>
                <td class="num">{{ m.stockValue === null ? '' : (m.stockValue | money) }}</td>
                <td class="num">{{ m.lastPurchaseCostPerPurchaseUnit === null ? '' : (m.lastPurchaseCostPerPurchaseUnit | money) }}</td>
                <td class="num actions" (click)="$event.stopPropagation()">
                  <button mat-icon-button class="star" [class.on]="m.isSpotCheckItem" (click)="toggleSpotCheck(m)" [attr.aria-pressed]="!!m.isSpotCheckItem"
                    [matTooltip]="m.isSpotCheckItem ? 'Daily critical item: counted every day · صنف جرد يومي' : 'Count every day · إضافة لأصناف الجرد اليومي'"
                    [attr.aria-label]="'Daily critical item: ' + m.name">
                    <mat-icon>{{ m.isSpotCheckItem ? 'star' : 'star_border' }}</mat-icon>
                  </button>
                  <button mat-icon-button (click)="stockCard(m)" matTooltip="Stock card · كارتة الصنف" [attr.aria-label]="'Stock card of ' + m.name">
                    <mat-icon>receipt_long</mat-icon>
                  </button>
                  @if (m.kind !== 'Prep') {
                    <button mat-icon-button (click)="history(m)" matTooltip="Purchase history · سجل المشتريات" [attr.aria-label]="'Purchase history of ' + m.name">
                      <mat-icon>history</mat-icon>
                    </button>
                  }
                  @if (pendingOf(m)) {
                    <mat-icon class="locked" matTooltip="Waiting for a manager's approval: locked until decided" aria-label="Locked: waiting for a manager">lock_clock</mat-icon>
                  } @else {
                    <button mat-icon-button class="danger" (click)="remove(m)" matTooltip="Delete" [attr.aria-label]="'Delete ' + m.name">
                      <mat-icon>delete</mat-icon>
                    </button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      @if (result(); as r) {
        <app-pager [page]="r.page" [pageSize]="r.pageSize" [total]="r.total" (go)="pageNumber.set($event)" />
      }
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    .station-select {
      min-width: 120px;
      max-width: 170px;
      font-size: 13px;
    }
    .star {
      color: var(--mat-sys-on-surface-variant);

      &.on {
        color: #d97706;
      }
    }
    .danger {
      color: var(--mat-sys-error);
    }
    .small {
      font-size: 0.85em;
    }
    .actions {
      white-space: nowrap;
    }
    .misplaced {
      font-size: 0.85em;
      color: var(--mat-sys-error);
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
export class MaterialsPage {
  protected readonly pendingLabel = pendingLabel;
  private readonly api = inject(CostingApi);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  private readonly approvals = inject(Approvals);

  // The categories the page opens on, and the page of the category or the search shown.
  protected readonly directory = signal<MaterialDirectory | null>(null);
  protected readonly result = signal<MaterialPage | null>(null);
  protected readonly loading = signal(true);
  protected readonly pageLoading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly pageError = signal<string | null>(null);
  protected readonly search = signal('');
  // What the server is asked for: the search once the typing stops.
  private readonly searchTerm = debounced(this.search);
  protected readonly busy = signal(false);

  // The category shown ('': none, the categories' directory; All: every one, a page at a time); the
  // unit and station filters inside it, the sort, and the page.
  protected readonly All = '*';
  protected readonly category = signal('');
  protected readonly unitFilter = signal('');
  protected readonly station = signal('');
  protected readonly pageNumber = signal(1);
  protected readonly stations = inject(Stations);
  protected readonly sorts = materialSorts;
  protected readonly sort = signal<SortState<MaterialSort>>({ key: 'name', direction: 1 });

  // The directory with no category and no search; the category's materials; or what the search
  // finds in every category.
  protected readonly view = computed<'directory' | 'list' | 'search'>(() =>
    this.searchTerm().trim() ? 'search' : this.category() ? 'list' : 'directory',
  );
  protected readonly shown = computed(() => this.result()?.items ?? []);

  protected readonly categoryFilters = computed<FilterOption[]>(() => [
    { value: this.All, label: 'All · الكل', count: this.directory()?.total },
    ...(this.directory()?.categories ?? []).map((c) => ({ value: c.id, label: c.name, count: c.count })),
  ]);
  protected readonly categoryLabel = computed(() =>
    this.category() === this.All ? 'All materials · كل الخامات' : (this.directory()?.categories.find((c) => c.id === this.category())?.name ?? ''),
  );

  // The filters' counts: of the category or search shown, before the unit and station are chosen.
  protected readonly unitFilters = computed<FilterOption[]>(() => {
    const units = this.result()?.units ?? {};
    const total = Object.values(units).reduce((n, c) => n + (c ?? 0), 0);
    return [
      { value: '', label: 'All · الكل', count: total },
      ...(Object.keys(unitGroups) as UnitOfMeasure[]).filter((u) => units[u]).map((u) => ({ value: u, label: unitGroups[u], count: units[u]! })),
    ];
  });
  protected readonly stationFilters = computed<FilterOption[]>(() => {
    const counts = this.result()?.stations ?? {};
    const total = Object.values(counts).reduce((n, c) => n + c, 0);
    return [
      { value: '', label: 'All · الكل', count: total },
      ...this.stations.list().filter((s) => counts[s.id]).map((s) => ({ value: s.id, label: stationName(s), count: counts[s.id] })),
      ...(counts[''] ? [{ value: NoStation, label: 'Shared / General · خامات مشتركة', count: counts[''] }] : []),
    ];
  });

  // What the page asks the server for, now.
  private readonly query = computed<MaterialQuery>(() => {
    const searching = this.view() === 'search';
    const category = this.category();
    return {
      categoryId: searching || category === this.All ? null : category || null,
      unit: (this.unitFilter() as UnitOfMeasure | '') || undefined,
      station: this.station() || undefined,
      search: this.searchTerm().trim() || undefined,
      sort: this.sort().key,
      descending: this.sort().direction === -1,
      pageSize: PageSize,
    };
  });
  private requested = 0;
  private lastQuery = '';

  constructor() {
    bindViewState({
      query: {
        cat: strParam(this.category),
        q: strParam(this.search),
        unit: strParam(this.unitFilter),
        station: strParam(this.station),
        sort: sortParam(this.sort, { key: 'name', direction: 1 }),
        page: numParam(this.pageNumber, 1, { min: 1 }),
      },
      loading: () => this.loading() || this.pageLoading(),
    });
    void this.loadDirectory();
    void this.stations.load();
    // The page shown, asked for whenever what is shown changes; another category, search, filter
    // or sort starts again at its first page.
    effect(() => {
      const query = this.query();
      const page = this.pageNumber();
      const key = JSON.stringify(query);
      if (this.lastQuery && key !== this.lastQuery) {
        this.lastQuery = key;
        if (page !== 1) {
          untracked(() => this.pageNumber.set(1));
          return;
        }
      }
      this.lastQuery = key;
      if (this.view() === 'directory') {
        untracked(() => this.result.set(null));
        return;
      }
      untracked(() => void this.loadPage({ ...query, page }));
    });
  }

  protected openCategory(id: string): void {
    this.search.set('');
    this.unitFilter.set('');
    this.station.set('');
    this.category.set(id);
  }

  protected backToCategories(): void {
    this.search.set('');
    this.category.set('');
  }

  protected reloadPage(): void {
    void this.loadPage({ ...this.query(), page: this.pageNumber() });
  }

  // Given a station, every material the category, search and filters find, on every page.
  protected async setStationForAll(stationId: string | null): Promise<void> {
    this.busy.set(true);
    try {
      const ids = await firstValueFrom(this.api.materialIds(this.query()));
      this.busy.set(false);
      await this.setStation(ids.map((id) => ({ id, name: '' }) as MaterialCost), stationId);
    } catch (error) {
      this.busy.set(false);
      this.notify.error(error, 'The materials could not be found.');
    }
  }

  // Given a station (null: none, the shared station's), one or every material shown.
  protected async setStation(materials: MaterialCost[], stationId: string | null): Promise<void> {
    const ids = materials.map((m) => m.id);
    if (!ids.length) {
      return;
    }
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.assignMaterialsStation(ids, stationId));
      this.notify.info(`${ids.length === 1 && materials[0].name ? materials[0].name : `${ids.length} materials`}: ${this.stations.label(stationId)}.`);
      void this.stations.load(true);
      this.reloadPage();
    } catch (error) {
      this.notify.error(error, 'The station could not be set.');
    } finally {
      this.busy.set(false);
    }
  }

  protected unit(m: MaterialCost): string {
    return unitLabels[m.unit];
  }

  // EP$: what a usable purchase unit costs once trimming is lost.
  protected ep(m: MaterialCost): number {
    return ((m.costPerPurchaseUnit ?? 0) * 100) / m.defaultYieldPercent;
  }

  protected pendingOf(material: MaterialCost): ApprovalRequest | undefined {
    return this.approvals.pendingFor(material.id);
  }

  // Starred, or not, as a daily critical item (جرد يومي سريع): the spot count of the daily critical
  // items takes it. A flag; no stock moves.
  protected async toggleSpotCheck(material: MaterialCost): Promise<void> {
    const next = !material.isSpotCheckItem;
    try {
      const saved = await firstValueFrom(this.api.setSpotCheck(material.id, next));
      this.result.update((r) => r && { ...r, items: r.items.map((x) => (x.id === material.id ? { ...x, isSpotCheckItem: saved.isSpotCheckItem } : x)) });
      this.notify.info(saved.isSpotCheckItem ? `${material.name} is counted every day now. · أُضيف للجرد اليومي.` : `${material.name} is off the daily count. · أُزيل من الجرد اليومي.`);
    } catch (error) {
      this.notify.error(error, 'The daily count could not be changed.');
    }
  }

  // Every movement of its stock, the balance and the average after each, each opening its record.
  protected stockCard(material: MaterialCost): void {
    showStockCard(this.dialog, material);
  }

  // Every invoice line that bought it, to hold against the paper invoices.
  protected history(material: MaterialCost): void {
    this.dialog.open<MaterialHistoryDialog, MaterialCost>(MaterialHistoryDialog, { data: material, width: '960px', maxWidth: '95vw' });
  }

  // Archived for a manager; asked of one for anyone else. Only one in no recipe and with nothing
  // on the shelf can go: the till says why otherwise.
  protected async remove(material: MaterialCost): Promise<void> {
    if ((await this.approvals.delete('RawMaterial', material.id, material.name)) === 'Applied') {
      await this.load();
    }
  }

  // Saved, then its unit changed when it was: at once, or asked of a manager. Its other changes
  // stay saved when the unit cannot be.
  protected async edit(material: MaterialCost | null): Promise<void> {
    // Locked while a request about it waits for a manager.
    const pending = material && this.pendingOf(material);
    if (pending) {
      this.notify.info(`${material.name}: ${pendingLabel(pending).en.toLowerCase()}, waiting for a manager. It can be changed once that is decided.`);
      return;
    }
    const saved = await firstValueFrom(
      this.dialog
        .open<MaterialDialog, MaterialCost | null, MaterialDialogResult>(MaterialDialog, { data: material, width: '640px', maxWidth: '95vw' })
        .afterClosed(),
    );
    if (!saved) {
      return;
    }
    const { material: details, unitChange } = saved;
    try {
      await firstValueFrom(this.api.saveMaterial(material?.id ?? null, details));
    } catch (error) {
      this.notify.error(error, 'The material could not be saved.');
      return;
    }
    if (material && unitChange) {
      try {
        const result = await firstValueFrom(this.api.changeMaterialUnit(material.id, unitChange));
        if (result.outcome === 'Requested' && result.request) {
          await this.approvals.requested({ outcome: result.outcome, request: result.request });
        } else {
          this.notify.info(`${details.name} saved, counted in ${{ Gram: 'grams', Millilitre: 'millilitres', Piece: 'pieces' }[unitChange.unit]} now.`);
        }
      } catch (error) {
        this.notify.error(null, `${details.name} was saved, but its unit was not changed: ${errorMessage(error, 'please try again.')}`);
      }
    } else {
      this.notify.info(`${details.name} saved.`);
    }
    await this.load();
  }

  // The list as it is, under the template's columns: edited and imported back, or imported into
  // another installation.
  protected async exportExcel(): Promise<void> {
    this.busy.set(true);
    try {
      saveBlob(await firstValueFrom(this.api.exportRawMaterials()), `raw-materials-${todayIso()}.xlsx`);
      this.notify.info('Raw materials exported to Excel. · تم تصدير الخامات إلى إكسل.');
    } catch (error) {
      this.notify.error(error, 'The raw materials could not be exported. · تعذّر تصدير الخامات.');
    } finally {
      this.busy.set(false);
    }
  }

  // A sheet imported in the dialog, which says what it did; the list read again when it changed it.
  protected async importExcel(): Promise<void> {
    const data: SheetImportData = {
      title: { en: 'Import raw materials from Excel', ar: 'استيراد الخامات من إكسل' },
      noun: { one: 'material', many: 'materials', ar: 'الخامة' },
      rules: [
        {
          en: 'A row is the material of its code, else of its name: it is changed as the row says. A new name adds a material.',
          ar: 'الصف يخص الخامة صاحبة الكود، وإلا صاحبة الاسم، فتُعدّل كما في الصف. والاسم الجديد يضيف خامة.',
        },
        { en: 'A blank cell leaves that detail as it is. A unit is Kg, Liter or Piece.', ar: 'الخلية الفارغة تترك البيان كما هو. الوحدة: كيلو أو لتر أو قطعة.' },
        { en: 'Stock on hand is not imported: it comes by purchases and stock counts.', ar: 'الرصيد لا يُستورد: يأتي من المشتريات والجرد.' },
      ],
      templateName: 'raw-materials-template.xlsx',
      template: () => this.api.rawMaterialsTemplate(),
      upload: (file) => this.api.importRawMaterials(file),
    };
    const changed = await firstValueFrom(
      this.dialog.open<SheetImportDialog, SheetImportData, boolean>(SheetImportDialog, { data, width: '760px', maxWidth: '96vw' }).afterClosed(),
    );
    if (changed) {
      await this.load();
    }
  }

  // The directory and the page shown, read again after a change.
  private async load(): Promise<void> {
    await Promise.all([this.loadDirectory(), this.view() === 'directory' ? Promise.resolve() : this.loadPage({ ...this.query(), page: this.pageNumber() })]);
  }

  private async loadDirectory(): Promise<void> {
    this.error.set(null);
    void this.approvals.refresh();
    try {
      this.directory.set(await firstValueFrom(this.api.materialDirectory()));
    } catch (error) {
      this.error.set(errorMessage(error, 'The raw materials could not be loaded. · تعذر تحميل الخامات.'));
    } finally {
      this.loading.set(false);
    }
  }

  // A page: the last one asked for wins, an answer to an older one is dropped.
  private async loadPage(query: MaterialQuery): Promise<void> {
    const ticket = ++this.requested;
    this.pageLoading.set(true);
    this.pageError.set(null);
    try {
      const page = await firstValueFrom(this.api.materialPage(query));
      if (ticket === this.requested) {
        this.result.set(page);
      }
    } catch (error) {
      if (ticket === this.requested) {
        this.pageError.set(errorMessage(error, 'The materials could not be loaded. · تعذر تحميل الخامات.'));
      }
    } finally {
      if (ticket === this.requested) {
        this.pageLoading.set(false);
      }
    }
  }
}
