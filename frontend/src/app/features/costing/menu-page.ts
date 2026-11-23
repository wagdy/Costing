import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { Permissions } from '../../core/auth/permissions';
import { AddOnFlags, Menu, MenuAddOn, MenuImportResult, MenuItem, MenuItemInput, MenuItemsPage, MenuItemsQuery, MenuSalesApi, addOnFlags } from '../../core/costing/menu-sales.api';
import { errorMessage } from '../../core/http/error-message';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { saveBlob } from '../../core/ui/save-blob';
import { FilterOption, FilterSelect } from '../shared/filter-select';
import { SearchField } from '../shared/search-field';
import { SortOption, SortState } from '../shared/smart-search';
import { Pager, PageSize } from '../shared/pager';
import { debounced } from '../shared/debounced';
import { SortControl } from '../shared/sort-control';

type MenuSort = 'menu' | 'code' | 'name' | 'category' | 'price';

const menuSorts: SortOption<MenuSort>[] = [
  { key: 'menu', en: 'Menu order', ar: 'ترتيب المنيو' },
  { key: 'code', en: 'Code', ar: 'الكود' },
  { key: 'name', en: 'Name', ar: 'الاسم' },
  { key: 'category', en: 'Category', ar: 'القسم' },
  { key: 'price', en: 'Selling price', ar: 'سعر البيع', descending: true },
];

export interface MenuItemDialogData {
  item?: MenuItem;
  menu: Menu;
}

