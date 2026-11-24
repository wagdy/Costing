import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogRef, MatDialogTitle } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { CombosCategory, Menu, MenuCategory, MenuCategoryUsage, MenuSalesApi } from '../../core/costing/menu-sales.api';
import { errorMessage } from '../../core/http/error-message';

// The menu's categories (أقسام المنيو), managed from Menu and from Recipes alike: the cards on both
// pages are these categories (a recipe is under its dish's). Added and renamed in English and
// Arabic (the POS shows the Arabic in Arabic mode) with their order; deleted only when empty, or
// once every item in it (and with them the recipes they sell by) is moved to another. The combo
// offers' category is the system's, kept by Recipes → Combos & offers.

export const isSystemCategory = (category: Pick<MenuCategory, 'name'>): boolean => category.name.toLowerCase() === CombosCategory.toLowerCase();

export interface MenuCategoryFormData {
  category?: MenuCategory;
  // A new one's order, after the last.
  nextOrder?: number;
}

// A category's names and order. Closes with the menu as saved.
@Component({
  selector: 'app-menu-category-form',
  imports: [FormsModule, MatButtonModule, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle, MatFormFieldModule, MatInputModule],
  template: `
    <h2 mat-dialog-title>
      @if (data.category) {
        Edit {{ data.category.name }} <span class="inline-ar">تعديل القسم</span>
      } @else {
        New category <span class="inline-ar">قسم جديد</span>
      }
    </h2>
    <mat-dialog-content>
      <form id="menu-category-form" class="form" (ngSubmit)="save()">
        <mat-form-field>
          <mat-label>English name · الاسم بالإنجليزية</mat-label>
          <input matInput name="name" [(ngModel)]="name" maxlength="100" required cdkFocusInitial placeholder="Grill" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>Arabic name · الاسم بالعربية</mat-label>
          <input matInput name="nameAr" [(ngModel)]="nameAr" maxlength="100" dir="rtl" placeholder="مشويات" />
          <mat-hint>What the POS shows in Arabic · يظهر في نقطة البيع بالعربي</mat-hint>
        </mat-form-field>
        <mat-form-field class="order">
          <mat-label>Sort order · الترتيب</mat-label>
          <input matInput type="number" step="1" name="order" [(ngModel)]="order" />
          <mat-hint>Lower first · الأصغر أولاً</mat-hint>
        </mat-form-field>
      </form>
      @if (problem(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Cancel · إلغاء</button>
      <button mat-flat-button type="submit" form="menu-category-form" [disabled]="saving()">Save · حفظ</button>
    </mat-dialog-actions>
  `,
  styles: `
    .form {
      display: grid;
      gap: 8px;
      min-width: min(400px, 80vw);
    }
    .order {
      max-width: 180px;
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      font-size: 0.8em;
    }
    .error {
      color: var(--mat-sys-error);
    }
  `,
})
export class MenuCategoryFormDialog {
  protected readonly data = inject<MenuCategoryFormData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<MenuCategoryFormDialog, Menu>);
  private readonly api = inject(MenuSalesApi);

  protected name = this.data.category?.name ?? '';
  protected nameAr = this.data.category?.nameAr ?? '';
  protected order: number | null = this.data.category?.displayOrder ?? this.data.nextOrder ?? null;
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);

  protected async save(): Promise<void> {
    const name = this.name.trim();
    if (!name) {
      this.problem.set('Name the category. · اكتب اسم القسم.');
      return;
    }
    const order = this.order === null || `${this.order}` === '' ? null : Math.trunc(Number(this.order));
    this.saving.set(true);
    this.problem.set(null);
    try {
      const nameAr = this.nameAr.trim() || null;
      this.ref.close(
        await firstValueFrom(
          this.data.category ? this.api.saveCategory(this.data.category.id, name, nameAr, order) : this.api.addCategory(name, nameAr, order),
        ),
      );
    } catch (error) {
      this.problem.set(errorMessage(error, 'The category could not be saved. · تعذر حفظ القسم.'));
    } finally {
      this.saving.set(false);
    }
  }
}

export interface MenuCategoryDeleteData {
  category: MenuCategory;
  categories: MenuCategory[];
}

