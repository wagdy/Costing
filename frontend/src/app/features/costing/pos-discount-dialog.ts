import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { firstValueFrom } from 'rxjs';
import {
  PosAdminApi, PosDiscountRule, PosDiscountScope, PosDiscountType, PosVisibilityCategory, posDiscountScopes, posDiscountTypes,
} from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { smartMatch } from '../shared/smart-search';

export interface PosDiscountDialogData {
  rule: PosDiscountRule | null;
  // The menu as POS → Menu visibility reads it: its categories and items to choose from.
  menu: PosVisibilityCategory[];
  nextSortOrder: number;
}

// A named POS discount (خصم جاهز), added or changed: its code and names, a share or an amount, on the
// whole check or on the categories or items chosen (from the menu, by touch), a manager's PIN
// always or not, the VAT on the price before it or not.
@Component({
  selector: 'app-pos-discount-dialog',
  imports: [
    FormsModule, MatButtonModule, MatButtonToggleModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatIconModule, MatInputModule, MoneyPipe,
  ],
  template: `
    <h2 mat-dialog-title>{{ data.rule ? 'Edit discount · تعديل الخصم' : 'New discount · خصم جديد' }}</h2>
    <mat-dialog-content class="form">
      <div class="row">
        <mat-form-field class="code">
          <mat-label>Code · الكود</mat-label>
          <input matInput [ngModel]="code()" (ngModelChange)="code.set($event)" maxlength="20" placeholder="OWNER" aria-label="Code" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>Name · الاسم</mat-label>
          <input matInput [ngModel]="nameEn()" (ngModelChange)="nameEn.set($event)" maxlength="100" placeholder="Owner" aria-label="Name" />
        </mat-form-field>
        <mat-form-field>
          <mat-label>Arabic name · الاسم بالعربية</mat-label>
          <input matInput dir="rtl" lang="ar" [ngModel]="nameAr()" (ngModelChange)="nameAr.set($event)" maxlength="100" placeholder="أونر" aria-label="Arabic name" />
        </mat-form-field>
      </div>

      <div class="row">
        <mat-button-toggle-group [value]="type()" (change)="type.set($event.value)" aria-label="Type" hideSingleSelectionIndicator>
          @for (t of types; track t.value) {
            <mat-button-toggle [value]="t.value">{{ t.en }} · {{ t.ar }}</mat-button-toggle>
          }
        </mat-button-toggle-group>
        <mat-form-field class="value">
          <mat-label>{{ type() === 'Percentage' ? 'Percent · النسبة' : 'Amount · المبلغ' }}</mat-label>
          <input matInput type="number" min="0" [max]="type() === 'Percentage' ? 100 : null" step="0.01" [ngModel]="value()" (ngModelChange)="value.set($event)"
            aria-label="Value" />
          <span matTextSuffix>{{ type() === 'Percentage' ? '%' : 'L.E' }}</span>
        </mat-form-field>
      </div>

      <h3>On · على</h3>
      <mat-button-toggle-group class="scope" [value]="scope()" (change)="scope.set($event.value)" aria-label="Scope" hideSingleSelectionIndicator>
        @for (s of scopes; track s.value) {
          <mat-button-toggle [value]="s.value">{{ s.en }} · {{ s.ar }}</mat-button-toggle>
        }
      </mat-button-toggle-group>

      @if (scope() === 'Categories') {
        <div class="picks categories" role="group" aria-label="Categories">
          @for (c of data.menu; track c.id) {
            <button type="button" class="chip" [class.on]="categories().has(c.id)" [attr.aria-pressed]="categories().has(c.id)" (click)="toggleCategory(c.id)">
              @if (categories().has(c.id)) {
                <mat-icon>check</mat-icon>
              }
              {{ c.name }}@if (c.nameAr) { <span class="ar">{{ c.nameAr }}</span> }
            </button>
          }
        </div>
      }
      @if (scope() === 'Items') {
        @if (chosenItems().length) {
          <div class="picks chosen" aria-label="Items chosen">
            @for (i of chosenItems(); track i.code) {
              <button type="button" class="chip on" (click)="toggleItem(i.code)" [attr.aria-label]="'Remove ' + i.name"><mat-icon>close</mat-icon>{{ i.code }} {{ i.name }}</button>
            }
          </div>
        }
        <mat-form-field class="find">
          <mat-label>Find an item · ابحث عن صنف</mat-label>
          <input matInput [ngModel]="find()" (ngModelChange)="find.set($event ?? '')" aria-label="Find an item" />
        </mat-form-field>
        <ul class="item-list" role="listbox" aria-label="Items" aria-multiselectable="true">
          @for (i of foundItems(); track i.code) {
            <li>
              <button type="button" role="option" class="item" [class.on]="items().has(i.code)" [attr.aria-selected]="items().has(i.code)" (click)="toggleItem(i.code)">
                <span class="box">@if (items().has(i.code)) { <mat-icon>check</mat-icon> }</span>
                <span class="code">{{ i.code }}</span>
                <span class="name">{{ i.name }}@if (i.nameAr) { <span class="ar">{{ i.nameAr }}</span> }</span>
                <span class="cat">{{ i.category }}</span>
                <span class="price">{{ i.price | money }}</span>
              </button>
            </li>
          } @empty {
            <li class="muted">Nothing matches. · لا نتائج</li>
          }
        </ul>
      }

      <div class="checks">
        <mat-checkbox [ngModel]="requiresManagerPin()" (ngModelChange)="requiresManagerPin.set($event)">
          A manager's PIN, always · يتطلب رقم المدير دائمًا
        </mat-checkbox>
        <mat-checkbox [ngModel]="vatOnOriginalPrice()" (ngModelChange)="vatOnOriginalPrice.set($event)">
          VAT on the price before the discount · الضريبة على السعر قبل الخصم
        </mat-checkbox>
        <mat-checkbox [ngModel]="isActive()" (ngModelChange)="isActive.set($event)">Active on the POS · مفعل على نقطة البيع</mat-checkbox>
      </div>
      <mat-form-field class="sort">
        <mat-label>Order on the POS · الترتيب</mat-label>
        <input matInput type="number" step="1" [ngModel]="sortOrder()" (ngModelChange)="sortOrder.set($event)" aria-label="Order" />
      </mat-form-field>

      @if (problem(); as p) {
        <p class="error" role="alert">{{ p }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="ref.close()" [disabled]="saving()">Cancel · إلغاء</button>
      <button mat-flat-button type="button" class="save" (click)="save()" [disabled]="saving()"><mat-icon>save</mat-icon> Save · حفظ</button>
    </mat-dialog-actions>
  `,
  styleUrl: './costing.scss',
  styles: `
    .form { display: grid; gap: 10px; min-width: min(760px, 90vw); }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .row mat-form-field { flex: 1 1 180px; }
    .code, .value, .sort { max-width: 180px; }
    h3 { margin: 4px 0 0; font-size: 0.95rem; }
    .scope, .row mat-button-toggle-group { --mat-standard-button-toggle-height: 44px; }
    .picks { display: flex; flex-wrap: wrap; gap: 8px; }
    .chip {
      display: inline-flex; align-items: center; gap: 4px; min-height: 44px; padding: 6px 14px; border-radius: 999px;
      border: 1px solid var(--mat-sys-outline-variant); background: var(--mat-sys-surface); color: inherit; font: inherit; cursor: pointer;
    }
    .chip.on { border-color: var(--mat-sys-primary); background: color-mix(in srgb, var(--mat-sys-primary) 12%, transparent); font-weight: 600; }
    .chip mat-icon { width: 18px; height: 18px; font-size: 18px; }
    .item-list { list-style: none; margin: 0; padding: 0; max-height: 280px; overflow-y: auto; border: 1px solid var(--mat-sys-outline-variant); border-radius: 12px; }
    .item {
      display: grid; grid-template-columns: 28px 56px 1fr auto auto; gap: 10px; align-items: center; width: 100%; min-height: 48px; padding: 6px 12px;
      border: 0; border-bottom: 1px solid var(--mat-sys-outline-variant); background: transparent; color: inherit; font: inherit; text-align: start; cursor: pointer;
    }
    .item.on { background: color-mix(in srgb, var(--mat-sys-primary) 8%, transparent); }
    .box { display: grid; place-items: center; width: 22px; height: 22px; border: 2px solid var(--mat-sys-outline); border-radius: 6px; }
    .item.on .box { border-color: var(--mat-sys-primary); background: var(--mat-sys-primary); color: var(--mat-sys-on-primary); }
    .box mat-icon { width: 16px; height: 16px; font-size: 16px; }
    .cat, .code { color: var(--mat-sys-on-surface-variant); font-size: 0.85em; }
    .price { font-variant-numeric: tabular-nums; }
    .checks { display: grid; gap: 4px; }
    .find { width: 100%; }
  `,
})
export class PosDiscountDialog {
  protected readonly data = inject<PosDiscountDialogData>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<PosDiscountDialog, PosDiscountRule>);
  private readonly api = inject(PosAdminApi);
  protected readonly types = posDiscountTypes;
  protected readonly scopes = posDiscountScopes;

  protected readonly code = signal(this.data.rule?.code ?? '');
  protected readonly nameEn = signal(this.data.rule?.nameEn ?? '');
  protected readonly nameAr = signal(this.data.rule?.nameAr ?? '');
  protected readonly type = signal<PosDiscountType>(this.data.rule?.type ?? 'Percentage');
  protected readonly value = signal<number | null>(this.data.rule?.value ?? null);
  protected readonly scope = signal<PosDiscountScope>(this.data.rule?.scope ?? 'EntireCheck');
  protected readonly categories = signal(new Set<number>(this.data.rule?.categoryIds ?? []));
  protected readonly items = signal(new Set<number>(this.data.rule?.itemIds ?? []));
  protected readonly requiresManagerPin = signal(this.data.rule?.requiresManagerPin ?? false);
  protected readonly vatOnOriginalPrice = signal(this.data.rule?.vatOnOriginalPrice ?? false);
  protected readonly isActive = signal(this.data.rule?.isActive ?? true);
  protected readonly sortOrder = signal<number>(this.data.rule?.sortOrder ?? this.data.nextSortOrder);
  protected readonly find = signal('');
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);

  private readonly allItems = computed(() =>
    this.data.menu.flatMap((c) => c.items.map((i) => ({ code: i.code, name: i.name, nameAr: i.nameAr, price: i.price, category: c.name }))),
  );
  protected readonly chosenItems = computed(() => this.allItems().filter((i) => this.items().has(i.code)));
  // What the search finds, the first 60 (a code, a name in either language, a category).
  protected readonly foundItems = computed(() =>
    this.allItems().filter((i) => smartMatch(this.find(), i.code, i.name, i.nameAr, i.category)).slice(0, 60),
  );

  protected toggleCategory(id: number): void {
    const next = new Set(this.categories());
    if (!next.delete(id)) next.add(id);
    this.categories.set(next);
  }

  protected toggleItem(code: number): void {
    const next = new Set(this.items());
    if (!next.delete(code)) next.add(code);
    this.items.set(next);
  }

  protected async save(): Promise<void> {
    const value = Number(this.value());
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(this.code().trim())) {
      this.problem.set('A code is 1 to 20 letters, digits or dashes: OWNER, PROMO-20. · كود الخصم حروف وأرقام.');
      return;
    }
    if (!this.nameEn().trim()) {
      this.problem.set('Name the discount in English. · اكتب اسم الخصم بالإنجليزية.');
      return;
    }
    if (!(value > 0) || (this.type() === 'Percentage' && value > 100)) {
      this.problem.set(this.type() === 'Percentage' ? 'A percentage is more than 0 and 100 at most. · النسبة من 0 إلى 100.' : 'An amount off is more than nothing. · المبلغ أكبر من صفر.');
      return;
    }
    if (this.scope() === 'Categories' && this.categories().size === 0) {
      this.problem.set('Choose the categories the discount is on. · اختر الأقسام.');
      return;
    }
    if (this.scope() === 'Items' && this.items().size === 0) {
      this.problem.set('Choose the items the discount is on. · اختر الأصناف.');
      return;
    }
    this.saving.set(true);
    this.problem.set(null);
    try {
      const saved = await firstValueFrom(
        this.api.saveDiscount(this.data.rule?.id ?? crypto.randomUUID(), {
          code: this.code().trim(), nameEn: this.nameEn().trim(), nameAr: this.nameAr().trim() || null, type: this.type(), value, scope: this.scope(),
          categoryIds: this.scope() === 'Categories' ? [...this.categories()] : [], itemIds: this.scope() === 'Items' ? [...this.items()] : [],
          requiresManagerPin: this.requiresManagerPin(), vatOnOriginalPrice: this.vatOnOriginalPrice(), isActive: this.isActive(),
          sortOrder: Number(this.sortOrder()) || 0,
        }),
      );
      this.ref.close(saved);
    } catch (error) {
      this.problem.set(errorMessage(error, 'The discount could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }
}

export function showPosDiscountDialog(dialog: MatDialog, data: PosDiscountDialogData): Promise<PosDiscountRule | undefined> {
  return firstValueFrom(
    dialog.open<PosDiscountDialog, PosDiscountDialogData, PosDiscountRule>(PosDiscountDialog, { data, width: '820px', maxWidth: '96vw', autoFocus: 'dialog' })
      .afterClosed(),
  );
}
