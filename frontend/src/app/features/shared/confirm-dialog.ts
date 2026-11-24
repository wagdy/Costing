import { Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { firstValueFrom } from 'rxjs';

export interface ConfirmData {
  title: string;
  titleAr?: string;
  message: string;
  messageAr?: string;
  // What the confirming button says ("Delete · حذف").
  confirm: string;
  icon?: string;
  // A choice that changes much: the button in red.
  danger?: boolean;
}

// A question before something is removed or changed at once, in place of the browser's own
// confirm(): what it does, Cancel (the default, and Escape) to keep things as they are, and the
// button that does it. Closes with true when confirmed.
@Component({
  selector: 'app-confirm-dialog',
  imports: [MatButtonModule, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle, MatIconModule],
  template: `
    <h2 mat-dialog-title class="title">
      <mat-icon>{{ data.icon ?? 'help' }}</mat-icon> {{ data.title }}
      @if (data.titleAr) {
        <span class="inline-ar">{{ data.titleAr }}</span>
      }
    </h2>
    <mat-dialog-content>
      <p class="message">{{ data.message }}</p>
      @if (data.messageAr) {
        <p class="message ar" lang="ar" dir="rtl">{{ data.messageAr }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button type="button" [mat-dialog-close]="false" cdkFocusInitial>Cancel · إلغاء</button>
      <button mat-flat-button type="button" class="go" [class.danger]="data.danger" [mat-dialog-close]="true">{{ data.confirm }}</button>
    </mat-dialog-actions>
  `,
  styles: `
    .title {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .message {
      margin: 0 0 8px;
      max-width: 460px;
      line-height: 1.5;
    }
    .message.ar {
      opacity: 0.8;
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
export class ConfirmDialog {
  protected readonly data = inject<ConfirmData>(MAT_DIALOG_DATA);
}

// Asks, and says whether it was confirmed.
export async function confirmed(dialog: MatDialog, data: ConfirmData): Promise<boolean> {
  const ref = dialog.open<ConfirmDialog, ConfirmData, boolean>(ConfirmDialog, { data, width: '480px', autoFocus: 'dialog' });
  return (await firstValueFrom(ref.afterClosed())) === true;
}
