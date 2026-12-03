import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSelectModule } from '@angular/material/select';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { Permissions } from '../../core/auth/permissions';
import { CostStatus, CostingApi, ApprovalRequest, MaterialCost, RecipeCategory, RecipeCostCard, statusLabels } from '../../core/costing/costing.api';
import { CostingAccess } from '../../core/costing/costing-tabs';
import { IntelligenceApi } from '../../core/costing/intelligence.api';
import { MenuCategory, MenuSalesApi } from '../../core/costing/menu-sales.api';
import { errorMessage } from '../../core/http/error-message';
import {
  bindViewState,
  boolParam,
  enumParam,
  nullableNumParam,
  nullableStrParam,
  numParam,
  sortParam,
  strParam,
} from '../../core/navigation/view-state';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { saveBlob } from '../../core/ui/save-blob';
import { AddToMenuData, AddToMenuDialog } from './add-to-menu-dialog';
import { Approvals, pendingLabel } from './approvals';
import { showBulkSwap } from './bulk-swap-dialog';
import { MaterialPicker } from './material-picker';
import { periodDays } from './period-bar';
import { todayIso } from './financials';
import { recipeSheetRules } from './recipe-sheet-rules';
import { SheetImportData, SheetImportDialog } from './sheet-import-dialog';
import { FilterOption, FilterSelect } from '../shared/filter-select';
import { SearchField } from '../shared/search-field';
import { SortOption, SortState, smartMatch } from '../shared/smart-search';
import { Pager, PageSize, pageOf } from '../shared/pager';
import { debounced } from '../shared/debounced';
import { SortControl } from '../shared/sort-control';
import { InfoTip } from './info-tip';
import { deleteMenuCategory, editMenuCategory, isSystemCategory, manageMenuCategories } from './menu-categories';

// What the table shows: the recipes (all, on the menu, off it), the menu items still without
// one, or the deleted ones.
export type RecipesView = 'active' | 'linked' | 'standalone' | 'unrecipied' | 'deleted';

// The columns the table sorts by, and what else the sort menu offers.
export type RecipeSort = 'recipe' | 'category' | 'cost' | 'foodCost' | 'price' | 'margin';

const recipeSorts: SortOption<RecipeSort>[] = [
  { key: 'recipe', en: 'Name', ar: 'الاسم' },
  { key: 'category', en: 'Category', ar: 'القسم' },
  { key: 'cost', en: 'Cost per portion', ar: 'تكلفة الحصة', descending: true },
  { key: 'price', en: 'Selling price', ar: 'سعر البيع', descending: true },
  { key: 'foodCost', en: 'Food cost %', ar: 'نسبة التكلفة', descending: true },
  { key: 'margin', en: 'Profit margin', ar: 'هامش الربح', descending: true },
];

