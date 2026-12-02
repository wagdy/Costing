import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { firstValueFrom } from 'rxjs';
import { PosAdminApi, PosUser, PosUserRole, posPermissions, posUserRoles } from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';

export interface PosUserDialogData {
  user: PosUser | null;
  // The only active manager: never made something else or deactivated here.
  lastManager: boolean;
}

// A member of the POS's staff, added or changed: their name, role, what they may do (their role's, or
// the POS permissions ticked), the most they may take off without a manager, and their PIN: typed to
// set or reset it, never shown, sent to the POS only as a salted hash.
@Component({
  selector: 'app-pos-user-dialog',
  imports: [FormsModule, MatButtonModule, MatButtonToggleModule, MatCheckboxModule, MatDialogModule, MatFormFieldModule, MatIconModule, MatInputModule],
  template: `
    <h2 mat-dialog-title>{{ data.user ? 'Edit POS user · تعديل مستخدم' : 'New POS user · مستخدم جديد' }}</h2>
    <mat-dialog-content class="form">
      <div class="row">
        <mat-form-field>
          <mat-label>Name · الاسم</mat-label>
          <input matInput [ngModel]="name()" (ngModelChange)="name.set($event)" maxlength="200" aria-label="Name" />
        </mat-form-field>
        <mat-form-field class="pin">
          <mat-label>{{ data.user ? 'New PIN · رقم سري جديد' : 'PIN · الرقم السري' }}</mat-label>
          <input matInput type="password" inputmode="numeric" autocomplete="new-password" maxlength="4" [ngModel]="pin()" (ngModelChange)="pin.set($event ?? '')"
            aria-label="PIN" />
          <mat-hint>{{ data.user ? 'Blank keeps the PIN they have · فارغ يبقي الرقم الحالي' : 'Four digits · 4 أرقام' }}</mat-hint>
        </mat-form-field>
      </div>

      <h3>Role · الدور</h3>
      <mat-button-toggle-group class="roles" [value]="role()" (change)="setRole($event.value)" [disabled]="data.lastManager" aria-label="Role"
        hideSingleSelectionIndicator>
        @for (r of roles; track r.value) {
          <mat-button-toggle [value]="r.value">{{ r.en }} · {{ r.ar }}</mat-button-toggle>
        }
      </mat-button-toggle-group>
      @if (data.lastManager) {
        <p class="muted small">The only active POS manager: make someone else a manager first. · آخر مدير نشط.</p>
      }

      @if (role() !== 'Manager') {
        <mat-checkbox [ngModel]="custom()" (ngModelChange)="custom.set($event)">Permissions of their own · صلاحيات خاصة</mat-checkbox>
        @if (custom()) {
          <div class="perms">
            @for (group of groups; track group) {
              <fieldset>
                <legend>{{ group }}</legend>
                @for (p of permissionsIn(group); track p.key) {
                  <mat-checkbox [ngModel]="granted().has(p.key)" (ngModelChange)="toggle(p.key)">{{ p.en }} · {{ p.ar }}</mat-checkbox>
                }
              </fieldset>
            }
          </div>
        } @else {
          <p class="muted small">Their role's, as the POS gives it. · صلاحيات الدور.</p>
        }
      } @else {
        <p class="muted small">A manager may do everything on the POS. · المدير له كل الصلاحيات.</p>
      }

      <mat-form-field class="limit">
        <mat-label>Most they may discount · أقصى خصم</mat-label>
        <input matInput type="number" min="0" max="100" step="1" [ngModel]="maxDiscount()" (ngModelChange)="maxDiscount.set($event)" aria-label="Most they may discount" />
        <span matTextSuffix>%</span>
        <mat-hint>Blank: the POS's own limit · فارغ: حد نقطة البيع</mat-hint>
      </mat-form-field>
      <mat-checkbox [ngModel]="isActive()" (ngModelChange)="isActive.set($event)" [disabled]="data.lastManager">Active · نشط</mat-checkbox>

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
    .form { display: grid; gap: 10px; min-width: min(680px, 90vw); }
    .row { display: flex; flex-wrap: wrap; gap: 10px; }
    .row mat-form-field { flex: 1 1 200px; }
    .pin, .limit { max-width: 220px; }
    h3 { margin: 4px 0 0; font-size: 0.95rem; }
    .roles { --mat-standard-button-toggle-height: 44px; flex-wrap: wrap; }
    .perms { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
    fieldset { display: grid; gap: 2px; margin: 0; padding: 8px 12px; border: 1px solid var(--mat-sys-outline-variant); border-radius: 12px; }
    legend { padding: 0 6px; font-weight: 600; }
    .small { font-size: 0.85em; }
  `,
})
export class PosUserDialog {
  protected readonly data = inject<PosUserDialogData>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<PosUserDialog, PosUser>);
  private readonly api = inject(PosAdminApi);
  protected readonly roles = posUserRoles;
  protected readonly groups = ['Service', 'Shift', 'Setup', 'Actions'] as const;

  protected readonly name = signal(this.data.user?.name ?? '');
  protected readonly role = signal<PosUserRole>(this.data.user?.role ?? 'Cashier');
  protected readonly custom = signal(this.data.user?.permissions != null);
  protected readonly granted = signal(new Set<string>(this.data.user?.permissions ?? []));
  protected readonly maxDiscount = signal<number | null>(this.data.user?.maxDiscountPercent ?? null);
  protected readonly isActive = signal(this.data.user?.isActive ?? true);
  protected readonly pin = signal('');
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);

  protected permissionsIn(group: string) {
    return posPermissions.filter((p) => p.group === group);
  }

  protected setRole(role: PosUserRole): void {
    this.role.set(role);
  }

  protected toggle(key: string): void {
    const next = new Set(this.granted());
    if (!next.delete(key)) next.add(key);
    this.granted.set(next);
  }

  protected async save(): Promise<void> {
    const pin = this.pin().trim();
    const limit = this.maxDiscount();
    if (!this.name().trim()) {
      this.problem.set('Name them. · اكتب الاسم.');
      return;
    }
    if ((!this.data.user || pin) && !/^\d{4}$/.test(pin)) {
      this.problem.set('A PIN is four digits. · الرقم السري 4 أرقام.');
      return;
    }
    if (limit !== null && `${limit}` !== '' && (Number(limit) < 0 || Number(limit) > 100)) {
      this.problem.set('The most they may discount is 0% to 100%. · حد الخصم من 0 إلى 100.');
      return;
    }
    this.saving.set(true);
    this.problem.set(null);
    try {
      const saved = await firstValueFrom(
        this.api.saveUser(this.data.user?.id ?? crypto.randomUUID(), {
          name: this.name().trim(), role: this.role(),
          permissions: this.role() !== 'Manager' && this.custom() ? posPermissions.map((p) => p.key).filter((k) => this.granted().has(k)) : null,
          maxDiscountPercent: limit === null || `${limit}` === '' ? null : Number(limit), isActive: this.isActive(), pin: pin || null,
        }),
      );
      this.ref.close(saved);
    } catch (error) {
      this.problem.set(errorMessage(error, 'The POS user could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }
}

export function showPosUserDialog(dialog: MatDialog, data: PosUserDialogData): Promise<PosUser | undefined> {
  return firstValueFrom(
    dialog.open<PosUserDialog, PosUserDialogData, PosUser>(PosUserDialog, { data, width: '720px', maxWidth: '96vw', autoFocus: 'dialog' }).afterClosed(),
  );
}
