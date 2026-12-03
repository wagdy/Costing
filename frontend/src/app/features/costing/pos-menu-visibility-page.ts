import { Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { firstValueFrom } from 'rxjs';
import { AuthService } from '../../core/auth/auth.service';
import { Permissions } from '../../core/auth/permissions';
import { PosAdminApi, PosVisibilityCategory, PosVisibilityItem } from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, setMemory, strParam } from '../../core/navigation/view-state';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { SearchField } from '../shared/search-field';
import { smartMatch } from '../shared/smart-search';

// POS → Menu visibility (ظهور أصناف الكاشير): the menu as the Menu tab keeps it, its codes, names and
// prices read only, with whether each category and item is shown on the POS, switched at a touch. A
// category off takes every item in it off the POS; the delivery app's menu is not changed by any of it.
@Component({
  selector: 'app-pos-menu-visibility-page',
  imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule, MoneyPipe, SearchField],
  template: `
    <div class="toolbar smart">
      <app-search-field [(value)]="search" placeholder="Item, code or category · الصنف أو الكود أو القسم" />
      <span class="spacer"></span>
      <span class="count muted">{{ shownOnPos() }} of {{ itemCount() }} items on the POS · صنف ظاهر</span>
      <button mat-button (click)="expandAll(!allOpen())">{{ allOpen() ? 'Collapse all · طي الكل' : 'Expand all · فتح الكل' }}</button>
    </div>
    <p class="muted small">Names, codes and prices are the Menu tab's. Hidden here, an item is off the POS only. · الأسماء والأسعار من قائمة الطعام.</p>
    @if (loading()) {
      <mat-progress-bar mode="indeterminate" />
    }
    @if (error(); as e) {
      <p class="error" role="alert">{{ e }}</p>
    } @else {
      <div class="tree" role="tree" aria-label="Menu visibility">
        @for (c of filtered(); track c.id) {
          <section class="category" [class.off]="!c.showOnPos" role="treeitem" [attr.aria-expanded]="isOpen(c.id)">
            <div class="cat-row">
              <button mat-icon-button class="open" (click)="toggleOpen(c.id)" [attr.aria-label]="(isOpen(c.id) ? 'Collapse ' : 'Expand ') + c.name">
                <mat-icon>{{ isOpen(c.id) ? 'expand_more' : 'chevron_right' }}</mat-icon>
              </button>
              <strong class="name">{{ c.name }}@if (c.nameAr) { <span class="ar">{{ c.nameAr }}</span> }</strong>
              <span class="muted small">{{ c.items.length }} items · صنف</span>
              <span class="spacer"></span>
              <mat-slide-toggle [checked]="c.showOnPos" [disabled]="!canManage() || busy() === 'c' + c.id" (change)="showCategory(c, $event.checked)"
                [aria-label]="'Show on POS: ' + c.name">Show on POS · ظاهر</mat-slide-toggle>
            </div>
            @if (isOpen(c.id)) {
              <table class="grid items" role="group">
                <thead>
                  <tr><th>Code<span class="ar">الكود</span></th><th>Item<span class="ar">الصنف</span></th><th class="num">Price<span class="ar">السعر</span></th><th>Show on POS<span class="ar">ظاهر</span></th></tr>
                </thead>
                <tbody>
                  @for (i of c.items; track i.code) {
                    <tr [class.off]="!c.showOnPos || !i.showOnPos">
                      <td class="code">{{ i.code }}</td>
                      <td>
                        {{ i.name }}@if (i.nameAr) { <span class="ar">{{ i.nameAr }}</span> }
                        @if (i.sizes) { <span class="badge">{{ i.sizes }} sizes · أحجام</span> }
                        @if (i.isCombo) { <span class="badge">Combo · عرض</span> }
                        @if (!i.isAvailable) { <span class="badge">Off sale · غير متاح</span> }
                      </td>
                      <td class="num price">{{ i.pricedByAddOns ? 'By add-ons · حسب الإضافات' : (i.price | money) }}</td>
                      <td>
                        <mat-slide-toggle [checked]="i.showOnPos" [disabled]="!canManage() || busy() === 'i' + i.code" (change)="showItem(c, i, $event.checked)"
                          [aria-label]="'Show on POS: ' + i.name" />
                        @if (!c.showOnPos && i.showOnPos) {
                          <span class="muted small">Hidden with its category · مخفي مع القسم</span>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            }
          </section>
        } @empty {
          <p class="muted">{{ menu().length ? 'Nothing matches. · لا نتائج' : 'The menu has no categories yet. · لا توجد أقسام' }}</p>
        }
      </div>
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    .tree { display: grid; gap: 10px; }
    .category { border: 1px solid var(--mat-sys-outline-variant); border-radius: 14px; background: var(--mat-sys-surface); }
    .category.off { background: var(--mat-sys-surface-container-low); }
    .cat-row { display: flex; align-items: center; gap: 10px; min-height: 56px; padding: 4px 14px 4px 4px; }
    .category.off .name { color: var(--mat-sys-on-surface-variant); text-decoration: line-through; }
    table.items { margin: 0 14px 12px; width: calc(100% - 28px); }
    tr.off td { color: var(--mat-sys-on-surface-variant); }
    .code, .price { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .badge {
      display: inline-block; margin-inline-start: 6px; padding: 1px 8px; border-radius: 999px; font-size: 0.78em;
      background: var(--mat-sys-surface-container-high); color: var(--mat-sys-on-surface-variant);
    }
    .small { font-size: 0.85em; }
    .spacer { flex: 1; }
    .count { white-space: nowrap; }
  `,
})
export class PosMenuVisibilityPage {
  private readonly api = inject(PosAdminApi);
  private readonly notify = inject(NotifyService);
  private readonly auth = inject(AuthService);
  protected readonly menu = signal<PosVisibilityCategory[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly search = signal('');
  private readonly open = signal(new Set<number>());
  protected readonly canManage = computed(() => this.auth.can(Permissions.InventoryManage));
  protected readonly itemCount = computed(() => this.menu().reduce((n, c) => n + c.items.length, 0));
  protected readonly shownOnPos = computed(() => this.menu().reduce((n, c) => n + (c.showOnPos ? c.items.filter((i) => i.showOnPos).length : 0), 0));
  protected readonly allOpen = computed(() => this.menu().length > 0 && this.menu().every((c) => this.open().has(c.id)));
  // A search keeps the categories it names whole, and of the others the items it finds (opened).
  protected readonly filtered = computed(() => {
    const needle = this.search();
    if (!needle.trim()) {
      return this.menu();
    }
    return this.menu()
      .map((c) => (smartMatch(needle, c.name, c.nameAr) ? c : { ...c, items: c.items.filter((i) => smartMatch(needle, i.code, i.name, i.nameAr)) }))
      .filter((c) => c.items.length > 0 || smartMatch(needle, c.name, c.nameAr));
  });

  constructor() {
    bindViewState({
      query: { q: strParam(this.search) },
      memory: { open: setMemory(this.open) },
      loading: () => this.loading(),
    });
    void this.load();
  }

  protected isOpen(id: number): boolean {
    return this.open().has(id) || !!this.search().trim();
  }

  protected toggleOpen(id: number): void {
    const next = new Set(this.open());
    if (!next.delete(id)) next.add(id);
    this.open.set(next);
  }

  protected expandAll(open: boolean): void {
    this.open.set(open ? new Set(this.menu().map((c) => c.id)) : new Set());
  }

  protected async showCategory(category: PosVisibilityCategory, show: boolean): Promise<void> {
    this.busy.set('c' + category.id);
    this.patch(category.id, (c) => ({ ...c, showOnPos: show }));
    try {
      const saved = await firstValueFrom(this.api.showCategory(category.id, show));
      this.patch(category.id, () => saved);
    } catch (error) {
      this.patch(category.id, (c) => ({ ...c, showOnPos: !show }));
      this.notify.error(error, 'It could not be changed.');
    } finally {
      this.busy.set(null);
    }
  }

  protected async showItem(category: PosVisibilityCategory, item: PosVisibilityItem, show: boolean): Promise<void> {
    this.busy.set('i' + item.code);
    const set = (value: boolean) => this.patch(category.id, (c) => ({ ...c, items: c.items.map((i) => (i.code === item.code ? { ...i, showOnPos: value } : i)) }));
    set(show);
    try {
      const saved = await firstValueFrom(this.api.showItem(item.code, show));
      set(saved.showOnPos);
    } catch (error) {
      set(!show);
      this.notify.error(error, 'It could not be changed.');
    } finally {
      this.busy.set(null);
    }
  }

  private patch(id: number, change: (c: PosVisibilityCategory) => PosVisibilityCategory): void {
    this.menu.update((all) => all.map((c) => (c.id === id ? change(c) : c)));
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.menu.set(await firstValueFrom(this.api.menuVisibility()));
    } catch (error) {
      this.error.set(errorMessage(error, 'The menu could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
  }
}