// The recipes: each with what it is linked to on the menu (or that it is off the menu), what a
// portion costs against its price, and View, Edit and Delete. Deleting marks it deleted: it stays
// for the record and can be restored. A menu item with no recipe yet is a click from one. To and
// from Excel: every recipe a row per ingredient, the ingredient chosen from a dropdown that says
// its unit; a sheet imported replaces the recipes it names, and says what each costs now. A recipe
// off the menu is put on it from here (Add to menu · إضافة للمنيو), one or all those shown: a menu
// item of its name, linked to it, so selling it on Sales takes its stock by the recipe.
@Component({
  selector: 'app-recipes-page',
  imports: [
    InfoTip,
    DatePipe,
    DecimalPipe,
    FilterSelect,
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MatSelectModule,
    MatTooltipModule,
    MaterialPicker,
    MoneyPipe,
    Pager,
    RouterLink,
    SearchField,
    SortControl,
  ],
  template: `
    <div class="toolbar smart">
      <app-search-field [(value)]="search" placeholder="Name, Arabic name, category or menu item · الاسم أو القسم" />
      <div class="pills">
        <app-filter-select label="Show · عرض" icon="link" [options]="viewFilters()" [value]="view()" (valueChange)="view.set($any($event))" />
        @if (view() !== 'unrecipied' && view() !== 'deleted') {
          <app-filter-select label="Cost · التكلفة" icon="monitoring" [options]="statusFilters" [value]="status()" (valueChange)="status.set($any($event))" />
          <app-sort-control [options]="sorts" [(sort)]="sort" />
        }
        @if (view() !== 'unrecipied') {
          <button mat-stroked-button type="button" class="advanced-toggle" (click)="toggleAdvanced()" [attr.aria-expanded]="advanced()"
            aria-controls="advanced-filters">
            <mat-icon>tune</mat-icon> Advanced filters · فلاتر متقدمة
            @if (activeAdvanced()) {
              <span class="count" [attr.aria-label]="activeAdvanced() + ' on'">{{ activeAdvanced() }}</span>
            }
          </button>
        }
      </div>
    </div>
    @if (advanced() && view() !== 'unrecipied') {
      <section id="advanced-filters" class="advanced" aria-label="Advanced filters">
        <mat-form-field subscriptSizing="dynamic" class="section">
          <mat-label>Kitchen section · قسم المطبخ</mat-label>
          <mat-select [value]="category()" (valueChange)="category.set($event)" aria-label="Kitchen section">
            @for (o of categoryFilters(); track o.value) {
              <mat-option [value]="o.value">{{ o.label }} ({{ o.count }})</mat-option>
            }
          </mat-select>
        </mat-form-field>
        <div class="contains">
          <app-material-picker [materials]="materials()" [value]="containsId()" (valueChange)="setContains($event)"
            label="Contains item · يحتوي على خامة/مصنّع" />
          <app-info-tip tip="rfContains" />
        </div>
        <mat-form-field subscriptSizing="dynamic" class="figure">
          <mat-label>Food cost above · التكلفة أعلى من</mat-label>
          <input matInput type="number" min="0" step="any" [ngModel]="minFoodCost()" (ngModelChange)="minFoodCost.set(number($event))"
            aria-label="Food cost above" />
          <span matTextSuffix>%</span>
        </mat-form-field>
        <mat-form-field subscriptSizing="dynamic" class="figure">
          <mat-label>Cost a portion from · من</mat-label>
          <input matInput type="number" min="0" step="any" [ngModel]="minCost()" (ngModelChange)="minCost.set(number($event))" aria-label="Cost a portion from" />
        </mat-form-field>
        <mat-form-field subscriptSizing="dynamic" class="figure to">
          <mat-label>to · إلى</mat-label>
          <input matInput type="number" min="0" step="any" [ngModel]="maxCost()" (ngModelChange)="maxCost.set(number($event))" aria-label="Cost a portion to" />
        </mat-form-field>
        @if (canSeeBurdened()) {
          <div class="net">
            <mat-form-field subscriptSizing="dynamic" class="figure">
              <mat-label>Net margin below · الهامش الصافي أقل من</mat-label>
              <input matInput type="number" step="any" [ngModel]="maxNetMargin()" (ngModelChange)="setNetMargin(number($event))" aria-label="Net margin below" />
              <span matTextSuffix>%</span>
            </mat-form-field>
            <app-info-tip tip="rfNetMargin" />
          </div>
        }
        <button mat-button type="button" (click)="clearAdvanced()" [disabled]="!activeAdvanced()"><mat-icon>filter_alt_off</mat-icon> Clear · مسح</button>
        @if (advancedNote(); as note) {
          <p class="muted small note">{{ note }}</p>
        }
      </section>
    }
    <div class="toolbar">
      @if (canSeeBurdened()) {
        <a mat-button class="burdened-link" routerLink="/costing/intelligence/burdened"
          matTooltip="Each dish's food, labor and overheads, and its true net profit">
          <mat-icon>layers</mat-icon> Burdened plate cost <span class="inline-ar">التكلفة الكلية للطبق</span>
        </a>
      }
      <span class="spacer"></span>
      @if (canManageCategories()) {
        <button mat-stroked-button type="button" class="manage" (click)="manageCategories()"
          matTooltip="The menu's categories, the cards below: add, rename, delete">
          <mat-icon>category</mat-icon> Manage categories <span class="inline-ar">إدارة الأقسام</span>
        </button>
      }
      @if (canSwap()) {
        <button mat-stroked-button class="swap" (click)="bulkSwap()" [disabled]="busy()"
          matTooltip="Replace one item with another in every recipe that uses it, at once">
          <mat-icon>swap_horiz</mat-icon> Bulk swap material <span class="inline-ar">استبدال خامة شامل</span>
        </button>
      }
      @if (canAddToMenu() && toMenu().length) {
        <button mat-stroked-button class="to-menu" (click)="addToMenu(toMenu())" [disabled]="busy()"
          matTooltip="Each standalone recipe shown becomes a menu item, sold on Sales by its recipe">
          <mat-icon>restaurant_menu</mat-icon> Add {{ toMenu().length }} to menu <span class="inline-ar">إضافة للمنيو</span>
        </button>
      }
      <button mat-stroked-button (click)="exportExcel()" [disabled]="busy()">
        <mat-icon>download</mat-icon> Export Excel <span class="inline-ar">تصدير إلى إكسل</span>
      </button>
      <button mat-stroked-button (click)="importExcel()" [disabled]="busy()">
        <mat-icon>upload_file</mat-icon> Import Excel <span class="inline-ar">استيراد من إكسل</span>
      </button>
      <a mat-flat-button class="create" routerLink="new"><mat-icon>add</mat-icon> Create New Recipe</a>
    </div>
    @if (busy()) {
      <mat-progress-bar mode="indeterminate" />
    }
    @if (!loading() && !error()) {
      <p class="muted counts">
        {{ counts().recipes }} {{ counts().recipes === 1 ? 'recipe' : 'recipes' }}: {{ counts().linked }} linked to the menu,
        {{ counts().standalone }} off it.
        @if (counts().unrecipied) {
          <a href="" (click)="$event.preventDefault(); view.set('unrecipied')">{{ counts().unrecipied }} menu {{ counts().unrecipied === 1 ? 'item has' : 'items have' }} no recipe.</a>
        }
      </p>
    }
    @if (!loading() && !error() && !showDirectory()) {
      <div class="toolbar">
        <button mat-stroked-button type="button" class="back" (click)="backToGroups()"><mat-icon>arrow_back</mat-icon> Categories · الأقسام</button>
        <span class="muted shown-count" role="status">{{ groupLabel() }}</span>
      </div>
    }
    @if (loading()) {
      <mat-progress-bar mode="indeterminate" />
    } @else if (error()) {
      <p class="error" role="alert">{{ error() }}</p>
    } @else if (showDirectory()) {
      <!-- The recipes by what they are: each menu category's, the add-ons', those off the menu; the
           prep sub-recipes on their own page. One tap shows them, 25 a page. -->
      <div class="directory" aria-label="Recipe groups · أقسام الوصفات">
        <button type="button" class="dir-card all" (click)="openGroup(All)">
          <strong>All recipes · كل الوصفات</strong>
          <span class="count">{{ counts().recipes }} recipes, 25 a page</span>
        </button>
        @for (g of groups(); track g.key) {
          <div class="dir-cell">
            <button type="button" class="dir-card" (click)="openGroup(g.key)" [attr.aria-label]="g.label + ', ' + g.count + ' recipes'">
              <strong>{{ g.label }}</strong>
              @if (g.labelAr) {
                <span class="ar-name" dir="rtl">{{ g.labelAr }}</span>
              }
              <span class="count">{{ g.count }} {{ g.count === 1 ? 'recipe' : 'recipes' }} · {{ g.count }} وصفة</span>
            </button>
            <!-- A menu category's card: edited or deleted here as on Menu; Add-ons and Standalone are the system's. -->
            @if (g.category && canManageCategories() && !system(g.category)) {
              <span class="dir-actions">
                <button mat-icon-button type="button" (click)="editCategory(g.category)" [attr.aria-label]="'Edit ' + g.label" matTooltip="Edit · تعديل">
                  <mat-icon>edit</mat-icon>
                </button>
                <button mat-icon-button type="button" (click)="removeCategory(g.category)" [attr.aria-label]="'Delete ' + g.label" matTooltip="Delete · حذف">
                  <mat-icon>delete</mat-icon>
                </button>
              </span>
            }
          </div>
        }
        <a class="dir-card" routerLink="/costing/recipes/prep">
          <strong>Prep sub-recipes</strong>
          <span class="ar-name" dir="rtl">الوصفات الفرعية (نصف مصنعات)</span>
          <span class="count">On the prep items page · صفحة النصف مصنعات</span>
        </a>
      </div>
    } @else if (view() === 'unrecipied') {
      <div class="table-wrap">
        <table class="grid">
          <thead>
            <tr>
              <th>Item code<span class="ar">كود الصنف</span></th>
              <th>Menu item<span class="ar">صنف المنيو</span></th>
              <th>Category<span class="ar">الفئة</span></th>
              <th class="num">Menu price<span class="ar">سعر البيع</span></th>
              <th class="num"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (c of pagedUnrecipied(); track c.itemCode) {
              <tr>
                <td class="code">{{ c.itemCode }}</td>
                <td>{{ c.linkedTo ?? c.recipe }}</td>
                <td>{{ c.targetKind === 'AddOn' ? 'Add-on' : (c.category ?? '') }}</td>
                <td class="num">{{ c.menuPrice === null ? '—' : (c.menuPrice | money) }}</td>
                <td class="num">
                  <button mat-stroked-button (click)="createFor(c)"><mat-icon>add</mat-icon> Create recipe</button>
                </td>
              </tr>
            } @empty {
              <tr><td colspan="5" class="muted">Every menu item has a recipe.</td></tr>
            }
          </tbody>
        </table>
      </div>
      <app-pager [page]="pageNumber()" [pageSize]="pageSize" [total]="unrecipied().length" (go)="pageNumber.set($event)" />
    } @else {
      <div class="table-wrap">
        <table class="grid">
          <thead>
            <tr>
              <th [attr.aria-sort]="ariaSort('recipe')">
                <button class="sort" (click)="sortBy('recipe')">Recipe {{ arrow('recipe') }}</button><span class="ar">الوصفة</span>
              </th>
              <th [attr.aria-sort]="ariaSort('category')">
                <button class="sort" (click)="sortBy('category')">Category {{ arrow('category') }}</button><span class="ar">القسم</span>
              </th>
              <th>Link<span class="ar">الارتباط</span></th>
              <th class="num">Portions<span class="ar">الحصص</span></th>
              <th class="num">Price<span class="ar">السعر</span></th>
              <th class="num" [attr.aria-sort]="ariaSort('cost')">
                <button class="sort" (click)="sortBy('cost')">Cost per portion {{ arrow('cost') }}</button> <app-info-tip tip="costPerPortion" /><span class="ar">تكلفة الحصة</span>
              </th>
              <th class="num" [attr.aria-sort]="ariaSort('foodCost')">
                <button class="sort" (click)="sortBy('foodCost')">Food cost % {{ arrow('foodCost') }}</button> <app-info-tip tip="foodCostPercent" /><span class="ar">نسبة التكلفة</span>
              </th>
              <th>Status<span class="ar">الحالة</span></th>
              <th class="num"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (c of pagedShown(); track c.recipeId) {
              <tr class="clickable" [class.deleted]="c.isDeleted" [class.pending-deletion]="!!pendingOf(c)" (click)="viewRecipe(c)">
                <td>{{ c.recipe }}</td>
                <td>
                  @if (c.recipeCategory) {
                    {{ c.recipeCategory }}
                    @if (c.recipeCategoryAr) {
                      <span class="ar">{{ c.recipeCategoryAr }}</span>
                    }
                  } @else {
                    <span class="unsorted">Uncategorized</span>
                  }
                </td>
                <td>
                  @if (c.isStandalone) {
                    <span class="link standalone">Standalone / Off-menu<span class="ar">مستقلة</span></span>
                  } @else {
                    <span class="link linked">Linked to menu: {{ c.linkedTo }}<span class="ar">مرتبطة بالمنيو</span></span>
                  }
                </td>
                <td class="num">{{ c.portions }}</td>
                <td class="num">
                  {{ c.menuPrice === null ? '—' : (c.menuPrice | money) }}
                  @if (c.isStandalone && c.menuPrice !== null) {
                    <div class="muted small">planned</div>
                  }
                </td>
                <td class="num">{{ c.costPerPortion | money }}</td>
                <td class="num">
                  {{ c.foodCostPercentActual === null ? '—' : (c.foodCostPercentActual | number: '1.1-1') + '%' }}
                  @if (netMargins() && maxNetMargin() !== null) {
                    <div class="muted small">net {{ netMarginOf(c) === null ? '—' : (netMarginOf(c)! | number: '1.1-1') + '%' }}</div>
                  }
                </td>
                <td>
                  @if (c.isDeleted) {
                    <span class="muted">Deleted {{ c.deletedAtUtc | date: 'd MMM y' }}{{ c.deletedBy ? ' by ' + c.deletedBy : '' }}</span>
                  } @else if (pendingOf(c); as p) {
                    <span class="pending-badge">{{ pendingLabel(p).en }}<span class="ar">{{ pendingLabel(p).ar }}</span></span>
                    <div class="muted small">by {{ p.requestedBy }}, {{ p.requestedAtUtc | date: 'd MMM' }}</div>
                  } @else {
                    <span class="status" [class]="c.status">
                      {{ statusLabels[c.status].en }}<span class="ar">{{ statusLabels[c.status].ar }}</span>
                    </span>
                  }
                </td>
                <td class="num actions" (click)="$event.stopPropagation()">
                  <button mat-icon-button (click)="viewRecipe(c)" matTooltip="View" [attr.aria-label]="'View ' + c.recipe"><mat-icon>visibility</mat-icon></button>
                  @if (c.isDeleted) {
                    <button mat-button (click)="restore(c)" [disabled]="saving()"><mat-icon>restore_from_trash</mat-icon> Restore</button>
                  } @else if (pendingOf(c)) {
                    <mat-icon class="locked" matTooltip="Waiting for a manager's approval: locked until decided" aria-label="Locked: deletion requested">lock_clock</mat-icon>
                  } @else {
                    @if (c.isStandalone && canAddToMenu()) {
                      <button mat-icon-button class="to-menu" (click)="addToMenu([c])" matTooltip="Add to menu · إضافة للمنيو"
                        [attr.aria-label]="'Add ' + c.recipe + ' to the menu'"><mat-icon>restaurant_menu</mat-icon></button>
                    }
                    <button mat-icon-button (click)="edit(c)" matTooltip="Edit" [attr.aria-label]="'Edit ' + c.recipe"><mat-icon>edit</mat-icon></button>
                    <button mat-icon-button class="danger" (click)="remove(c)" [disabled]="saving()"
                      matTooltip="Delete" [attr.aria-label]="'Delete ' + c.recipe">
                      <mat-icon>delete</mat-icon>
                    </button>
                  }
                </td>
              </tr>
            } @empty {
              <tr>
                <td colspan="9" class="muted">
                  @if (view() === 'deleted') {
                    No deleted recipes.
                  } @else if (recipes().length === 0) {
                    No recipes yet. Create one, on the menu or off it.
                  } @else {
                    Nothing matches.
                  }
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
    .counts {
      margin: 0 0 8px;
    }
    .sort {
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      color: inherit;
      cursor: pointer;
      white-space: nowrap;
    }
    .unsorted {
      color: var(--mat-sys-error);
    }
    .create {
      white-space: nowrap;
    }
    .small {
      font-size: 0.85em;
    }
    .link {
      display: inline-block;
      padding: 2px 10px;
      border-radius: 12px;
      font: var(--mat-sys-label-medium);

      .ar {
        display: inline;
        margin-left: 6px;
      }
    }
    .linked {
      background: var(--mat-sys-primary-container);
      color: var(--mat-sys-on-primary-container);
    }
    .standalone {
      background: var(--mat-sys-tertiary-container);
      color: var(--mat-sys-on-tertiary-container);
    }
    tr.deleted td {
      color: var(--mat-sys-on-surface-variant);
    }
    .actions {
      white-space: nowrap;
    }
    .danger {
      color: var(--mat-sys-error);
    }
    .to-menu {
      color: var(--mat-sys-primary);
      white-space: nowrap;
    }
    .spacer {
      flex: 1;
    }
    .advanced-toggle .count {
      display: inline-grid;
      place-items: center;
      min-width: 20px;
      height: 20px;
      margin-inline-start: 6px;
      padding: 0 6px;
      border-radius: 999px;
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
      font: var(--mat-sys-label-small);
    }
    .advanced {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 12px;
      margin: 0 0 12px;
      padding: 12px;
      border: 1px solid var(--app-line, var(--mat-sys-outline-variant));
      border-radius: 12px;
      background: var(--mat-sys-surface-container-lowest);
    }
    .section {
      width: 240px;
    }
    .contains,
    .net {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .contains app-material-picker {
      width: 300px;
      max-width: 100%;
    }
    .figure {
      width: 250px;
    }
    .figure.to {
      width: 150px;
    }
    .net .figure {
      width: 290px;
    }
    .note {
      flex-basis: 100%;
      margin: 0;
    }
    @media (max-width: 600px) {
      .section,
      .contains,
      .net,
      .figure,
      .figure.to {
        flex: 1 1 100%;
        width: 100%;
      }
      .contains app-material-picker,
      .net .figure {
        flex: 1;
        width: auto;
      }
    }
    .swap {
      color: var(--mat-sys-primary);
      white-space: nowrap;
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
export class RecipesPage {
  protected readonly pendingLabel = pendingLabel;
  private readonly api = inject(CostingApi);
  private readonly router = inject(Router);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);
  protected readonly approvals = inject(Approvals);
  private readonly access = inject(CostingAccess);
  private readonly auth = inject(AuthService);
  private readonly intelligence = inject(IntelligenceApi);
  private readonly menuApi = inject(MenuSalesApi);

  protected readonly statusLabels = statusLabels;
  protected readonly statuses = Object.keys(statusLabels).filter((s) => s !== 'NoRecipe') as CostStatus[];

  // Every recipe, the deleted ones too; and every menu item by the recipe it sells by.
  protected readonly recipes = signal<RecipeCostCard[]>([]);
  protected readonly menu = signal<RecipeCostCard[]>([]);
  // The menu's categories: the cards the recipes are grouped in.
  protected readonly menuCategories = signal<MenuCategory[]>([]);
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  // An export being written.
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly search = signal('');
  protected readonly view = signal<RecipesView>('active');
  protected readonly status = signal<CostStatus | ''>('');
  // The kitchen's own categories; the one shown ('': all), or none for the unsorted ones.
  protected readonly categories = signal<RecipeCategory[]>([]);
  protected readonly category = signal('');
  protected readonly uncategorized = 'none';
  protected readonly sorts = recipeSorts;
  // The advanced filters (فلاتر الوصفات المتقدمة): open or not; the item a recipe must contain (on it
  // or inside its prep items, by where it is used); food cost above, cost a portion between, and
  // the true net margin below (this month's fully burdened plate cost), each none when blank.
  protected readonly advanced = signal(false);
  protected readonly materials = signal<MaterialCost[]>([]);
  protected readonly containsId = signal<string | null>(null);
  protected readonly containsIds = signal<ReadonlySet<string> | null>(null);
  protected readonly minFoodCost = signal<number | null>(null);
  protected readonly minCost = signal<number | null>(null);
  protected readonly maxCost = signal<number | null>(null);
  protected readonly maxNetMargin = signal<number | null>(null);
  protected readonly netMargins = signal<ReadonlyMap<string, number | null> | null>(null);
  private readonly advancedError = signal<string | null>(null);
  protected readonly activeAdvanced = computed(
    () =>
      [this.category() !== '', this.containsId() !== null, this.minFoodCost() !== null, this.minCost() !== null || this.maxCost() !== null, this.maxNetMargin() !== null]
        .filter(Boolean).length,
  );
  protected readonly advancedNote = computed(() => {
    if (this.advancedError()) {
      return this.advancedError();
    }
    const parts: string[] = [];
    if (this.containsId() !== null) {
      const ids = this.containsIds();
      parts.push(ids === null ? 'Finding the recipes with it…' : `${ids.size} ${ids.size === 1 ? 'recipe has' : 'recipes have'} it, on the recipe or inside a prep item.`);
    }
    if (this.maxNetMargin() !== null) {
      const margins = this.netMargins();
      parts.push(
        margins === null
          ? 'Working out this month\'s net margins…'
          : [...margins.values()].every((m) => m === null)
            ? 'No dish has a net margin this month yet: nothing sold to share labor and overheads over. · لا يوجد هامش صافٍ بعد هذا الشهر.'
            : 'Net margin: this month so far, as Cost settings share labor and overheads.',
      );
    }
    return parts.join(' ') || null;
  });
  protected readonly sort = signal<SortState<RecipeSort>>({ key: 'recipe', direction: 1 });

  protected readonly viewFilters = computed<FilterOption[]>(() => {
    const counts = this.counts();
    return [
      { value: 'active', label: 'All recipes · كل الوصفات', count: counts.recipes },
      { value: 'linked', label: 'Linked to the menu · مرتبطة بالمنيو', count: counts.linked },
      { value: 'standalone', label: 'Standalone / off-menu · مستقلة', count: counts.standalone },
      { value: 'unrecipied', label: 'Menu items without a recipe · أصناف بلا وصفة', count: counts.unrecipied },
      { value: 'deleted', label: 'Deleted · المحذوفة', count: this.recipes().filter((c) => c.isDeleted).length },
    ];
  });

  protected readonly categoryFilters = computed<FilterOption[]>(() => {
    const live = this.recipes().filter((c) => !c.isDeleted);
    return [
      { value: '', label: 'All · الكل', count: live.length },
      ...this.categories().map((c) => ({
        value: c.id, label: c.nameAr ? `${c.name} · ${c.nameAr}` : c.name, count: live.filter((r) => r.recipeCategoryId === c.id).length,
      })),
      { value: this.uncategorized, label: 'Uncategorized · بدون قسم', count: live.filter((r) => r.recipeCategoryId === null).length },
    ];
  });

  protected readonly statusFilters: FilterOption[] = [
    { value: '', label: 'Any · الكل' },
    ...(Object.keys(statusLabels).filter((s) => s !== 'NoRecipe') as CostStatus[]).map((s) => ({
      value: s, label: `${statusLabels[s].en} · ${statusLabels[s].ar}`,
    })),
  ];

  // From the query: a category to show, from the categories' counts.
  readonly categoryParam = input<string | undefined>(undefined, { alias: 'category' });

  // The directory the page opens on: the recipes by what they are (each menu category's, the
  // add-ons', those off the menu), until one is chosen, a search typed or another view or filter
  // asked for. Then 25 a page.
  protected readonly All = '*';
  protected readonly group = signal('');
  protected readonly pageNumber = signal(1);
  protected readonly pageSize = PageSize;
  private readonly searchTerm = debounced(this.search);
  protected readonly groups = computed(() => {
    const live = this.recipes().filter((c) => !c.isDeleted);
    const byCategory = new Map<string, number>();
    for (const c of live) {
      const key = RecipesPage.groupOf(c);
      byCategory.set(key, (byCategory.get(key) ?? 0) + 1);
    }
    // Each menu category's card is that category (managed from here as from Menu), in the menu's order.
    const byName = new Map(this.menuCategories().map((c) => [c.name.toLowerCase(), c]));
    const menuGroups = [...byCategory.entries()]
      .filter(([key]) => key.startsWith('menu:'))
      .map(([key, count]) => {
        const category = byName.get(key.slice(5).toLowerCase());
        return { key, label: key.slice(5), labelAr: category?.nameAr ?? null, count, category };
      })
      .sort((a, b) => (a.category?.displayOrder ?? 1e9) - (b.category?.displayOrder ?? 1e9) || a.label.localeCompare(b.label));
    const system = (key: string, label: string, labelAr: string) =>
      byCategory.get(key) ? [{ key, label, labelAr: labelAr as string | null, count: byCategory.get(key)!, category: undefined as MenuCategory | undefined }] : [];
    return [...menuGroups, ...system('addons', 'Add-ons', 'الإضافات'), ...system('standalone', 'Standalone / off-menu', 'مستقلة')];
  });
  protected readonly showDirectory = computed(
    () => !this.group() && !this.searchTerm().trim() && this.view() === 'active' && !this.status() && !this.activeAdvanced(),
  );
  protected readonly groupLabel = computed(() => {
    const group = this.group();
    if (!group || group === this.All) {
      return this.searchTerm().trim() ? 'Found in every group · نتائج البحث' : 'All recipes · كل الوصفات';
    }
    return this.groups().find((g) => g.key === group)?.label ?? group;
  });
  protected readonly pagedShown = computed(() => pageOf(this.shown(), this.pageNumber(), PageSize));
  protected readonly pagedUnrecipied = computed(() => pageOf(this.unrecipied(), this.pageNumber(), PageSize));

  // A recipe's group: its menu category's (menu:Grill), the add-ons', or off the menu.
  static groupOf(c: RecipeCostCard): string {
    return c.isStandalone ? 'standalone' : c.targetKind === 'AddOn' ? 'addons' : `menu:${c.category ?? 'Other'}`;
  }

  protected openGroup(key: string): void {
    this.search.set('');
    this.group.set(key);
  }

  protected backToGroups(): void {
    this.search.set('');
    this.group.set('');
    this.view.set('active');
    this.status.set('');
    this.clearAdvanced();
  }

  protected readonly shown = computed(() => {
    const view = this.view();
    const status = this.status();
    const category = this.category();
    const group = this.searchTerm().trim() ? '' : this.group();
    const { key, direction } = this.sort();
    return this.recipes()
      .filter(
        (c) =>
          (!group || group === this.All || RecipesPage.groupOf(c) === group) &&
          (view === 'deleted' ? c.isDeleted : !c.isDeleted) &&
          (view !== 'linked' || !c.isStandalone) &&
          (view !== 'standalone' || c.isStandalone) &&
          (view === 'deleted' || !status || c.status === status) &&
          (!category || (category === this.uncategorized ? c.recipeCategoryId === null : c.recipeCategoryId === category)) &&
          this.matchesAdvanced(c) &&
          smartMatch(this.searchTerm(), c.recipe, c.recipeAr, c.recipeCategory, c.recipeCategoryAr, c.linkedTo, c.itemCode),
      )
      .sort((a, b) => direction * RecipesPage.compare(a, b, key) || a.recipe.localeCompare(b.recipe));
  });

  // Menu items, sizes and add-ons with no recipe to sell by. A size that borrows its dish's has one.
  protected readonly unrecipied = computed(() =>
    this.menu().filter((c) => !c.hasRecipe && smartMatch(this.searchTerm(), c.itemCode, c.linkedTo, c.recipe, c.recipeAr, c.category)),
  );

  // Whoever changes the menu and recipes manages the menu's categories, here as on Menu.
  protected readonly canManageCategories = computed(() => this.auth.can(Permissions.InventoryManage));
  // Whoever writes recipes swaps an item out of them all at once.
  protected readonly canSwap = computed(() => this.auth.can(Permissions.InventoryManage));
  // Whoever works the menu puts a recipe on it.
  protected readonly canAddToMenu = computed(() => this.access.has('Menu') && this.auth.can(Permissions.InventoryManage));
  // The fully burdened plate cost is on the intelligence tab: linked for whoever works it.
  protected readonly canSeeBurdened = computed(() => this.access.has('Intelligence'));

  // The standalone ones shown, none waiting for a manager: put on the menu together.
  protected readonly toMenu = computed(() => this.shown().filter((c) => c.isStandalone && !c.isDeleted && !this.pendingOf(c)));

  protected readonly counts = computed(() => {
    const active = this.recipes().filter((c) => !c.isDeleted);
    return {
      recipes: active.length,
      linked: active.filter((c) => !c.isStandalone).length,
      standalone: active.filter((c) => c.isStandalone).length,
      unrecipied: this.menu().filter((c) => !c.hasRecipe).length,
    };
  });

  constructor() {
    bindViewState({
      query: {
        group: strParam(this.group),
        q: strParam(this.search),
        view: enumParam(this.view, 'active', ['active', 'linked', 'standalone', 'unrecipied', 'deleted']),
        status: enumParam(this.status, '', ['', ...this.statuses]),
        category: strParam(this.category),
        adv: boolParam(this.advanced),
        contains: nullableStrParam(this.containsId),
        minFc: nullableNumParam(this.minFoodCost),
        minC: nullableNumParam(this.minCost),
        maxC: nullableNumParam(this.maxCost),
        maxNm: nullableNumParam(this.maxNetMargin),
        sort: sortParam(this.sort, { key: 'recipe', direction: 1 }),
        page: numParam(this.pageNumber, 1, { min: 1 }),
      },
      loading: () => this.loading(),
    });
    if (this.advanced() || this.activeAdvanced() > 0) {
      this.toggleAdvanced(true);
    }
    if (this.containsId() !== null) {
      void this.setContains(this.containsId());
    }
    if (this.maxNetMargin() !== null) {
      void this.setNetMargin(this.maxNetMargin());
    }
    // Another group, view, search, filter or sort: back to the first page (skip initial hydration).
    let initialized = false;
    effect(() => {
      this.group();
      this.view();
      this.status();
      this.category();
      this.searchTerm();
      this.sort();
      this.activeAdvanced();
      if (!initialized) {
        initialized = true;
        return;
      }
      untracked(() => this.pageNumber.set(1));
    });
    effect(() => {
      const category = this.categoryParam();
      if (category === undefined) {
        return;
      }
      untracked(() => {
        this.category.set(category);
        if (category) {
          this.toggleAdvanced(true);
        }
      });
    });
    void this.load();
  }

  protected toggleAdvanced(open = !this.advanced()): void {
    this.advanced.set(open);
    if (open && this.materials().length === 0) {
      void this.loadMaterials();
    }
  }

  protected clearAdvanced(): void {
    this.category.set('');
    this.setContains(null);
    this.minFoodCost.set(null);
    this.minCost.set(null);
    this.maxCost.set(null);
    this.maxNetMargin.set(null);
  }

  // A number typed, or none for a blank.
  protected number(value: unknown): number | null {
    return value === null || value === undefined || value === '' || Number.isNaN(Number(value)) ? null : Number(value);
  }

  // The recipes with the item, from where it is used: on them, or inside a prep item they use.
  protected async setContains(id: string | null): Promise<void> {
    this.containsId.set(id);
    this.containsIds.set(null);
    this.advancedError.set(null);
    if (id === null) {
      return;
    }
    try {
      const used = await firstValueFrom(this.api.whereUsed(id));
      if (this.containsId() === id) {
        this.containsIds.set(new Set(used.rows.filter((r) => r.kind !== 'PrepItem').map((r) => r.id)));
      }
    } catch (error) {
      this.advancedError.set(errorMessage(error, 'Where the item is used could not be loaded.'));
    }
  }

  // The true net margins of this month so far, once, when first asked for.
  protected async setNetMargin(value: number | null): Promise<void> {
    this.maxNetMargin.set(value);
    if (value === null || this.netMargins() !== null) {
      return;
    }
    try {
      const month = periodDays('month');
      const report = await firstValueFrom(this.intelligence.burdenedCosts({ from: month.from, to: month.to, method: null, source: 'Actual' }));
      this.netMargins.set(new Map(report.rows.filter((r) => r.recipeId).map((r) => [r.recipeId!, r.trueNetMarginPercent])));
    } catch (error) {
      this.advancedError.set(errorMessage(error, 'The net margins could not be worked out.'));
    }
  }

  protected netMarginOf(card: RecipeCostCard): number | null {
    return card.recipeId === null ? null : (this.netMargins()?.get(card.recipeId) ?? null);
  }

  // Every advanced filter set: a recipe the item is in, food cost above, cost between, net margin below.
  private matchesAdvanced(card: RecipeCostCard): boolean {
    const contains = this.containsIds();
    if (this.containsId() !== null && !(contains !== null && card.recipeId !== null && contains.has(card.recipeId))) {
      return false;
    }
    const minFoodCost = this.minFoodCost();
    if (minFoodCost !== null && !(card.foodCostPercentActual !== null && card.foodCostPercentActual > minFoodCost)) {
      return false;
    }
    const [minCost, maxCost] = [this.minCost(), this.maxCost()];
    if ((minCost !== null && card.costPerPortion < minCost) || (maxCost !== null && card.costPerPortion > maxCost)) {
      return false;
    }
    const maxNetMargin = this.maxNetMargin();
    if (maxNetMargin !== null && this.netMargins() !== null) {
      const margin = this.netMarginOf(card);
      return margin !== null && margin < maxNetMargin;
    }
    return true;
  }

  protected async bulkSwap(): Promise<void> {
    if (!(await showBulkSwap(this.dialog))) {
      return;
    }
    try {
      this.recipes.set(await firstValueFrom(this.api.recipes(true, true)));
      if (this.containsId() !== null) {
        await this.setContains(this.containsId());
      }
    } catch (error) {
      this.notify.error(error, 'The recipes could not be loaded again.');
    }
  }

  private async loadMaterials(): Promise<void> {
    try {
      this.materials.set(await firstValueFrom(this.api.materials()));
    } catch (error) {
      this.advancedError.set(errorMessage(error, 'The items could not be loaded.'));
    }
  }

  // By the column clicked; again, the other way.
  protected sortBy(key: RecipeSort): void {
    this.sort.update((s) => ({ key, direction: s.key === key ? (-s.direction as 1 | -1) : 1 }));
  }

  protected arrow(key: RecipeSort): string {
    const sort = this.sort();
    return sort.key !== key ? '' : sort.direction === 1 ? '↑' : '↓';
  }

  protected ariaSort(key: RecipeSort): 'ascending' | 'descending' | 'none' {
    const sort = this.sort();
    return sort.key !== key ? 'none' : sort.direction === 1 ? 'ascending' : 'descending';
  }

  // Uncategorized last, and a recipe with no food cost % after those with one, whichever way.
  private static compare(a: RecipeCostCard, b: RecipeCostCard, by: RecipeSort): number {
    switch (by) {
      case 'category':
        return a.recipeCategory === b.recipeCategory ? 0 : a.recipeCategory === null ? 1 : b.recipeCategory === null ? -1 : a.recipeCategory.localeCompare(b.recipeCategory);
      case 'cost':
        return a.costPerPortion - b.costPerPortion;
      case 'foodCost':
        return (a.foodCostPercentActual ?? Number.MAX_VALUE) - (b.foodCostPercentActual ?? Number.MAX_VALUE);
      case 'price':
        return (a.menuPrice ?? -Number.MAX_VALUE) - (b.menuPrice ?? -Number.MAX_VALUE);
      case 'margin':
        return (a.marginPerPortion ?? -Number.MAX_VALUE) - (b.marginPerPortion ?? -Number.MAX_VALUE);
      default:
        return a.recipe.localeCompare(b.recipe);
    }
  }

  protected viewRecipe(card: RecipeCostCard): void {
    void this.router.navigate(['/costing/recipes/recipe', card.recipeId]);
  }

  protected edit(card: RecipeCostCard): void {
    void this.router.navigate(['/costing/recipes/recipe', card.recipeId, 'edit']);
  }

  // A recipe for this menu item, linked to it from the start.
  protected createFor(card: RecipeCostCard): void {
    void this.router.navigate(['/costing/recipes/new'], {
      queryParams: { targetKind: card.targetKind, catalogItemId: card.catalogItemId, ...(card.variantId === null ? {} : { variantId: card.variantId }) },
    });
  }

  // Deleted for a manager (it can be restored from Deleted); asked of one for anyone else.
  protected async exportExcel(): Promise<void> {
    this.busy.set(true);
    try {
      saveBlob(await firstValueFrom(this.api.exportRecipes()), `recipes-${todayIso()}.xlsx`);
      this.notify.info('Recipes exported to Excel. · تم تصدير الوصفات إلى إكسل.');
    } catch (error) {
      this.notify.error(error, 'The recipes could not be exported. · تعذّر تصدير الوصفات.');
    } finally {
      this.busy.set(false);
    }
  }

  // A sheet imported in the dialog, which says what it did and what each recipe costs now; the
  // list read again when it changed it.
  protected async importExcel(): Promise<void> {
    const data: SheetImportData = {
      title: { en: 'Import recipes from Excel', ar: 'استيراد الوصفات من إكسل' },
      noun: { one: 'recipe', many: 'recipes', ar: 'الوصفة' },
      rules: [
        {
          en: 'One ingredient a row: the recipe (a menu item, size or add-on from the list, or a recipe of your own), the ingredient from the list, and its quantity.',
          ar: 'مكوّن في كل صف: الوصفة (صنف أو حجم أو إضافة من القائمة، أو وصفة خاصة)، والمكوّن من القائمة، وكميته.',
        },
        ...recipeSheetRules,
      ],
      templateName: 'recipes-template.xlsx',
      template: () => this.api.recipesTemplate(),
      upload: (file) => this.api.importRecipes(file),
    };
    const changed = await firstValueFrom(
      this.dialog.open<SheetImportDialog, SheetImportData, boolean>(SheetImportDialog, { data, width: '860px', maxWidth: '96vw' }).afterClosed(),
    );
    if (changed) {
      await this.load();
    }
  }

  // Each a menu item of its name, at the price and in the category given in the dialog; the list
  // read again unless none went on (closed by Escape or outside it, it may have done some).
  protected async addToMenu(recipes: RecipeCostCard[]): Promise<void> {
    const added = await firstValueFrom(
      this.dialog
        .open<AddToMenuDialog, AddToMenuData, boolean>(AddToMenuDialog, { data: { recipes }, width: recipes.length > 1 ? '1000px' : '820px', maxWidth: '96vw' })
        .afterClosed(),
    );
    if (added !== false) {
      await this.load();
    }
  }

  protected async remove(card: RecipeCostCard): Promise<void> {
    this.saving.set(true);
    try {
      const detail = card.isStandalone ? undefined : `Sales of ${card.linkedTo} stop taking stock until another recipe is linked to it.`;
      if ((await this.approvals.delete('Recipe', card.recipeId!, card.recipe, detail)) === 'Applied') {
        await this.load();
      }
    } finally {
      this.saving.set(false);
    }
  }

  protected pendingOf(card: RecipeCostCard): ApprovalRequest | undefined {
    return card.recipeId ? this.approvals.pendingFor(card.recipeId) : undefined;
  }

  // Back, linked again if its menu item has no other recipe since; off the menu if it has.
  protected async restore(card: RecipeCostCard): Promise<void> {
    this.saving.set(true);
    try {
      const restored = await firstValueFrom(this.api.restoreRecipe(card.recipeId!, card.recipe));
      this.notify.info(
        card.isStandalone || restored.catalogItemId !== null
          ? `${card.recipe} restored.`
          : `${card.recipe} restored off the menu: ${card.linkedTo} has another recipe now.`,
      );
      await this.load();
    } catch (error) {
      this.notify.error(error, 'The recipe could not be restored.');
    } finally {
      this.saving.set(false);
    }
  }

  protected system(category: MenuCategory): boolean {
    return isSystemCategory(category);
  }

  protected async manageCategories(): Promise<void> {
    if (await manageMenuCategories(this.dialog, 'recipes')) {
      await this.load();
    }
  }

  protected async editCategory(category: MenuCategory): Promise<void> {
    if (await editMenuCategory(this.dialog, this.menuCategories(), category)) {
      this.notify.info(`${category.name} saved. · تم حفظ القسم.`);
      await this.load();
    }
  }

  protected async removeCategory(category: MenuCategory): Promise<void> {
    if (await deleteMenuCategory(this.dialog, category, this.menuCategories())) {
      this.notify.info(`${category.name} deleted; its items and recipes moved with them. · تم حذف القسم.`);
      await this.load();
    }
  }

  // The menu's categories, for the cards' names and actions: without them, the cards as they were.
  private async loadMenuCategories(): Promise<void> {
    try {
      this.menuCategories.set((await firstValueFrom(this.menuApi.menuSummary())).categories);
    } catch {
      this.menuCategories.set([]);
    }
  }

  private async load(): Promise<void> {
    void this.approvals.refresh();
    void this.loadMenuCategories();
    try {
      const [recipes, menu, categories] = await Promise.all([
        firstValueFrom(this.api.recipes(true, true)),
        firstValueFrom(this.api.menu(true)),
        firstValueFrom(this.api.recipeCategories()),
      ]);
      this.categories.set(categories);
      this.recipes.set(recipes);
      this.menu.set(menu);
    } catch (error) {
      this.error.set(errorMessage(error, 'The recipes could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
  }
}
