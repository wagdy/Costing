import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogRef, MatDialogTitle } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { CostingApi, RecipeCostCard } from '../../core/costing/costing.api';
import { AddOnInput, Menu, MenuAddOn, MenuItem, MenuSalesApi, addOnFlags } from '../../core/costing/menu-sales.api';
import { errorMessage } from '../../core/http/error-message';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { smartMatch } from '../shared/smart-search';

export interface AddOnDialogData {
  addOn?: MenuAddOn;
}

// A recipe as the picker lists it: this add-on's own, one off the menu (free to take), or another
// add-on's (shown, never taken from it). A dish's recipe sells its dish and is not listed.
export type RecipeChoiceKind = 'own' | 'standalone' | 'taken';

export interface RecipeChoice {
  card: RecipeCostCard;
  kind: RecipeChoiceKind;
}

// An add-on (الإضافة) made from its recipe: the recipe chosen first (each one sold takes its stock by
// it and is costed by it, and it never shows as a dish of its own), its names filled in from it, its
// price with what a portion costs, its profit and its food cost beside it, and the categories and
// items it is offered with. Its code (A7) is the add-on's for good: the POS and the delivery app
// know it by it. Closes with the add-on as saved.
@Component({
  selector: 'app-add-on-dialog',
  imports: [
    DecimalPipe,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatFormFieldModule,
    MatIconModule,
    MatInputModule,
    MatProgressBarModule,
    MoneyPipe,
    RouterLink,
  ],
  template: `
    <h2 mat-dialog-title>
      @if (data.addOn) {
        Edit add-on A{{ data.addOn.id }} <span class="inline-ar">تعديل الإضافة</span>
      } @else {
        New add-on <span class="inline-ar">إضافة جديدة</span>
      }
    </h2>
    <mat-dialog-content class="content">
      @if (loading()) {
        <mat-progress-bar mode="indeterminate" />
      } @else if (loadError(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      } @else {
        <form id="add-on-form" class="layout" (ngSubmit)="save()">
          <!-- 1. The recipe it sells by. -->
          <section class="step recipe-step" aria-labelledby="recipe-title">
            <h3 id="recipe-title"><span class="num">1</span> Recipe <span class="inline-ar">الوصفة</span></h3>
            <mat-form-field subscriptSizing="dynamic" class="full">
              <mat-label>Find a recipe · ابحث عن وصفة</mat-label>
              <mat-icon matPrefix>search</mat-icon>
              <input matInput name="recipeSearch" [ngModel]="search()" (ngModelChange)="search.set($event)" autocomplete="off" />
            </mat-form-field>
            <div class="recipes" role="radiogroup" aria-label="Recipe · الوصفة">
              @for (r of shownRecipes(); track r.card.recipeId) {
                <button type="button" class="recipe" role="radio" [class.on]="recipeId() === r.card.recipeId" [class.taken]="r.kind === 'taken'"
                  [attr.aria-checked]="recipeId() === r.card.recipeId" [disabled]="r.kind === 'taken'" (click)="choose(r)">
                  <span class="names">
                    <strong>{{ r.card.recipeName ?? r.card.recipe }}</strong>
                    @if (r.card.recipeAr) {
                      <span class="ar" dir="rtl">{{ r.card.recipeAr }}</span>
                    }
                    <span class="tag" [class.ok]="r.kind === 'standalone'" [class.own]="r.kind === 'own'">
                      @switch (r.kind) {
                        @case ('own') { This add-on's · وصفة الإضافة }
                        @case ('standalone') { Off the menu · مستقلة }
                        @default { On {{ r.card.itemCode }} · {{ r.card.linkedTo }} }
                      }
                    </span>
                  </span>
                  <span class="cost">{{ r.card.costPerPortion | money }}</span>
                </button>
              } @empty {
                <p class="muted empty">No recipe off the menu matches. <span class="inline-ar">لا توجد وصفة مستقلة مطابقة.</span></p>
              }
            </div>
            <p class="muted small">
              {{ dishRecipes() }} dish {{ dishRecipes() === 1 ? 'recipe is' : 'recipes are' }} not listed: each sells its own dish.
              <a routerLink="/costing/recipes/new" mat-dialog-close>Write a new recipe · وصفة جديدة</a>
            </p>
          </section>

          <!-- 2 and 3. Its names, its code and its price, costed. -->
          <section class="step" aria-labelledby="names-title">
            <h3 id="names-title"><span class="num">2</span> Names &amp; price <span class="inline-ar">الاسم والسعر</span></h3>
            <div class="row">
              <mat-form-field class="grow">
                <mat-label>English name · الاسم بالإنجليزية</mat-label>
                <input matInput name="name" [ngModel]="name()" (ngModelChange)="name.set($event)" maxlength="200" required />
              </mat-form-field>
              <mat-form-field class="grow">
                <mat-label>Arabic name · الاسم بالعربية</mat-label>
                <input matInput name="nameAr" [ngModel]="nameAr()" (ngModelChange)="nameAr.set($event)" maxlength="200" dir="rtl" />
              </mat-form-field>
            </div>
            <div class="row">
              <mat-form-field class="code">
                <mat-label>Add-on code · الكود</mat-label>
                <input matInput name="code" [value]="data.addOn ? 'A' + data.addOn.id : 'A · next number'" readonly />
                <mat-hint>{{ data.addOn ? 'The POS and the app know it by it' : 'Given when saved, for good' }}</mat-hint>
              </mat-form-field>
              <mat-form-field class="price">
                <mat-label>Selling price · سعر البيع</mat-label>
                <input matInput type="number" min="0" step="0.01" name="price" [ngModel]="price()" (ngModelChange)="price.set(+$event)" required />
              </mat-form-field>
            </div>
            <div class="preview" role="status" aria-label="Cost and margin · التكلفة والهامش">
              <div class="tile">
                <span>Recipe cost · تكلفة الوصفة</span>
                <strong>{{ chosen() ? (cost() | money) : '—' }}</strong>
              </div>
              <div class="tile">
                <span>Gross profit · مجمل الربح</span>
                <strong [class.bad]="(profit() ?? 0) < 0">{{ profit() === null ? '—' : (profit() | money) }}</strong>
              </div>
              <div class="tile" [class.over]="overTarget()">
                <span>Food cost · نسبة التكلفة</span>
                <strong>{{ foodCost() === null ? '—' : (foodCost() | number: '1.1-1') + '%' }}</strong>
                <small class="muted">Target {{ target() | number: '1.0-1' }}%</small>
              </div>
            </div>
          </section>

          <!-- 4. Where it is offered. -->
          <section class="step scope" aria-labelledby="scope-title">
            <h3 id="scope-title"><span class="num">3</span> Sold on <span class="inline-ar">متاح على</span></h3>
            <mat-checkbox name="allItems" [ngModel]="allItems()" (ngModelChange)="allItems.set($event)">All items · كل الأصناف</mat-checkbox>
            @if (!allItems()) {
              <div class="pills" role="group" aria-label="Categories · الأقسام">
                @for (c of categories(); track c.id) {
                  <button type="button" class="pill" [class.on]="categoryIds().has(c.id)" [attr.aria-pressed]="categoryIds().has(c.id)" (click)="toggleCategory(c.id)">
                    {{ c.name }} <span class="count">{{ c.items }}</span>
                  </button>
                }
              </div>
              <mat-form-field subscriptSizing="dynamic" class="full">
                <mat-label>Add single items · أصناف بعينها</mat-label>
                <mat-icon matPrefix>search</mat-icon>
                <input matInput name="itemSearch" [ngModel]="itemSearch()" (ngModelChange)="itemSearch.set($event)" autocomplete="off" />
              </mat-form-field>
              <div class="items">
                @for (i of shownItems(); track i.id) {
                  <mat-checkbox [checked]="itemIds().has(i.id)" (change)="toggleItem(i.id)" [aria-label]="i.name">
                    <span class="code">{{ i.id }}</span> {{ i.name }} <span class="muted">· {{ i.category }}</span>
                  </mat-checkbox>
                } @empty {
                  <p class="muted empty">Every item matching is in a category chosen. <span class="inline-ar">كل الأصناف المطابقة ضمن الأقسام المختارة.</span></p>
                }
              </div>
            }
            <p class="muted small" role="status">
              On {{ coverage() }} {{ coverage() === 1 ? 'item' : 'items' }} · على {{ coverage() }} صنف
              @if (!coverage()) {
                <span class="warn">: offered nowhere yet</span>
              }
            </p>
            <div class="row flags">
              <mat-checkbox name="isAvailable" [ngModel]="isAvailable()" (ngModelChange)="isAvailable.set($event)">On sale · متاح</mat-checkbox>
              <mat-checkbox name="inPos" [ngModel]="inPos()" (ngModelChange)="inPos.set($event)">Available in POS · نقطة البيع</mat-checkbox>
              <mat-checkbox name="inDelivery" [ngModel]="inDelivery()" (ngModelChange)="inDelivery.set($event)">Available in Delivery · التوصيل</mat-checkbox>
            </div>
          </section>
        </form>
      }
      @if (problem(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" mat-dialog-close>Cancel · إلغاء</button>
      <button mat-flat-button type="submit" form="add-on-form" [disabled]="saving() || loading() || !!loadError()">
        <mat-icon>save</mat-icon> Save · حفظ
      </button>
    </mat-dialog-actions>
  `,
  styles: `
    .content {
      max-height: min(78vh, 760px);
    }
    .layout {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      gap: 16px 20px;
      min-width: min(780px, 86vw);
    }
    .scope {
      grid-column: 1 / -1;
    }
    @media (max-width: 760px) {
      .layout {
        grid-template-columns: minmax(0, 1fr);
      }
    }
    .step h3 {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 0 0 8px;
      font: var(--mat-sys-title-small);
    }
    .num {
      display: inline-grid;
      place-items: center;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
      font-size: 12px;
    }
    .full {
      width: 100%;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
    }
    .grow {
      flex: 1 1 180px;
    }
    .code {
      width: 150px;
    }
    .price {
      flex: 1 1 140px;
    }
    .recipes,
    .items {
      display: grid;
      gap: 4px;
      max-height: 260px;
      overflow-y: auto;
      margin-top: 6px;
      padding: 2px;
    }
    .items {
      max-height: 200px;
    }
    .recipe {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 10px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 10px;
      background: var(--mat-sys-surface-container-lowest, #fff);
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .recipe.on {
      border-color: var(--mat-sys-primary);
      box-shadow: inset 0 0 0 1px var(--mat-sys-primary);
      background: var(--mat-sys-primary-container);
    }
    .recipe.taken {
      opacity: 0.55;
      cursor: not-allowed;
    }
    .names {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 2px 8px;
    }
    .names .ar {
      opacity: 0.8;
    }
    .cost {
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .tag {
      padding: 0 8px;
      border-radius: 999px;
      background: var(--mat-sys-surface-container-high);
      font-size: 12px;
    }
    .tag.ok {
      background: #dcfce7;
      color: #166534;
    }
    .tag.own {
      background: #e0e7ff;
      color: #3730a3;
    }
    .preview {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .tile {
      display: grid;
      gap: 2px;
      padding: 10px 12px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container);
    }
    .tile span {
      font-size: 12px;
      color: var(--mat-sys-on-surface-variant);
    }
    .tile strong {
      font-size: 18px;
      font-variant-numeric: tabular-nums;
    }
    .tile.over {
      background: #fef3c7;
    }
    .bad {
      color: var(--mat-sys-error);
    }
    .pills {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin: 8px 0;
    }
    .pill {
      border: 1px solid var(--mat-sys-outline-variant);
      background: var(--mat-sys-surface-container-lowest, #fff);
      border-radius: 999px;
      padding: 4px 12px;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .pill.on {
      border-color: var(--mat-sys-primary);
      background: var(--mat-sys-primary-container);
    }
    .pill .count {
      opacity: 0.7;
      font-size: 12px;
    }
    .small {
      font-size: 12px;
    }
    .empty {
      margin: 8px 4px;
    }
    .warn {
      color: #b45309;
    }
    .error {
      color: var(--mat-sys-error);
    }
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      font-size: 0.85em;
    }
  `,
})
export class AddOnDialog {
  protected readonly data = inject<AddOnDialogData>(MAT_DIALOG_DATA);
  private readonly ref = inject(MatDialogRef<AddOnDialog, MenuAddOn>);
  private readonly costing = inject(CostingApi);
  private readonly menuApi = inject(MenuSalesApi);

  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);

  private readonly recipes = signal<RecipeCostCard[]>([]);
  private readonly menu = signal<Menu | null>(null);

  protected readonly search = signal('');
  protected readonly recipeId = signal<string | null>(null);
  protected readonly name = signal(this.data.addOn?.name ?? '');
  protected readonly nameAr = signal(this.data.addOn?.nameAr ?? '');
  protected readonly price = signal(this.data.addOn?.price ?? 0);
  protected readonly isAvailable = signal(addOnFlags(this.data.addOn).isAvailable);
  protected readonly inPos = signal(addOnFlags(this.data.addOn).availableInPos);
  protected readonly inDelivery = signal(addOnFlags(this.data.addOn).availableInDelivery);
  protected readonly allItems = signal(this.data.addOn?.soldOn?.allItems ?? false);
  protected readonly categoryIds = signal(new Set(this.data.addOn?.soldOn?.categoryIds ?? []));
  protected readonly itemIds = signal(new Set(this.data.addOn?.soldOn?.itemIds ?? []));
  protected readonly itemSearch = signal('');
  // The names last filled in from a recipe: replaced by the next one chosen, unless typed over.
  private filled = { name: '', nameAr: '' };

  // The recipes it may sell by, its own first, then those off the menu; another add-on's shown, not taken.
  protected readonly choices = computed<RecipeChoice[]>(() => {
    const id = this.data.addOn?.id;
    const kind = (c: RecipeCostCard): RecipeChoiceKind | null =>
      c.isStandalone ? 'standalone' : c.targetKind === 'AddOn' ? (c.catalogItemId === id ? 'own' : 'taken') : null;
    const order: Record<RecipeChoiceKind, number> = { own: 0, standalone: 1, taken: 2 };
    return this.recipes()
      .filter((c) => !c.isDeleted && c.recipeId)
      .map((card) => ({ card, kind: kind(card) }))
      .filter((r): r is RecipeChoice => r.kind !== null)
      .sort((a, b) => order[a.kind] - order[b.kind] || (a.card.recipeName ?? a.card.recipe).localeCompare(b.card.recipeName ?? b.card.recipe));
  });
  protected readonly shownRecipes = computed(() =>
    this.choices().filter((r) => smartMatch(this.search(), r.card.recipeName, r.card.recipe, r.card.recipeAr, r.card.recipeCategory, r.card.itemCode)),
  );
  protected readonly dishRecipes = computed(() => this.recipes().filter((c) => !c.isDeleted && c.targetKind === 'MenuItem').length);
  protected readonly chosen = computed(() => this.choices().find((r) => r.card.recipeId === this.recipeId())?.card ?? null);

  protected readonly cost = computed(() => this.chosen()?.costPerPortion ?? 0);
  protected readonly target = computed(() => this.chosen()?.foodCostTargetPercent ?? this.recipes()[0]?.foodCostTargetPercent ?? 30);
  protected readonly profit = computed(() => (this.chosen() ? Math.round((this.price() - this.cost()) * 100) / 100 : null));
  protected readonly foodCost = computed(() => (this.chosen() && this.price() > 0 ? (this.cost() / this.price()) * 100 : null));
  protected readonly overTarget = computed(() => (this.foodCost() ?? 0) > this.target());

  // The items it can be offered with: on the menu, not combos.
  private readonly liveItems = computed<MenuItem[]>(() => (this.menu()?.items ?? []).filter((i) => !i.isDeleted && !i.comboOfferId));
  protected readonly categories = computed(() =>
    (this.menu()?.categories ?? [])
      .map((c) => ({ ...c, items: this.liveItems().filter((i) => i.category.toLowerCase() === c.name.toLowerCase()).length }))
      .filter((c) => c.items > 0),
  );
  private readonly chosenCategoryNames = computed(() => {
    const ids = this.categoryIds();
    return new Set(this.categories().filter((c) => ids.has(c.id)).map((c) => c.name.toLowerCase()));
  });
  protected readonly shownItems = computed(() =>
    this.liveItems()
      .filter((i) => !this.chosenCategoryNames().has(i.category.toLowerCase()))
      .filter((i) => smartMatch(this.itemSearch(), i.name, i.nameAr, i.id, i.category))
      .slice(0, 200),
  );
  protected readonly coverage = computed(() => {
    if (this.allItems()) {
      return this.liveItems().length;
    }
    const names = this.chosenCategoryNames();
    const ids = this.itemIds();
    return this.liveItems().filter((i) => names.has(i.category.toLowerCase()) || ids.has(i.id)).length;
  });

  constructor() {
    void this.load();
  }

  protected choose(choice: RecipeChoice): void {
    if (choice.kind === 'taken') {
      return;
    }
    this.recipeId.set(choice.card.recipeId);
    // Its names filled in from the recipe, where nothing else was typed.
    const name = choice.card.recipeName ?? choice.card.recipe;
    const nameAr = choice.card.recipeAr ?? '';
    if (!this.name().trim() || this.name() === this.filled.name) {
      this.name.set(name);
    }
    if (nameAr && (!this.nameAr().trim() || this.nameAr() === this.filled.nameAr)) {
      this.nameAr.set(nameAr);
    }
    this.filled = { name, nameAr };
  }

  protected toggleCategory(id: number): void {
    this.categoryIds.update((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }

  protected toggleItem(id: number): void {
    this.itemIds.update((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }

  protected async save(): Promise<void> {
    if (this.saving()) {
      return;
    }
    const name = this.name().trim();
    if (!this.recipeId() && !this.data.addOn) {
      this.problem.set('Choose the recipe it sells by: each one sold takes its stock by it. · اختر وصفة الإضافة.');
      return;
    }
    if (!name) {
      this.problem.set('Give it a name. · اكتب اسم الإضافة.');
      return;
    }
    if (!(this.price() >= 0)) {
      this.problem.set('A price is a number, 0 or more. · السعر رقم صفر أو أكثر.');
      return;
    }
    // Items whose category is chosen are on it with the category.
    const names = this.chosenCategoryNames();
    const input: AddOnInput = {
      name,
      nameAr: this.nameAr().trim() || null,
      price: this.price(),
      isAvailable: this.isAvailable(),
      availableInPos: this.inPos(),
      availableInDelivery: this.inDelivery(),
      recipe: { recipeId: this.recipeId() },
      soldOn: {
        allItems: this.allItems(),
        categoryIds: this.allItems() ? [] : [...this.categoryIds()].filter((id) => this.categories().some((c) => c.id === id)),
        itemIds: this.allItems() ? [] : this.liveItems().filter((i) => this.itemIds().has(i.id) && !names.has(i.category.toLowerCase())).map((i) => i.id),
      },
    };
    this.saving.set(true);
    this.problem.set(null);
    try {
      this.ref.close(await firstValueFrom(this.menuApi.writeAddOn(this.data.addOn?.id ?? null, input)));
    } catch (error) {
      this.problem.set(errorMessage(error, 'The add-on could not be saved. · تعذر حفظ الإضافة.'));
    } finally {
      this.saving.set(false);
    }
  }

  private async load(): Promise<void> {
    try {
      const [recipes, menu] = await Promise.all([firstValueFrom(this.costing.recipes(false, true)), firstValueFrom(this.menuApi.menu())]);
      this.recipes.set(recipes);
      this.menu.set(menu);
      const own = this.choices().find((r) => r.kind === 'own');
      // Its own recipe chosen; its names kept as they are, whichever recipe is chosen next.
      if (own) {
        this.recipeId.set(own.card.recipeId);
      }
    } catch (error) {
      this.loadError.set(errorMessage(error, 'The recipes and the menu could not be loaded. · تعذر تحميل الوصفات والمنيو.'));
    } finally {
      this.loading.set(false);
    }
  }
}