// An item's form: its number (its code on every report, given once), names, category, price, its
// sizes each at its own price, and the add-ons it is sold with. Closes with the item as saved.
@Component({
  selector: 'app-menu-item-dialog',
  imports: [FormsModule, MatButtonModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatIconModule, MatInputModule, MatSelectModule],
  template: `
    <h2 mat-dialog-title>
      @if (data.item) {
        {{ data.item.name }} <span class="inline-ar">تعديل صنف</span>
      } @else {
        New item <span class="inline-ar">صنف جديد</span>
      }
    </h2>
    <mat-dialog-content>
      <form id="menu-item-form" class="form" (ngSubmit)="save()">
        <div class="row">
          <mat-form-field class="number">
            <mat-label>Number · رقم الصنف</mat-label>
            <input matInput type="number" min="1" step="1" name="number" [(ngModel)]="number" [disabled]="!!data.item" placeholder="Next" />
            <mat-hint>{{ data.item ? 'Its code on the reports' : 'Blank: the next one' }}</mat-hint>
          </mat-form-field>
          <mat-form-field class="wide">
            <mat-label>Name · الاسم</mat-label>
            <input matInput name="name" [(ngModel)]="name" maxlength="200" required />
          </mat-form-field>
          <mat-form-field class="wide">
            <mat-label>Arabic name · الاسم بالعربي</mat-label>
            <input matInput name="nameAr" [(ngModel)]="nameAr" maxlength="200" dir="rtl" />
          </mat-form-field>
        </div>
        <div class="row">
          <mat-form-field class="wide">
            <mat-label>Category · القسم</mat-label>
            <mat-select name="category" [(ngModel)]="category" required>
              @for (c of data.menu.categories; track c.id) {
                <mat-option [value]="c.name">{{ c.name }}@if (c.nameAr) { · {{ c.nameAr }}}</mat-option>
              }
            </mat-select>
          </mat-form-field>
          <mat-form-field>
            <mat-label>Price · السعر</mat-label>
            <input matInput type="number" min="0" step="0.01" name="price" [(ngModel)]="price" [disabled]="byAddOns || sizes.length > 0" />
            <mat-hint>{{ sizes.length ? 'Each size has its own' : byAddOns ? 'Its add-ons make it' : '' }}</mat-hint>
          </mat-form-field>
        </div>
        <div class="row">
          <mat-checkbox name="byAddOns" [(ngModel)]="byAddOns">Priced by its add-ons · السعر بالإضافات</mat-checkbox>
          <mat-checkbox name="available" [(ngModel)]="available">On sale · متاح</mat-checkbox>
        </div>
        <div class="row">
          <mat-checkbox name="inPos" [(ngModel)]="inPos">Sold on the POS · نقطة البيع</mat-checkbox>
          <mat-checkbox name="inDelivery" [(ngModel)]="inDelivery">Sold on the delivery app · تطبيق التوصيل</mat-checkbox>
        </div>

        <h3>Sizes <span class="inline-ar">الأحجام</span></h3>
        @for (s of sizes; track $index; let i = $index) {
          <div class="row size">
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Size · الحجم</mat-label>
              <input matInput [name]="'size' + i" [(ngModel)]="s.name" maxlength="200" required />
            </mat-form-field>
            <mat-form-field subscriptSizing="dynamic">
              <mat-label>Arabic · بالعربي</mat-label>
              <input matInput [name]="'sizeAr' + i" [(ngModel)]="s.nameAr" maxlength="200" dir="rtl" />
            </mat-form-field>
            <mat-form-field subscriptSizing="dynamic" class="price">
              <mat-label>Price · السعر</mat-label>
              <input matInput type="number" min="0" step="0.01" [name]="'sizePrice' + i" [(ngModel)]="s.price" required />
            </mat-form-field>
            <button mat-icon-button type="button" (click)="sizes.splice(i, 1)" [attr.aria-label]="'Remove the size ' + s.name"><mat-icon>close</mat-icon></button>
          </div>
        }
        <button mat-button type="button" (click)="sizes.push({ name: '', nameAr: null, price: 0 })"><mat-icon>add</mat-icon> Add a size <span class="inline-ar">إضافة حجم</span></button>

        @if (data.menu.addOns.length) {
          <h3>Manage Add-ons <span class="inline-ar">الإضافات</span></h3>
          <mat-form-field class="full">
            <mat-label>Add-ons · الإضافات</mat-label>
            <mat-select name="addOns" [(ngModel)]="addOnIds" multiple>
              @for (a of liveAddOns; track a.id) {
                <mat-option [value]="a.id">A{{ a.id }} · {{ a.name }} · {{ a.price }}</mat-option>
              }
            </mat-select>
            <mat-hint>Each costed by its own recipe with the item · كل إضافة بوصفتها</mat-hint>
          </mat-form-field>
          <div class="row">
            <mat-checkbox name="addOnsRequired" [(ngModel)]="addOnsRequired" [disabled]="!addOnIds.length">
              Required: one at least · إجباري
            </mat-checkbox>
            <mat-checkbox name="addOnsSingle" [(ngModel)]="addOnsSingleChoice" [disabled]="!addOnIds.length">
              One only · اختيار واحد
            </mat-checkbox>
          </div>
        }
      </form>
      @if (error(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close>Cancel</button>
      <button mat-flat-button type="submit" form="menu-item-form" [disabled]="saving()">Save · حفظ</button>
    </mat-dialog-actions>
  `,
  styles: `
    .form {
      display: grid;
      gap: 4px;
      min-width: min(640px, 80vw);
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;
    }
    .wide {
      flex: 1 1 200px;
    }
    .number {
      width: 140px;
    }
    .price {
      width: 120px;
    }
    .full {
      width: 100%;
    }
    h3 {
      margin: 12px 0 4px;
      font: var(--mat-sys-title-small);
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      margin-left: 6px;
    }
    .error {
      color: var(--mat-sys-error);
    }
  `,
})
export class MenuItemDialog {
  protected readonly data = inject<MenuItemDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<MenuItemDialog, MenuItem>);
  private readonly api = inject(MenuSalesApi);

  protected number: number | null = this.data.item?.id ?? null;
  protected name = this.data.item?.name ?? '';
  protected nameAr = this.data.item?.nameAr ?? '';
  protected category = this.data.item?.category ?? this.data.menu.categories[0]?.name ?? '';
  protected price = this.data.item?.price ?? 0;
  protected byAddOns = this.data.item?.isPriceBasedOnAddons ?? false;
  protected available = this.data.item?.isAvailable ?? true;
  protected sizes = (this.data.item?.sizes ?? []).map((s) => ({ name: s.name, nameAr: s.nameAr, price: s.price }));
  protected addOnIds = [...(this.data.item?.addOnIds ?? [])];
  protected inPos = this.data.item?.availableInPos ?? true;
  protected inDelivery = this.data.item?.availableInDelivery ?? true;
  protected addOnsRequired = this.data.item?.addOnsRequired ?? false;
  protected addOnsSingleChoice = this.data.item?.addOnsSingleChoice ?? false;
  protected readonly liveAddOns = this.data.menu.addOns.filter((a) => !a.isDeleted || this.addOnIds.includes(a.id));
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async save(): Promise<void> {
    this.saving.set(true);
    this.error.set(null);
    const input: MenuItemInput = {
      number: this.number ? Number(this.number) : null,
      name: this.name.trim(),
      nameAr: this.nameAr.trim() || null,
      category: this.category,
      price: Number(this.price) || 0,
      isPriceBasedOnAddons: this.byAddOns,
      isAvailable: this.available,
      sizes: this.sizes.map((s) => ({ name: s.name.trim(), nameAr: s.nameAr?.trim() || null, price: Number(s.price) || 0 })),
      addOnIds: this.addOnIds,
      availableInPos: this.inPos,
      availableInDelivery: this.inDelivery,
      addOnsRequired: this.addOnIds.length > 0 && this.addOnsRequired,
      addOnsSingleChoice: this.addOnIds.length > 0 && this.addOnsSingleChoice,
    };
    try {
      const saved = await firstValueFrom(this.data.item ? this.api.saveItem(this.data.item.id, input) : this.api.addItem(input));
      this.ref.close(saved);
    } catch (error) {
      this.error.set(errorMessage(error, 'The item could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }
}

// The menu (قائمة الطعام) the recipes sell by and the sales name: its categories, its items with
// their sizes, and the add-ons. An item's number is its code on every report (6101, a size of it
// 6101-2, an add-on A3). Kept here, or imported from a sheet: a point of sale's export, its columns
// named as the template's. A deleted item leaves the menu; its recipe and its sales stay.
@Component({
  selector: 'app-menu-page',
  imports: [
    FilterSelect,
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSlideToggleModule,
    MatTooltipModule,
    MoneyPipe,
    Pager,
    RouterLink,
    SearchField,
    SortControl,
  ],
  template: `
    <div class="toolbar smart no-print">
      <app-search-field [(value)]="query" label="Search the menu" placeholder="Name, Arabic name or code: every category · البحث في كل الأقسام" />
      @if (view() !== 'directory') {
        <div class="pills">
          @if (view() === 'list') {
            <app-filter-select label="Category · القسم" icon="category" [options]="categoryFilters()" [value]="category()" (valueChange)="openCategory($event)" />
          }
          <app-sort-control [options]="sorts" [(sort)]="sort" />
        </div>
      }
    </div>
    <div class="toolbar no-print">
      @if (view() !== 'directory') {
        <button mat-stroked-button type="button" class="back" (click)="backToCategories()"><mat-icon>arrow_back</mat-icon> Categories · الأقسام</button>
        <span class="muted shown-count" role="status">{{ viewLabel() }}: {{ result()?.total ?? 0 }}<span class="inline-ar">صنف</span></span>
      } @else {
        <span class="muted shown-count">{{ liveCount() }} items in {{ (menu()?.categories ?? []).length }} categories<span class="inline-ar">صنف</span></span>
      }
      <mat-slide-toggle class="show-deleted" [checked]="showDeleted()" (change)="showDeleted.set($event.checked)" [disabled]="!result()?.deleted && !deletedCount()">
        Show deleted · المحذوفة ({{ deletedCount() }})
      </mat-slide-toggle>
      <span class="spacer"></span>
      @if (canChange) {
        <button mat-stroked-button (click)="template()"><mat-icon>download</mat-icon> Template <span class="inline-ar">النموذج</span></button>
        <button mat-stroked-button type="button" (click)="picker.click()" [disabled]="busy()"><mat-icon>upload_file</mat-icon> Import <span class="inline-ar">استيراد</span></button>
        <input #picker type="file" accept=".xlsx" (change)="import($event)" hidden aria-label="The menu's sheet" />
        <button mat-flat-button (click)="edit()" [disabled]="!menu()?.categories?.length"><mat-icon>add</mat-icon> New item <span class="inline-ar">صنف جديد</span></button>
      }
    </div>

    @if (imported(); as result) {
      <div class="note" role="status">
        <strong>{{ result.added }} added, {{ result.updated }} changed, {{ result.categoriesAdded }} new categories.</strong>
        @for (s of result.skipped; track s.row) {
          <div class="muted small">Row {{ s.row }}{{ s.name ? ' · ' + s.name : '' }}: {{ s.reason }}</div>
        }
      </div>
    }

    @if (loading() || pageLoading()) {
      <mat-progress-bar mode="indeterminate" />
    }
    @if (loading()) {
      <!-- Loading · جاري التحميل -->
    } @else if (error(); as message) {
      <p class="error" role="alert">{{ message }}</p>
    } @else if (menu(); as m) {
      @if (view() === 'directory') {
      <!-- The categories the page opens on: one tap shows that category's items, 25 a page. -->
      <div class="directory" aria-label="Menu categories · أقسام المنيو">
        <button type="button" class="dir-card all" (click)="openCategory(All)">
          <strong>All items · كل الأصناف</strong>
          <span class="count">{{ liveCount() }} items, 25 a page</span>
        </button>
        @for (c of m.categories; track c.id) {
          <button type="button" class="dir-card" (click)="openCategory(c.name)" [attr.aria-label]="c.name + ', ' + c.items + ' items'">
            <strong>{{ c.name }}</strong>
            @if (c.nameAr) {
              <span class="ar-name" dir="rtl">{{ c.nameAr }}</span>
            }
            <span class="count">{{ c.items }} {{ c.items === 1 ? 'item' : 'items' }} · {{ c.items }} صنف</span>
          </button>
        }
      </div>
      <section class="categories" aria-label="Categories">
        @for (c of m.categories; track c.id) {
          <span class="chip">
            {{ c.name }}@if (c.nameAr) {<span class="inline-ar">{{ c.nameAr }}</span>}
            <span class="count">{{ c.items }}</span>
            @if (canChange) {
              <button mat-icon-button class="mini" (click)="renameCategory(c.id, c.name, c.nameAr)" [attr.aria-label]="'Rename ' + c.name"><mat-icon>edit</mat-icon></button>
              @if (!c.items) {
                <button mat-icon-button class="mini" (click)="deleteCategory(c.id, c.name)" [attr.aria-label]="'Delete ' + c.name"><mat-icon>close</mat-icon></button>
              }
            }
          </span>
        }
        @if (canChange) {
          <button mat-button (click)="addCategory()"><mat-icon>add</mat-icon> Category <span class="inline-ar">قسم</span></button>
        }
      </section>
      } @else if (pageError(); as message) {
        <p class="error" role="alert">{{ message }} <button mat-button type="button" (click)="reloadPage()">Try again · إعادة المحاولة</button></p>
      } @else {
      <div class="table-wrap">
        <table class="grid" aria-label="Menu items">
          <thead>
            <tr>
              <th>Code<span class="ar">الكود</span></th>
              <th>Item<span class="ar">الصنف</span></th>
              <th>Category<span class="ar">القسم</span></th>
              <th class="num">Price<span class="ar">السعر</span></th>
              <th>Sizes<span class="ar">الأحجام</span></th>
              <th>Add-ons<span class="ar">الإضافات</span></th>
              <th><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (item of result()?.items ?? []; track item.id) {
              <tr [class.voided]="item.isDeleted">
                <td class="code">{{ item.id }}</td>
                <td>
                  <strong>{{ item.name }}</strong>
                  @if (item.nameAr) {
                    <div class="muted small" dir="rtl">{{ item.nameAr }}</div>
                  }
                  @if (!item.isAvailable) {
                    <span class="tag warn">Not on sale<span class="ar">غير متاح</span></span>
                  }
                  @if (item.isDeleted) {
                    <span class="tag bad">Deleted<span class="ar">محذوف</span></span>
                  }
                  @if (item.comboOfferId) {
                    <span class="tag">Combo<span class="ar">عرض مجمع</span></span>
                  }
                </td>
                <td>{{ item.category }}</td>
                <td class="num">{{ item.isPriceBasedOnAddons ? 'By add-ons' : item.sizes.length ? '—' : (item.price | money) }}</td>
                <td>
                  @for (s of item.sizes; track s.id) {
                    <div class="small">{{ item.id }}-{{ s.id }} · {{ s.name }} · {{ s.price | money }}</div>
                  } @empty {
                    <span class="muted">—</span>
                  }
                </td>
                <td class="small">{{ addOnNames(item) }}</td>
                <td class="num actions">
                  @if (item.comboOfferId) {
                    <a mat-icon-button routerLink="/costing/recipes/combos" [attr.aria-label]="'Change ' + item.name + ' on Combos & offers'"
                      matTooltip="A combo: changed on Recipes → Combos & offers · يُعدل من العروض المجمعة"><mat-icon>lunch_dining</mat-icon></a>
                  } @else if (canChange) {
                    @if (item.isDeleted) {
                      <button mat-icon-button (click)="restore(item)" [attr.aria-label]="'Restore ' + item.name" matTooltip="Restore · استعادة"><mat-icon>restore</mat-icon></button>
                    } @else {
                      <button mat-icon-button (click)="edit(item)" [attr.aria-label]="'Edit ' + item.name" matTooltip="Edit · تعديل"><mat-icon>edit</mat-icon></button>
                      <button mat-icon-button (click)="remove(item)" [attr.aria-label]="'Delete ' + item.name" matTooltip="Delete · حذف"><mat-icon>delete</mat-icon></button>
                    }
                  }
                </td>
              </tr>
            } @empty {
              @if (result()) {
                <tr>
                  <td colspan="7" class="empty">
                    No items here. Add categories, then items, or import the menu from its sheet.
                    <span class="note-ar" lang="ar" dir="rtl">لا توجد أصناف هنا. أضف الأقسام ثم الأصناف، أو استورد القائمة من ملف Excel.</span>
                  </td>
                </tr>
              }
            }
          </tbody>
        </table>
      </div>
      @if (result(); as r) {
        <app-pager [page]="r.page" [pageSize]="r.pageSize" [total]="r.total" (go)="pageNumber.set($event)" />
      }
      }

      <h2 class="section">Add-ons <span class="inline-ar">الإضافات</span></h2>
      <div class="table-wrap narrow">
        <table class="grid" aria-label="Add-ons">
          <thead>
            <tr>
              <th>Code<span class="ar">الكود</span></th>
              <th>Add-on<span class="ar">الإضافة</span></th>
              <th class="num">Price<span class="ar">السعر</span></th>
              <th>Sold on<span class="ar">البيع</span></th>
              <th><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (a of m.addOns; track a.id) {
              <tr [class.voided]="a.isDeleted">
                <td class="code">A{{ a.id }}</td>
                <td>{{ a.name }}@if (a.nameAr) {<span class="inline-ar">{{ a.nameAr }}</span>}</td>
                <td class="num">{{ a.price | money }}</td>
                <td class="sold-on">
                  @if (!a.isDeleted && canChange) {
                    <button type="button" class="flag" [class.on]="a.isAvailable !== false" (click)="flipAddOn(a, 'isAvailable')"
                      [attr.aria-pressed]="a.isAvailable !== false">On sale</button>
                    <button type="button" class="flag" [class.on]="a.availableInPos !== false" (click)="flipAddOn(a, 'availableInPos')"
                      [attr.aria-pressed]="a.availableInPos !== false">POS</button>
                    <button type="button" class="flag" [class.on]="a.availableInDelivery !== false"
                      (click)="flipAddOn(a, 'availableInDelivery')" [attr.aria-pressed]="a.availableInDelivery !== false">App</button>
                  } @else if (!a.isDeleted) {
                    <!-- Read only: where it is sold, as labels. -->
                    <span class="flag" [class.on]="a.isAvailable !== false">On sale</span>
                    <span class="flag" [class.on]="a.availableInPos !== false">POS</span>
                    <span class="flag" [class.on]="a.availableInDelivery !== false">App</span>
                  }
                </td>
                <td class="num actions">
                  @if (canChange) {
                    @if (a.isDeleted) {
                      <button mat-icon-button (click)="restoreAddOn(a)" [attr.aria-label]="'Restore ' + a.name"><mat-icon>restore</mat-icon></button>
                    } @else {
                      <button mat-icon-button (click)="editAddOn(a)" [attr.aria-label]="'Edit ' + a.name"><mat-icon>edit</mat-icon></button>
                      <button mat-icon-button (click)="deleteAddOn(a)" [attr.aria-label]="'Delete ' + a.name"><mat-icon>delete</mat-icon></button>
                    }
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="4" class="empty">No add-ons. <span class="inline-ar">لا توجد إضافات.</span></td></tr>
            }
          </tbody>
        </table>
      </div>
      @if (canChange) {
        <button mat-button (click)="editAddOn()"><mat-icon>add</mat-icon> Add-on <span class="inline-ar">إضافة</span></button>
      }

      <p class="note">
        <span class="note-ar" lang="ar" dir="rtl">رقم الصنف هو كوده في كل التقارير، وحجم منه برقم الصنف ورقم الحجم. الوصفة تُربط بالصنف أو بحجمه أو بالإضافة، وكل بيع يخصم المخزون بها. الصنف المحذوف يخرج من القائمة وتبقى وصفته ومبيعاته.</span>
        An item's number is its code on every report; a size of it, the item's and the size's. A recipe sells by an item, a size of it or an
        add-on, and every sale takes its stock by it. A deleted item leaves the menu; its recipe and its sales stay.
      </p>
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    .sold-on { white-space: nowrap; }
    .flag { border: 1px solid #cbd5e1; background: #fff; color: #64748b; border-radius: 999px; padding: 2px 8px; margin-inline-end: 4px; font: inherit; font-size: 12px; cursor: pointer; text-decoration: line-through; }
    .flag.on { border-color: #16a34a; background: #f0fdf4; color: #166534; text-decoration: none; }
    span.flag { cursor: default; display: inline-block; }
    .search {
      width: 240px;
    }
    .categories {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-bottom: 12px;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 4px 2px 12px;
      border-radius: 999px;
      border: 1px solid var(--app-line);
      background: var(--mat-sys-surface-container-lowest);
      font: var(--mat-sys-label-large);
    }
    .count {
      padding: 0 6px;
      border-radius: 999px;
      background: var(--mat-sys-surface-container-high);
      font: var(--mat-sys-label-small);
    }
    .mini {
      --mat-icon-button-state-layer-size: 28px;
      width: 28px;
      height: 28px;
      padding: 2px;
    }
    .mini mat-icon {
      font-size: 16px;
      width: 16px;
      height: 16px;
    }
    .section {
      margin: 20px 0 8px;
      font: var(--mat-sys-title-medium);
    }
    .narrow {
      max-width: 640px;
    }
    tr.voided td {
      opacity: 0.6;
    }
    .small {
      font-size: 0.85em;
    }
  `,
})
export class MenuPage {
  private readonly api = inject(MenuSalesApi);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  protected readonly canChange = inject(AuthService).can(Permissions.InventoryManage);

  protected readonly menu = signal<Menu | null>(null);
  protected readonly loading = signal(true);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly imported = signal<MenuImportResult | null>(null);
  protected readonly query = signal('');
  protected readonly category = signal('');
  protected readonly sorts = menuSorts;
  protected readonly sort = signal<SortState<MenuSort>>({ key: 'menu', direction: 1 });

  // The categories the page opens on, then a page of the category, the search or the deleted
  // items: the server pages them, so the screen never holds the whole menu.
  protected readonly All = '*';
  protected readonly result = signal<MenuItemsPage | null>(null);
  protected readonly pageLoading = signal(false);
  protected readonly pageError = signal<string | null>(null);
  protected readonly showDeleted = signal(false);
  protected readonly pageNumber = signal(1);
  private readonly searchTerm = debounced(this.query);
  private readonly deletedKnown = signal(0);

  protected readonly view = computed<'directory' | 'list' | 'search' | 'deleted'>(() =>
    this.showDeleted() ? 'deleted' : this.searchTerm().trim() ? 'search' : this.category() ? 'list' : 'directory',
  );
  protected readonly liveCount = computed(() => (this.menu()?.categories ?? []).reduce((n, c) => n + c.items, 0));
  protected readonly deletedCount = computed(() => this.result()?.deleted ?? this.deletedKnown());
  protected readonly viewLabel = computed(() => {
    switch (this.view()) {
      case 'deleted':
        return 'Deleted items · المحذوفة';
      case 'search':
        return 'Found in every category · نتائج البحث';
      default:
        return this.category() === this.All ? 'All items · كل الأصناف' : this.category();
    }
  });

  protected readonly categoryFilters = computed<FilterOption[]>(() => [
    { value: this.All, label: 'All · الكل', count: this.liveCount() },
    ...(this.menu()?.categories ?? []).map((c) => ({ value: c.name, label: c.name, count: c.items })),
  ]);

  private readonly itemsQuery = computed<MenuItemsQuery>(() => {
    const view = this.view();
    const category = this.category();
    return {
      category: view === 'list' && category !== this.All ? category : undefined,
      search: this.searchTerm().trim() || undefined,
      deleted: view === 'deleted' || undefined,
      sort: this.sort().key,
      descending: this.sort().direction === -1 || undefined,
      pageSize: PageSize,
    };
  });
  private requested = 0;
  private lastQuery = '';

  constructor() {
    void this.load();
    // The page shown, asked for whenever what is shown changes; another category, search or sort
    // starts at its first page.
    effect(() => {
      const query = this.itemsQuery();
      const page = this.pageNumber();
      const key = JSON.stringify(query);
      if (key !== this.lastQuery) {
        this.lastQuery = key;
        if (page !== 1) {
          untracked(() => this.pageNumber.set(1));
          return;
        }
      }
      if (this.view() === 'directory') {
        return;
      }
      untracked(() => void this.loadPage({ ...query, page }));
    });
  }

  protected openCategory(name: string): void {
    this.query.set('');
    this.showDeleted.set(false);
    this.category.set(name);
  }

  protected backToCategories(): void {
    this.query.set('');
    this.showDeleted.set(false);
    this.category.set('');
  }

  protected reloadPage(): void {
    void this.loadPage({ ...this.itemsQuery(), page: this.pageNumber() });
  }

  protected addOnNames(item: MenuItem): string {
    const names = new Map((this.menu()?.addOns ?? []).map((a) => [a.id, a.name]));
    return item.addOnIds.map((id) => names.get(id) ?? `A${id}`).join(', ') || '—';
  }

  protected async edit(item?: MenuItem): Promise<void> {
    const saved = await firstValueFrom(
      this.dialog.open(MenuItemDialog, { data: { item, menu: this.menu()! } satisfies MenuItemDialogData, autoFocus: 'first-tabbable' }).afterClosed(),
    );
    if (saved) {
      this.notify.info(`${saved.name} saved, as ${saved.id}.`);
      await this.load();
    }
  }

  protected async remove(item: MenuItem): Promise<void> {
    if (!confirm(`Delete ${item.name} from the menu? Its recipe and its sales stay.`)) {
      return;
    }
    await this.run(() => firstValueFrom(this.api.deleteItem(item.id)), `${item.name} is off the menu.`);
  }

  protected async restore(item: MenuItem): Promise<void> {
    await this.run(() => firstValueFrom(this.api.restoreItem(item.id)), `${item.name} is back on the menu.`);
  }

  protected async addCategory(): Promise<void> {
    const name = prompt('The new category’s name · اسم القسم')?.trim();
    if (name) {
      await this.run(() => firstValueFrom(this.api.addCategory(name, null)), `${name} added.`);
    }
  }

  protected async renameCategory(id: number, current: string, currentAr: string | null): Promise<void> {
    const name = prompt('The category’s name · اسم القسم', current)?.trim();
    if (!name) {
      return;
    }
    const nameAr = prompt('Its Arabic name · الاسم بالعربي', currentAr ?? '')?.trim() || null;
    await this.run(() => firstValueFrom(this.api.saveCategory(id, name, nameAr, null)), `${name} saved.`);
  }

  protected async deleteCategory(id: number, name: string): Promise<void> {
    await this.run(() => firstValueFrom(this.api.deleteCategory(id)), `${name} deleted.`);
  }

  protected async editAddOn(addOn?: MenuAddOn): Promise<void> {
    const name = prompt('The add-on’s name · اسم الإضافة', addOn?.name ?? '')?.trim();
    if (!name) {
      return;
    }
    const price = Number(prompt('Its price · السعر', String(addOn?.price ?? 0)));
    if (!Number.isFinite(price) || price < 0) {
      this.notify.error(null, 'A price is a number, 0 or more.');
      return;
    }
    await this.run(
      () => firstValueFrom(addOn ? this.api.saveAddOn(addOn.id, name, addOn.nameAr, price, addOnFlags(addOn)) : this.api.addAddOn(name, null, price)),
      `${name} saved.`,
    );
  }

  // On sale or off for a while, on the POS, on the delivery app: one tap, the rest kept.
  protected async flipAddOn(addOn: MenuAddOn, flag: keyof AddOnFlags): Promise<void> {
    const flags = addOnFlags(addOn);
    flags[flag] = !flags[flag];
    await this.run(() => firstValueFrom(this.api.saveAddOn(addOn.id, addOn.name, addOn.nameAr, addOn.price, flags)), `${addOn.name} saved.`);
  }

  protected async deleteAddOn(addOn: MenuAddOn): Promise<void> {
    await this.run(() => firstValueFrom(this.api.deleteAddOn(addOn.id)), `${addOn.name} is off the menu.`);
  }

  protected async restoreAddOn(addOn: MenuAddOn): Promise<void> {
    await this.run(() => firstValueFrom(this.api.restoreAddOn(addOn.id)), `${addOn.name} is back.`);
  }

  protected async template(): Promise<void> {
    try {
      saveBlob(await firstValueFrom(this.api.menuTemplate()), 'menu-template.xlsx');
    } catch (error) {
      this.notify.error(error, 'The template could not be downloaded.');
    }
  }

  protected async import(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) {
      return;
    }
    this.busy.set(true);
    try {
      this.imported.set(await firstValueFrom(this.api.importMenu(file)));
      await this.load();
    } catch (error) {
      this.notify.error(error, 'The sheet could not be imported.');
    } finally {
      this.busy.set(false);
    }
  }

  private async run(action: () => Promise<unknown>, done: string): Promise<void> {
    try {
      await action();
      this.notify.info(done);
      await this.load();
    } catch (error) {
      this.notify.error(error, 'It could not be saved.');
    }
  }

  // The categories (with their counts) and the add-ons; and the page shown, after a change.
  private async load(): Promise<void> {
    try {
      this.menu.set(await firstValueFrom(this.api.menuSummary()));
      this.error.set(null);
      if (!this.result()) {
        // How many are deleted, for the toggle, before any page is asked for.
        const deleted = await firstValueFrom(this.api.menuItems({ deleted: true, pageSize: 1 }));
        this.deletedKnown.set(deleted.total);
      }
    } catch (error) {
      this.error.set(errorMessage(error, 'The menu could not be loaded. · تعذر تحميل المنيو.'));
    } finally {
      this.loading.set(false);
    }
    if (this.view() !== 'directory') {
      this.reloadPage();
    }
  }

  // A page: the last one asked for wins.
  private async loadPage(query: MenuItemsQuery): Promise<void> {
    const ticket = ++this.requested;
    this.pageLoading.set(true);
    this.pageError.set(null);
    try {
      const page = await firstValueFrom(this.api.menuItems(query));
      if (ticket === this.requested) {
        this.result.set(page);
        this.deletedKnown.set(page.deleted);
      }
    } catch (error) {
      if (ticket === this.requested) {
        this.pageError.set(errorMessage(error, 'The menu items could not be loaded. · تعذر تحميل الأصناف.'));
      }
    } finally {
      if (ticket === this.requested) {
        this.pageLoading.set(false);
      }
    }
  }
}
