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
import { PosAdminApi, PosUser, posPermissionKeys, posRoleDefaults, posUserRoles } from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, strParam } from '../../core/navigation/view-state';
import { NotifyService } from '../../core/ui/notify.service';
import { SearchField } from '../shared/search-field';
import { smartMatch } from '../shared/smart-search';
import { showPosUserPasswordDialog, showPosUserPinDialog } from './pos-user-credential-dialogs';
import { showPosUserDialog } from './pos-user-dialog';

// POS → Users (مستخدمو الكاشير): the POS's staff, their roles, what they may do and the most they may
// discount, each deactivated here at a touch, never the last active manager. Their PINs are set here,
// never shown, and reach the POS only as salted hashes it signs them in by, offline.
@Component({
  selector: 'app-pos-users-page',
  imports: [DatePipe, MatButtonModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule, MatTooltipModule, SearchField],
  template: `
    <div class="toolbar smart">
      <app-search-field [(value)]="search" placeholder="Name, email, code, department, or role · الاسم أو البريد أو الكود أو الدور" />
      <span class="spacer"></span>
      @if (canManage()) {
        <button mat-flat-button class="new" (click)="edit(null)">
          <mat-icon>person_add</mat-icon> Add employee from HR · إضافة موظف من شؤون العاملين
        </button>
      }
    </div>
    <p class="muted small">Once there is one here, the POS's own Staff screen says they are managed in Costing. Edits sync to OtantikPOS on its next Sync (مزامنة). · يُدار من التكاليف ويتزامن مع نقطة البيع.</p>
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
              <th>Sign-in<span class="ar">الدخول</span></th>
              <th>Status<span class="ar">الحالة</span></th>
              <th class="num"><span class="visually-hidden">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (u of shown(); track u.id) {
              <tr [class.off]="!u.isActive">
                <td>
                  <div class="name-cell">
                    <strong>{{ u.name }}</strong>
                    @if (u.hrEmployeeId) {
                      <span class="hr-badge">HR · شؤون العاملين</span>
                    }
                  </div>
                  @if (u.email) {
                    <div class="muted small">{{ u.email }}</div>
                  }
                  @if (u.employeeCode || u.department) {
                    <div class="muted small">{{ joinMeta(u.employeeCode, u.department) }}</div>
                  }
                </td>
                <td>{{ roleOf(u).en }} <span class="ar">{{ roleOf(u).ar }}</span></td>
                <td>{{ permissionsLabel(u) }}</td>
                <td class="num">{{ u.maxDiscountPercent === null ? 'POS limit · حد نقطة البيع' : u.maxDiscountPercent + '%' }}</td>
                <td class="muted small">
                  <div>{{ u.hasPin ? 'PIN ' + (u.pinSetAtUtc | date: 'd MMM y') : 'No PIN · بدون رقم سري' }}</div>
                  @if (u.hasPassword) {
                    <div>Password set · كلمة مرور مفعّلة</div>
                  }
                </td>
                <td>
                  <div class="status-cell">
                    <mat-slide-toggle [checked]="u.isActive" [disabled]="!canManage() || busy() === u.id || isLastManager(u)" (change)="setActive(u, $event.checked)"
                      [aria-label]="'Active: ' + u.name" [matTooltip]="isLastManager(u) ? 'The only active POS manager · آخر مدير نشط' : ''" />
                    <span class="status-pill" [class.suspended]="!u.isActive">{{ u.isActive ? 'Active · نشط' : 'Suspended · موقوف' }}</span>
                  </div>
                </td>
                <td class="num actions">
                  @if (canManage()) {
                    <button mat-icon-button (click)="edit(u, true)" matTooltip="Permissions · الصلاحيات" [attr.aria-label]="'Permissions ' + u.name"><mat-icon>tune</mat-icon></button>
                    <button mat-icon-button (click)="changePin(u)" matTooltip="PIN · الرقم السري" [attr.aria-label]="'PIN ' + u.name"><mat-icon>pin</mat-icon></button>
                    <button mat-icon-button (click)="changePassword(u)" matTooltip="Password & Email · كلمة المرور" [attr.aria-label]="'Password ' + u.name"><mat-icon>key</mat-icon></button>
                    <button mat-icon-button (click)="edit(u)" matTooltip="Edit · تعديل" [attr.aria-label]="'Edit ' + u.name"><mat-icon>edit</mat-icon></button>
                  }
                </td>
              </tr>
            } @empty {
              <tr>
                <td colspan="7" class="muted">
                  {{ users().length ? 'Nothing matches. · لا نتائج' : 'No POS users here yet. Click Sync (مزامنة) in OtantikPOS to automatically import your existing POS staff, or add an employee from HR. · لا يوجد مستخدمون بعد — اضغط "مزامنة" في OtantikPOS لاستيراد موظفي نقطة البيع تلقائياً.' }}
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    tr.off td { color: var(--mat-sys-on-surface-variant); }
    .name-cell, .status-cell { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .hr-badge { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; background: var(--mat-sys-secondary-container); color: var(--mat-sys-on-secondary-container); font-size: 0.74rem; font-weight: 600; white-space: nowrap; }
    .status-pill { font-size: 0.76rem; color: var(--mat-sys-on-surface-variant); white-space: nowrap; }
    .status-pill.suspended { color: var(--mat-sys-error); font-weight: 500; }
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
  protected readonly shown = computed(() =>
    this.users().filter((u) =>
      smartMatch(this.search(), u.name, u.email ?? '', u.employeeCode ?? '', u.department ?? '', this.roleOf(u).en, this.roleOf(u).ar),
    ),
  );
  private readonly activeManagers = computed(() => this.users().filter((u) => u.isActive && u.role === 'Manager').length);

  constructor() {
    bindViewState({
      query: { q: strParam(this.search) },
      loading: () => this.loading(),
    });
    void this.load();
  }

  protected joinMeta(...parts: (string | null | undefined)[]): string {
    return parts.filter((p): p is string => !!p).join(' · ');
  }

  protected roleOf(user: PosUser): { en: string; ar: string } {
    return posUserRoles.find((r) => r.value === user.role) ?? { en: user.role, ar: '' };
  }

  protected permissionsLabel(user: PosUser): string {
    const total = posPermissionKeys.length;
    if (user.permissions === null) {
      const count = posRoleDefaults[user.role]?.length ?? total;
      return `Role defaults (${count}/${total}) · صلاحيات الدور`;
    }
    return `${user.permissions.length}/${total} custom · صلاحية مخصصة`;
  }

  protected isLastManager(user: PosUser): boolean {
    return user.isActive && user.role === 'Manager' && this.activeManagers() === 1;
  }

  protected async edit(user: PosUser | null, focusPermissions = false): Promise<void> {
    const saved = await showPosUserDialog(this.dialog, { user, lastManager: !!user && this.isLastManager(user), focusPermissions });
    if (saved) {
      this.notify.info(`${saved.name} saved: the POS takes it at its next sync. · تم الحفظ.`);
      await this.load();
    }
  }

  protected async changePin(user: PosUser): Promise<void> {
    const saved = await showPosUserPinDialog(this.dialog, user);
    if (saved) {
      this.notify.info(`${saved.name} PIN updated: sync OtantikPOS to apply. · تم تحديث الرقم السري.`);
      await this.load();
    }
  }

  protected async changePassword(user: PosUser): Promise<void> {
    const saved = await showPosUserPasswordDialog(this.dialog, user);
    if (saved) {
      this.notify.info(`${saved.name} password/email updated: sync OtantikPOS to apply. · تم تحديث كلمة المرور.`);
      await this.load();
    }
  }

  protected async setActive(user: PosUser, isActive: boolean): Promise<void> {
    this.busy.set(user.id);
    try {
      const saved = await firstValueFrom(this.api.saveUser(user.id, {
        name: user.name,
        role: user.role,
        permissions: user.permissions,
        maxDiscountPercent: user.maxDiscountPercent,
        isActive,
        hrEmployeeId: user.hrEmployeeId ?? null,
        employeeCode: user.employeeCode ?? null,
        department: user.department ?? null,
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
