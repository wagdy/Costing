import { DatePipe } from '@angular/common';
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
import { PosAdminApi, PosUser, posUserRoles } from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, strParam } from '../../core/navigation/view-state';
import { NotifyService } from '../../core/ui/notify.service';
import { SearchField } from '../shared/search-field';
import { smartMatch } from '../shared/smart-search';
import { showPosUserDialog } from './pos-user-dialog';

// POS → Users (مستخدمو الكاشير): the POS's staff, their roles, what they may do and the most they may
// discount, each deactivated here at a touch, never the last active manager. Their PINs are set here,
// never shown, and reach the POS only as salted hashes it signs them in by, offline.
@Component({
  selector: 'app-pos-users-page',
  imports: [DatePipe, MatButtonModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule, MatTooltipModule, SearchField],
  template: `
    <div class="toolbar smart">
      <app-search-field [(value)]="search" placeholder="Name or role · الاسم أو الدور" />
      <span class="spacer"></span>
      @if (canManage()) {
        <button mat-flat-button class="new" (click)="edit(null)"><mat-icon>person_add</mat-icon> New POS user · مستخدم جديد</button>
      }
    </div>
    <p class="muted small">Once there is one here, the POS's own Staff screen says they are managed in Costing. · يُدار من التكاليف.</p>
    @if (loading()) {
      <mat-progress-bar mode="indeterminate" />
    }
    @if (error(); as e) {
      <p class="error" role="alert">{{ e }}</p>
    } @else {
      <div class="table-wrap">
        <table class="grid users">
          <thead>
            <tr>
              <th>Name<span class="ar">الاسم</span></th>
              <th>Role<span class="ar">الدور</span></th>
              <th>Permissions<span class="ar">الصلاحيات</span></th>
              <th class="num">Most discount<span class="ar">أقصى خصم</span></th>
              <th>PIN<span class="ar">الرقم السري</span></th>
              <th>Active<span class="ar">نشط</span></th>
              <th class="num"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (u of shown(); track u.id) {
              <tr [class.off]="!u.isActive">
                <td><strong>{{ u.name }}</strong></td>
                <td>{{ roleOf(u).en }} <span class="ar">{{ roleOf(u).ar }}</span></td>
                <td>{{ u.permissions === null ? "Their role's · صلاحيات الدور" : u.permissions.length + ' chosen · مختارة' }}</td>
                <td class="num">{{ u.maxDiscountPercent === null ? 'POS limit · حد نقطة البيع' : u.maxDiscountPercent + '%' }}</td>
                <td class="muted small">{{ u.hasPin ? 'Set ' + (u.pinSetAtUtc | date: 'd MMM y') : '—' }}</td>
                <td>
                  <mat-slide-toggle [checked]="u.isActive" [disabled]="!canManage() || busy() === u.id || isLastManager(u)" (change)="setActive(u, $event.checked)"
                    [aria-label]="'Active: ' + u.name" [matTooltip]="isLastManager(u) ? 'The only active POS manager · آخر مدير نشط' : ''" />
                </td>
                <td class="num actions">
                  @if (canManage()) {
                    <button mat-icon-button (click)="edit(u)" matTooltip="Edit" [attr.aria-label]="'Edit ' + u.name"><mat-icon>edit</mat-icon></button>
                  }
                </td>
              </tr>
            } @empty {
              <tr><td colspan="7" class="muted">{{ users().length ? 'Nothing matches. · لا نتائج' : 'No POS users here yet: the POS keeps its own until you add one. · لا يوجد مستخدمون بعد' }}</td></tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    tr.off td { color: var(--mat-sys-on-surface-variant); }
    .actions { white-space: nowrap; }
    .small { font-size: 0.85em; }
    .spacer { flex: 1; }
    .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  `,
})
export class PosUsersPage {
  private readonly api = inject(PosAdminApi);
  private readonly dialog = inject(MatDialog);
  private readonly notify = inject(NotifyService);
  private readonly auth = inject(AuthService);
  protected readonly users = signal<PosUser[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly search = signal('');
  // A PIN and what someone may do on the POS: whoever keeps the users.
  protected readonly canManage = computed(() => this.auth.can(Permissions.UsersManage));
  protected readonly shown = computed(() => this.users().filter((u) => smartMatch(this.search(), u.name, this.roleOf(u).en, this.roleOf(u).ar)));
  private readonly activeManagers = computed(() => this.users().filter((u) => u.isActive && u.role === 'Manager').length);

  constructor() {
    bindViewState({
      query: { q: strParam(this.search) },
      loading: () => this.loading(),
    });
    void this.load();
  }

  protected roleOf(user: PosUser): { en: string; ar: string } {
    return posUserRoles.find((r) => r.value === user.role) ?? { en: user.role, ar: '' };
  }

  protected isLastManager(user: PosUser): boolean {
    return user.isActive && user.role === 'Manager' && this.activeManagers() === 1;
  }

  protected async edit(user: PosUser | null): Promise<void> {
    const saved = await showPosUserDialog(this.dialog, { user, lastManager: !!user && this.isLastManager(user) });
    if (saved) {
      this.notify.info(`${saved.name} saved: the POS takes it at its next sync. · تم الحفظ.`);
      await this.load();
    }
  }

  protected async setActive(user: PosUser, isActive: boolean): Promise<void> {
    this.busy.set(user.id);
    try {
      const saved = await firstValueFrom(this.api.saveUser(user.id, {
        name: user.name, role: user.role, permissions: user.permissions, maxDiscountPercent: user.maxDiscountPercent, isActive,
      }));
      this.users.update((all) => all.map((u) => (u.id === saved.id ? saved : u)));
    } catch (error) {
      this.notify.error(error, 'It could not be changed.');
      this.users.update((all) => [...all]);
    } finally {
      this.busy.set(null);
    }
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.error.set(null);
    try {
      this.users.set(await firstValueFrom(this.api.users()));
    } catch (error) {
      this.error.set(errorMessage(error, 'The POS users could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
  }
}