// A category deleted safely: what is in it counted first (its items, deleted ones, the recipes
// they sell by); empty, deleted on a yes; holding any, only into a category chosen, every item
// moved there with its recipe. Closes with the menu as it is after.
@Component({
  selector: 'app-menu-category-delete',
  imports: [FormsModule, MatButtonModule, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle, MatFormFieldModule, MatProgressBarModule, MatSelectModule],
  template: `
    <h2 mat-dialog-title>Delete {{ data.category.name }} <span class="inline-ar">حذف القسم</span></h2>
    <mat-dialog-content>
      @if (loading()) {
        <mat-progress-bar mode="indeterminate" />
      } @else if (usage(); as u) {
        @if (u.isSystem && held()) {
          <p class="blocked">It holds the combo offers, which are kept on Recipes → Combos &amp; offers: it stays.</p>
          <p class="ar" dir="rtl">قسم العروض المجمعة لا يُحذف وفيه عروض.</p>
        } @else if (!held()) {
          <p>{{ data.category.name }} is empty: no items and no recipes. It is deleted at once.</p>
          <p class="ar" dir="rtl">القسم فارغ: لا أصناف ولا وصفات. سيُحذف مباشرة.</p>
        } @else {
          <ul class="counts" aria-label="In it · محتوياته">
            <li><strong>{{ u.items }}</strong> {{ u.items === 1 ? 'item' : 'items' }} on the menu · صنف</li>
            @if (u.deletedItems) {
              <li><strong>{{ u.deletedItems }}</strong> deleted {{ u.deletedItems === 1 ? 'item' : 'items' }} · محذوف</li>
            }
            <li><strong>{{ u.recipes }}</strong> {{ u.recipes === 1 ? 'recipe' : 'recipes' }} · وصفة</li>
          </ul>
          <p>They all move first, so none is left without a category; each recipe stays with its item.</p>
          <p class="ar" dir="rtl">تنتقل كل الأصناف ووصفاتها أولاً إلى القسم المختار، ثم يُحذف القسم.</p>
          <mat-form-field class="target" subscriptSizing="dynamic">
            <mat-label>Move them to · نقلها إلى</mat-label>
            <mat-select [ngModel]="moveTo()" (ngModelChange)="moveTo.set($event)" aria-label="Move them to">
              @for (c of targets(); track c.id) {
                <mat-option [value]="c.id">{{ c.name }}@if (c.nameAr) { · {{ c.nameAr }}}</mat-option>
              }
            </mat-select>
          </mat-form-field>
          @if (!targets().length) {
            <p class="blocked">There is no other category to move them to: add one first. · أضف قسمًا آخر أولاً.</p>
          }
        }
      }
      @if (problem(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Cancel · إلغاء</button>
      <button mat-flat-button type="button" class="danger" (click)="remove()" [disabled]="!canDelete()">
        {{ held() ? 'Move and delete · نقل ثم حذف' : 'Delete · حذف' }}
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .counts {
      margin: 0 0 8px;
      padding-inline-start: 20px;
      line-height: 1.7;
    }
    .ar {
      opacity: 0.8;
      margin-top: -4px;
    }
    .target {
      width: 100%;
      margin-top: 4px;
    }
    .blocked {
      color: #b45309;
    }
    .error {
      color: var(--mat-sys-error);
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      font-size: 0.8em;
    }
    .danger {
      --mat-button-filled-container-color: var(--mat-sys-error);
      --mat-button-filled-label-text-color: var(--mat-sys-on-error);
    }
  `,
})
export class MenuCategoryDeleteDialog {
  protected readonly data = inject<MenuCategoryDeleteData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<MenuCategoryDeleteDialog, Menu>);
  private readonly api = inject(MenuSalesApi);

  protected readonly loading = signal(true);
  protected readonly usage = signal<MenuCategoryUsage | null>(null);
  protected readonly problem = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly moveTo = signal<number | null>(null);

  protected readonly held = computed(() => {
    const u = this.usage();
    return !!u && u.items + u.deletedItems + u.recipes > 0;
  });
  protected readonly targets = computed(() => this.data.categories.filter((c) => c.id !== this.data.category.id && !isSystemCategory(c)));

  constructor() {
    void this.load();
  }

  protected canDelete(): boolean {
    const u = this.usage();
    return !!u && !this.saving() && !(u.isSystem && this.held()) && (!this.held() || this.moveTo() !== null);
  }

  protected async remove(): Promise<void> {
    if (!this.canDelete()) {
      return;
    }
    this.saving.set(true);
    this.problem.set(null);
    try {
      this.ref.close(await firstValueFrom(this.api.deleteCategory(this.data.category.id, this.held() ? this.moveTo() : null)));
    } catch (error) {
      this.problem.set(errorMessage(error, 'The category could not be deleted. · تعذر حذف القسم.'));
    } finally {
      this.saving.set(false);
    }
  }

  private async load(): Promise<void> {
    try {
      this.usage.set(await firstValueFrom(this.api.categoryUsage(this.data.category.id)));
    } catch (error) {
      this.problem.set(errorMessage(error, 'What is in it could not be counted. · تعذر عد محتويات القسم.'));
    } finally {
      this.loading.set(false);
    }
  }
}

