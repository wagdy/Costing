import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { firstValueFrom } from 'rxjs';
import { PosAdminApi, PosUser } from '../../core/costing/pos-admin';
import { errorMessage } from '../../core/http/error-message';

// Quick dialog to set or reset a POS user's 4-digit terminal PIN (PUT /api/pos/users/{id}/pin).
@Component({
  selector: 'app-pos-user-pin-dialog',
  imports: [FormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule, MatIconModule, MatInputModule],
  template: `
    <h2 mat-dialog-title class="dlg-title">
      <mat-icon>pin</mat-icon>
      <span>PIN · الرقم السري — {{ user.name }}</span>
    </h2>
    <mat-dialog-content class="form">
      <mat-form-field appearance="outline">
        <mat-label>New 4-digit PIN · الرقم السري الجديد (4 أرقام)</mat-label>
        <input matInput type="password" inputmode="numeric" autocomplete="new-password" maxlength="4"
          [ngModel]="pin()" (ngModelChange)="pin.set($event ?? '')" aria-label="New PIN" />
        <mat-hint>Takes effect on OtantikPOS after clicking Sync (مزامنة). · يتفعّل بعد المزامنة في نقطة البيع.</mat-hint>
      </mat-form-field>
      @if (problem(); as p) {
        <p class="error" role="alert">{{ p }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="ref.close()" [disabled]="saving()">Cancel · إلغاء</button>
      <button mat-flat-button type="button" class="save" (click)="save()" [disabled]="saving()">
        <mat-icon>save</mat-icon> Save PIN · حفظ الرقم السري
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './costing.scss',
  styles: `
    .dlg-title { display: flex; align-items: center; gap: 8px; }
    .form { display: grid; gap: 10px; min-width: min(440px, 88vw); padding-top: 8px !important; }
  `,
})
export class PosUserPinDialog {
  protected readonly user = inject<PosUser>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<PosUserPinDialog, PosUser>);
  private readonly api = inject(PosAdminApi);

  protected readonly pin = signal('');
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);

  protected async save(): Promise<void> {
    const pin = this.pin().trim();
    if (!/^\d{4}$/.test(pin)) {
      this.problem.set('A PIN is four digits. · الرقم السري 4 أرقام.');
      return;
    }
    this.saving.set(true);
    this.problem.set(null);
    try {
      const saved = await firstValueFrom(this.api.setUserPin(this.user.id, pin));
      this.ref.close(saved);
    } catch (error) {
      this.problem.set(errorMessage(error, 'The PIN could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }
}

// Quick dialog to set or update Email & Password for a POS user (PUT /api/pos/users/{id}/password).
@Component({
  selector: 'app-pos-user-password-dialog',
  imports: [FormsModule, MatButtonModule, MatDialogModule, MatFormFieldModule, MatIconModule, MatInputModule],
  template: `
    <h2 mat-dialog-title class="dlg-title">
      <mat-icon>key</mat-icon>
      <span>Password & Email · كلمة المرور والبريد — {{ user.name }}</span>
    </h2>
    <mat-dialog-content class="form">
      <mat-form-field appearance="outline">
        <mat-label>Email · البريد الإلكتروني</mat-label>
        <input matInput type="email" autocomplete="off" maxlength="256"
          [ngModel]="email()" (ngModelChange)="email.set($event ?? '')" aria-label="Email" />
        <mat-hint>Used to sign in to the POS back office. · يُستخدم لتسجيل الدخول إلى لوحة التحكم.</mat-hint>
      </mat-form-field>

      <mat-form-field appearance="outline">
        <mat-label>{{ user.hasPassword ? 'New password · كلمة مرور جديدة' : 'Password · كلمة المرور' }}</mat-label>
        <input matInput type="password" autocomplete="new-password"
          [ngModel]="password()" (ngModelChange)="password.set($event ?? '')" aria-label="Password" />
        <mat-hint>{{ user.hasPassword ? 'At least 8 characters; leave blank to keep current password. · 8 أحرف على الأقل أو فارغ لإبقاء الحالية.' : 'At least 8 characters. · 8 أحرف على الأقل.' }}</mat-hint>
      </mat-form-field>

      @if (problem(); as p) {
        <p class="error" role="alert">{{ p }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" (click)="ref.close()" [disabled]="saving()">Cancel · إلغاء</button>
      <button mat-flat-button type="button" class="save" (click)="save()" [disabled]="saving()">
        <mat-icon>save</mat-icon> Save · حفظ
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './costing.scss',
  styles: `
    .dlg-title { display: flex; align-items: center; gap: 8px; }
    .form { display: grid; gap: 12px; min-width: min(460px, 88vw); padding-top: 8px !important; }
  `,
})
export class PosUserPasswordDialog {
  protected readonly user = inject<PosUser>(MAT_DIALOG_DATA);
  protected readonly ref = inject(MatDialogRef<PosUserPasswordDialog, PosUser>);
  private readonly api = inject(PosAdminApi);

  protected readonly email = signal(this.user.email ?? '');
  protected readonly password = signal('');
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);

  protected async save(): Promise<void> {
    const email = this.email().trim();
    const password = this.password();
    if (!email || !email.includes('@') || email.startsWith('@') || email.endsWith('@')) {
      this.problem.set('Enter a valid email address: name@restaurant.com. · أدخل بريداً إلكترونياً صحيحاً.');
      return;
    }
    if ((password || !this.user.hasPassword) && password.length < 8) {
      this.problem.set('A password is 8 characters at least. · كلمة المرور 8 أحرف على الأقل.');
      return;
    }
    this.saving.set(true);
    this.problem.set(null);
    try {
      const saved = await firstValueFrom(this.api.setUserPassword(this.user.id, email, password || null));
      this.ref.close(saved);
    } catch (error) {
      this.problem.set(errorMessage(error, 'The password could not be saved.'));
    } finally {
      this.saving.set(false);
    }
  }
}

export function showPosUserPinDialog(dialog: MatDialog, user: PosUser): Promise<PosUser | undefined> {
  return firstValueFrom(dialog.open<PosUserPinDialog, PosUser, PosUser>(PosUserPinDialog, { data: user, width: '480px', maxWidth: '94vw' }).afterClosed());
}

export function showPosUserPasswordDialog(dialog: MatDialog, user: PosUser): Promise<PosUser | undefined> {
  return firstValueFrom(
    dialog.open<PosUserPasswordDialog, PosUser, PosUser>(PosUserPasswordDialog, { data: user, width: '500px', maxWidth: '94vw' }).afterClosed(),
  );
}
