import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { MatTooltipModule } from '@angular/material/tooltip';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { Permissions } from '../../core/auth/permissions';
import { PosAdminApi, PosDiscountRule, PosVisibilityCategory, posDiscountScopes } from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, strParam } from '../../core/navigation/view-state';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { SearchField } from '../shared/search-field';
import { smartMatch } from '../shared/smart-search';
import { showPosDiscountDialog } from './pos-discount-dialog';

// POS → Discounts (خصومات نقطة البيع): the named discounts the cashier picks on the POS (أونر 100%,
// عرض 20% on the pizzas), each switched on or off here at a touch. The POS takes them at its next
// pull, and works by them offline.
@Component({
  selector: 'app-pos-discounts-page',
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule, MatTooltipModule, MoneyPipe, SearchField],
  template: `
    <div class="toolbar smart">
      <app-search-field [(value)]="search" placeholder="Discount, code or what it is on · الخصم أو الكود" />
      <span class="spacer"></span>
      @if (canManage()) {
        <button mat-flat-button class="new" (click)="edit(null)" [disabled]="loading()"><mat-icon>add</mat-icon> New discount · خصم جديد</button>
      }
    </div>
    <p class="muted small">The POS pulls these on its own, every few minutes and at its Sync, and keeps them offline. · تُسحب إلى نقطة البيع تلقائيًا.</p>
    @if (loading()) {
      <mat-progress-bar mode="indeterminate" />
    }
    @if (error(); as e) {
      <p class="error" role="alert">{{ e }}</p>
    } @else {
      <div class="table-wrap">
        <table class="grid discounts">
          <thead>
            <tr>
              <th>Code<span class="ar">الكود</span></th>
              <th>Discount<span class="ar">الخصم</span></th>
              <th class="num">Value<span class="ar">القيمة</span></th>
              <th>On<span class="ar">على</span></th>
              <th>Rules<span class="ar">الشروط</span></th>
              <th>Active<span class="ar">مفعل</span></th>
              <th class="num"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (r of shown(); track r.id) {
              <tr [class.off]="!r.isActive">
                <td class="code">{{ r.code }}</td>
                <td><strong>{{ r.nameEn }}</strong>@if (r.nameAr) { <span class="ar">{{ r.nameAr }}</span> }</td>
                <td class="num value">{{ r.type === 'Percentage' ? r.value + '%' : (r.value | money) }}</td>
                <td class="on">
                  {{ scopeOf(r).en }} <span class="ar">{{ scopeOf(r).ar }}</span>
                  @if (r.targets.length) {
                    <div class="muted small">{{ r.targets.join(', ') }}</div>
                  }
                </td>
                <td>
                  @if (r.requiresManagerPin) {
                    <span class="badge">Manager PIN · رقم المدير</span>
                  }
                  @if (r.vatOnOriginalPrice) {
                    <span class="badge">VAT on original · ضريبة على الأصل</span>
                  }
                </td>
                <td>
                  <mat-slide-toggle [checked]="r.isActive" [disabled]="!canManage() || busy() === r.id" (change)="setActive(r, $event.checked)"
                    [aria-label]="'Active: ' + r.nameEn" />
                </td>
                <td class="num actions">
                  @if (canManage()) {
                    <button mat-icon-button (click)="edit(r)" matTooltip="Edit" [attr.aria-label]="'Edit ' + r.nameEn"><mat-icon>edit</mat-icon></button>
                    <button mat-icon-button class="danger" (click)="remove(r)" matTooltip="Delete" [attr.aria-label]="'Delete ' + r.nameEn"><mat-icon>delete</mat-icon></button>
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="7" class="muted">{{ rules().length ? 'Nothing matches. · لا نتائج' : 'No POS discounts yet: add the ones the cashiers give. · لا توجد خصومات بعد' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    .code, .value { font-variant-numeric: tabular-nums; white-space: nowrap; }
    tr.off td { color: var(--mat-sys-on-surface-variant); }
    .badge {
      display: inline-block; margin: 2px 4px 2px 0; padding: 2px 10px; border-radius: 999px; font-size: 0.8em; white-space: nowrap;
      background: var(--mat-sys-surface-container-high); color: var(--mat-sys-on-surface-variant);
    }
    .actions { white-space: nowrap; }
    .danger { color: var(--mat-sys-error); }
    .small { font-size: 0.85em; }
    .spacer { flex: 1; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  `,
})
export class PosDiscountsPage {
  private readonly api = inject(PosAdminApi);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  private readonly auth = inject(AuthService);
  protected readonly rules = signal<PosDiscountRule[]>([]);
  private readonly menu = signal<PosVisibilityCategory[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly search = signal('');
  protected readonly canManage = computed(() => this.auth.can(Permissions.InventoryManage));
  protected readonly shown = computed(() =>
    this.rules().filter((r) => smartMatch(this.search(), r.code, r.nameEn, r.nameAr, ...r.targets, this.scopeOf(r).en, this.scopeOf(r).ar)),
  );

  constructor() {
    bindViewState({
      query: { q: strParam(this.search) },
      loading: () => this.loading(),
    });
    void this.load();
  }

  protected scopeOf(rule: PosDiscountRule): { en: string; ar: string } {
    return posDiscountScopes.find((s) => s.value === rule.scope) ?? { en: rule.scope, ar: '' };
  }

  protected async edit(rule: PosDiscountRule | null): Promise<void> {
    const saved = await showPosDiscountDialog(this.dialog, {
      rule, menu: this.menu(), nextSortOrder: Math.max(0, ...this.rules().map((r) => r.sortOrder)) + 1,
    });
    if (saved) {
      this.notify.info(`${saved.nameEn} saved: the POS takes it at its next sync. · تم الحفظ.`);
      await this.load();
    }
  }

  // On or off at a touch: the rule as it is, its Active switched.
  protected async setActive(rule: PosDiscountRule, isActive: boolean): Promise<void> {
    this.busy.set(rule.id);
    try {
      const { id, targets, updatedAtUtc, updatedBy, ...input } = rule;
      const saved = await firstValueFrom(this.api.saveDiscount(id, { ...input, isActive }));
      this.rules.update((all) => all.map((r) => (r.id === saved.id ? saved : r)));
    } catch (error) {
      this.notify.error(error, 'It could not be changed.');
      this.rules.update((all) => [...all]);
    } finally {
      this.busy.set(null);
    }
  }

  protected async remove(rule: PosDiscountRule): Promise<void> {
    if (!confirm(`Delete ${rule.nameEn}? The checks it was given on keep its name. · حذف الخصم؟`)) {
      return;
    }
    try {
      await firstValueFrom(this.api.deleteDiscount(rule.id));
      this.rules.update((all) => all.filter((r) => r.id !== rule.id));
    } catch (error) {
      this.notify.error(error, 'It could not be deleted.');
    }
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      const [rules, menu] = await Promise.all([firstValueFrom(this.api.discounts()), firstValueFrom(this.api.menuVisibility())]);
      this.rules.set(rules);
      this.menu.set(menu);
    } catch (error) {
      this.error.set(errorMessage(error, 'The POS discounts could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
  }
}