// Opens the form: closes with the menu as saved, or undefined.
export function editMenuCategory(dialog: MatDialog, categories: MenuCategory[], category?: MenuCategory): Promise<Menu | undefined> {
  const nextOrder = categories.length ? Math.max(...categories.map((c) => c.displayOrder)) + 1 : 1;
  return firstValueFrom(
    dialog.open<MenuCategoryFormDialog, MenuCategoryFormData, Menu>(MenuCategoryFormDialog, { data: { category, nextOrder }, width: '460px' }).afterClosed(),
  );
}

export function deleteMenuCategory(dialog: MatDialog, category: MenuCategory, categories: MenuCategory[]): Promise<Menu | undefined> {
  return firstValueFrom(
    dialog.open<MenuCategoryDeleteDialog, MenuCategoryDeleteData, Menu>(MenuCategoryDeleteDialog, { data: { category, categories }, width: '480px' }).afterClosed(),
  );
}

export interface ManageCategoriesData {
  // Recipes: says where the kitchen's own sections are kept.
  from: 'menu' | 'recipes';
}

// Manage categories (إدارة الأقسام): every category with its order, names and items, added,
// edited and deleted from one place. Closes with true when anything changed.
@Component({
  selector: 'app-manage-menu-categories',
  imports: [MatButtonModule, MatDialogActions, MatDialogContent, MatDialogTitle, MatIconModule, MatProgressBarModule, MatTooltipModule, RouterLink],
  template: `
    <h2 mat-dialog-title>Manage categories <span class="inline-ar">إدارة الأقسام</span></h2>
    <mat-dialog-content class="content">
      <p class="muted intro">
        The menu's categories: the cards on Menu and on Recipes. The POS and the delivery app show them in this order, by the Arabic name in
        Arabic. <span class="inline-ar">أقسام المنيو كما تظهر في نقطة البيع وتطبيق التوصيل.</span>
      </p>
      @if (loading()) {
        <mat-progress-bar mode="indeterminate" />
      } @else if (error(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      } @else {
        <div class="table-wrap">
          <table class="list" aria-label="Menu categories · أقسام المنيو">
            <thead>
              <tr>
                <th class="num">Order<span class="ar">الترتيب</span></th>
                <th>Category<span class="ar">القسم</span></th>
                <th>Arabic name<span class="ar">بالعربية</span></th>
                <th class="num">Items<span class="ar">الأصناف</span></th>
                <th><span class="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              @for (c of categories(); track c.id) {
                <tr>
                  <td class="num">{{ c.displayOrder }}</td>
                  <td>
                    <strong>{{ c.name }}</strong>
                    @if (system(c)) {
                      <span class="tag">System · النظام</span>
                    }
                  </td>
                  <td dir="rtl">{{ c.nameAr ?? '—' }}</td>
                  <td class="num">{{ c.items }}</td>
                  <td class="actions">
                    @if (!system(c)) {
                      <button mat-icon-button type="button" (click)="edit(c)" [attr.aria-label]="'Edit ' + c.name" matTooltip="Edit · تعديل">
                        <mat-icon>edit</mat-icon>
                      </button>
                      <button mat-icon-button type="button" (click)="remove(c)" [attr.aria-label]="'Delete ' + c.name" matTooltip="Delete · حذف">
                        <mat-icon>delete</mat-icon>
                      </button>
                    }
                  </td>
                </tr>
              } @empty {
                <tr><td colspan="5" class="muted">No categories yet. · لا توجد أقسام بعد.</td></tr>
              }
            </tbody>
          </table>
        </div>
        @if (data.from === 'recipes') {
          <p class="muted small">
            The kitchen's own sections (sauces, staff meals) are apart from these, on
            <a routerLink="/costing/recipes/categories" (click)="close()">Recipes → Categories · أقسام الوصفات</a>.
          </p>
        }
      }
    </mat-dialog-content>
    <mat-dialog-actions>
      <button mat-stroked-button type="button" (click)="add()" [disabled]="loading()"><mat-icon>add</mat-icon> New category · قسم جديد</button>
      <span class="spacer"></span>
      <button mat-flat-button type="button" (click)="close()">Done · تم</button>
    </mat-dialog-actions>
  `,
  styles: `
    .content {
      min-width: min(620px, 86vw);
      max-height: min(72vh, 640px);
    }
    .intro {
      margin: 0 0 12px;
    }
    .list {
      width: 100%;
      border-collapse: collapse;
    }
    .list th,
    .list td {
      padding: 6px 8px;
      border-bottom: 1px solid var(--mat-sys-outline-variant);
      text-align: start;
    }
    .list th {
      font-size: 12px;
      color: var(--mat-sys-on-surface-variant);
    }
    .list .ar {
      display: block;
      font-weight: 400;
      opacity: 0.8;
    }
    .num {
      text-align: end !important;
      font-variant-numeric: tabular-nums;
      width: 64px;
    }
    .actions {
      white-space: nowrap;
      text-align: end !important;
      width: 96px;
    }
    .tag {
      margin-inline-start: 6px;
      padding: 0 8px;
      border-radius: 999px;
      background: var(--mat-sys-surface-container-high);
      font-size: 12px;
    }
    .spacer {
      flex: 1;
    }
    .small {
      font-size: 12px;
    }
    .error {
      color: var(--mat-sys-error);
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      font-size: 0.8em;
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
export class ManageCategoriesDialog {
  protected readonly data = inject<ManageCategoriesData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<ManageCategoriesDialog, boolean>);
  private readonly api = inject(MenuSalesApi);
  private readonly dialog = inject(MatDialog);

  protected readonly categories = signal<MenuCategory[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  private changed = false;

  constructor() {
    void this.load();
  }

  protected system(category: MenuCategory): boolean {
    return isSystemCategory(category);
  }

  protected async add(): Promise<void> {
    this.take(await editMenuCategory(this.dialog, this.categories()));
  }

  protected async edit(category: MenuCategory): Promise<void> {
    this.take(await editMenuCategory(this.dialog, this.categories(), category));
  }

  protected async remove(category: MenuCategory): Promise<void> {
    this.take(await deleteMenuCategory(this.dialog, category, this.categories()));
  }

  protected close(): void {
    this.ref.close(this.changed);
  }

  private take(menu: Menu | undefined): void {
    if (menu) {
      this.changed = true;
      this.categories.set(menu.categories);
    }
  }

  private async load(): Promise<void> {
    try {
      this.categories.set((await firstValueFrom(this.api.menuSummary())).categories);
    } catch (error) {
      this.error.set(errorMessage(error, 'The categories could not be loaded. · تعذر تحميل الأقسام.'));
    } finally {
      this.loading.set(false);
    }
  }
}

// Opens it; resolves once it is closed (true: something changed).
export async function manageMenuCategories(dialog: MatDialog, from: ManageCategoriesData['from']): Promise<boolean> {
  const ref = dialog.open<ManageCategoriesDialog, ManageCategoriesData, boolean>(ManageCategoriesDialog, { data: { from }, width: '720px', maxWidth: '96vw' });
  return (await firstValueFrom(ref.afterClosed())) ?? true;
}
