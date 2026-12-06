import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatButtonToggleModule } from '@angular/material/button-toggle';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatIconModule } from '@angular/material/icon';
import { MatInputModule } from '@angular/material/input';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { CostingApi, DiscountReason, PurchaseOrderSummary } from '../../core/costing/costing.api';
import { MatSelectModule } from '@angular/material/select';
import { TextFieldModule } from '@angular/cdk/text-field';
import { CostingAccess } from '../../core/costing/costing-tabs';
import {
  EndOfDay,
  EndOfDayApi,
  EndOfDayInvoice,
  EndOfDayInvoiceKind,
  EndOfDayPayout,
  EndOfDayPayoutKind,
  EndOfDayPhoto,
  EndOfDaySales,
  EndOfDaySequence,
  endOfDayStatusLabels,
  netCash,
  photoProblem,
  shrinkPhoto,
  voucherLabels,
} from '../../core/costing/end-of-day.api';
import { HrStaffApi } from '../../core/costing/hr-staff.api';
import { MenuSalesApi } from '../../core/costing/menu-sales.api';
import { Employee } from '../../core/costing/staff';
import { errorMessage } from '../../core/http/error-message';
import { bindViewState, strParam } from '../../core/navigation/view-state';
import { MoneyPipe } from '../../core/ui/money.pipe';
import { NotifyService } from '../../core/ui/notify.service';
import { Company } from '../../core/settings/company';
import { DatePick } from '../shared/date-pick';
import { ItemPicker, PickItem } from '../shared/item-picker';
import { Approvals } from './approvals';
import { EodPayoutForm } from './end-of-day-payouts';
import { ClosedDayData, ClosedDayDialog, ReassignDateData, ReassignDateDialog, SalesOverrideData, SalesOverrideDialog } from './end-of-day-reasons';
import { EndOfDayUndo } from './end-of-day-undo';
import { PhotoSource, PhotoThumb, viewPhoto } from './end-of-day-photo';
import { EndOfDayCardSlips } from './end-of-day-card-slips';
import { BusinessDay, Treasury } from './financials';

const round = (n: number) => Math.round(n * 100) / 100;

const sectionLabels: Record<EndOfDayInvoiceKind, { en: string; ar: string; count: { en: string; ar: string }; total: { en: string; ar: string } }> = {
  Cash: {
    en: 'Cash purchase & expense invoices',
    ar: 'تسجيل فواتير مشتريات ومصروفات نقدية',
    count: { en: 'Cash invoices count', ar: 'عدد الفواتير النقدية' },
    total: { en: 'Total cash invoices amount', ar: 'إجمالي مبلغ الفواتير النقدية' },
  },
  Credit: {
    en: 'Credit / on-account invoices',
    ar: 'تسجيل فواتير آجل',
    count: { en: 'Credit invoices count', ar: 'عدد الفواتير الآجل' },
    total: { en: 'Total credit amount', ar: 'إجمالي مبلغ الآجل' },
  },
};

const payoutSectionLabels: Record<
  EndOfDayPayoutKind,
  { step: number; en: string; ar: string; hint: string; hintAr: string; count: { en: string; ar: string }; total: { en: string; ar: string }; none: string }
> = {
  SupplierPayment: {
    step: 4,
    en: 'Supplier cash payments',
    ar: 'إذن صرف مورد وإيصال السداد',
    hint: 'Cash paid to a supplier out of the till against what they are owed, each with its receipt or cash-out voucher.',
    hintAr: 'المبالغ المدفوعة نقداً للموردين من الكاش، مع صورة إيصال السداد أو إذن الصرف.',
    count: { en: 'Supplier payments', ar: 'عدد أذونات الصرف' },
    total: { en: 'Total paid to suppliers', ar: 'إجمالي المدفوع للموردين' },
    none: 'No supplier was paid. · لا توجد مدفوعات للموردين.',
  },
  EmployeeAdvance: {
    step: 5,
    en: 'Employee cash advances',
    ar: 'سلفيات الموظفين وإيصال الصرف',
    hint: "Advances handed to staff out of the till, each with its signed receipt: deducted from their pay in this month's payroll.",
    hintAr: 'السلفيات المصروفة للموظفين من الكاش، مع صورة إيصال الصرف الموقع، وتُخصم من راتب الشهر.',
    count: { en: 'Advances', ar: 'عدد السلفيات' },
    total: { en: 'Total advances', ar: 'إجمالي السلفيات' },
    none: 'No advance was given. · لا توجد سلفيات.',
  },
};

// One invoice as it is handed in, or changed: its photo (the camera, or a file), its supplier from
// the list, the total written on it, and a short note. A new one is added with an id made here once,
// so it is never added twice; then the form is empty for the next.
@Component({
  selector: 'app-eod-invoice-form',
  imports: [
    FormsModule, ItemPicker, MatButtonModule, MatButtonToggleModule, MatFormFieldModule, MatIconModule, MatInputModule, MatProgressBarModule, MatSelectModule,
    PhotoThumb,
  ],
  template: `
    <div class="form" [class.editing]="!!invoice()">
      <div class="photo">
        <input #camera type="file" accept="image/*" capture="environment" hidden (change)="pick(camera)" [attr.aria-label]="label() + ', take a photo'" />
        <input #upload type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden (change)="pick(upload)"
          [attr.aria-label]="label() + ', upload a file'" />
        @if (source(); as s) {
          <app-photo-thumb [source]="s" [fileName]="fileName()" [contentType]="file()?.type ?? invoice()?.photo?.contentType ?? null" />
          <div class="photo-actions">
            <button mat-button type="button" (click)="camera.click()" [disabled]="saving()"><mat-icon>photo_camera</mat-icon> Retake · إعادة</button>
            <button mat-button type="button" (click)="upload.click()" [disabled]="saving()"><mat-icon>upload_file</mat-icon> Replace · استبدال</button>
          </div>
        } @else {
          <button mat-stroked-button type="button" class="big" (click)="camera.click()" [disabled]="saving()">
            <mat-icon>photo_camera</mat-icon> Take photo <span class="inline-ar">تصوير الفاتورة</span>
          </button>
          <button mat-stroked-button type="button" class="big" (click)="upload.click()" [disabled]="saving()">
            <mat-icon>upload_file</mat-icon> Upload file <span class="inline-ar">رفع ملف</span>
          </button>
        }
      </div>
      <div class="fields">
        @if (invoice()) {
          <mat-button-toggle-group [value]="kind()" (change)="kind.set($event.value)" [attr.aria-label]="label() + ', paid'" hideSingleSelectionIndicator>
            <mat-button-toggle value="Cash">Cash · نقدي</mat-button-toggle>
            <mat-button-toggle value="Credit">On credit · آجل</mat-button-toggle>
          </mat-button-toggle-group>
        }
        <app-item-picker [items]="suppliers()" [(value)]="supplierId" [label]="label() + ', supplier'" placeholder="Supplier · المورد" [disabled]="saving()" />
        <mat-form-field subscriptSizing="dynamic" floatLabel="always">
          <mat-label>Reported invoice total · إجمالي قيمة الفاتورة</mat-label>
          <input matInput type="number" min="0" step="any" inputmode="decimal" [(ngModel)]="total" (ngModelChange)="touch()" placeholder="0.00"
            data-western-digits [attr.aria-label]="label() + ', total'" />
          <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
        </mat-form-field>
        @if (ordersOf().length || orderId()) {
          <mat-form-field subscriptSizing="dynamic">
            <mat-label>Purchase order (optional) · أمر الشراء</mat-label>
            <mat-select [ngModel]="orderId()" (ngModelChange)="orderId.set($event); touch()" [attr.aria-label]="label() + ', purchase order'">
              <mat-option [value]="null">None · بدون</mat-option>
              @for (o of ordersOf(); track o.id) {
                <mat-option [value]="o.id">{{ o.poNumber }}</mat-option>
              }
            </mat-select>
          </mat-form-field>
        }
        <mat-form-field subscriptSizing="dynamic">
          <mat-label>Note (optional) · ملاحظة</mat-label>
          <input matInput [(ngModel)]="note" (ngModelChange)="touch()" maxlength="200" [attr.aria-label]="label() + ', note'" />
        </mat-form-field>
      </div>
      <div class="actions">
        @if (invoice()) {
          <button mat-button type="button" (click)="cancelled.emit()" [disabled]="saving()">Cancel · إلغاء</button>
          <button mat-flat-button type="button" (click)="save()" [disabled]="saving()"><mat-icon>check</mat-icon> Save · حفظ</button>
        } @else {
          @if (dirty()) {
            <button mat-button type="button" (click)="clear()" [disabled]="saving()">Clear · مسح</button>
          }
          <button mat-flat-button type="button" (click)="save()" [disabled]="saving()"><mat-icon>add</mat-icon> Add invoice · إضافة الفاتورة</button>
        }
      </div>
      @if (saving()) {
        <mat-progress-bar mode="indeterminate" />
      }
      @if (problem(); as p) {
        <p class="error" role="alert">{{ p }}</p>
      }
    </div>
  `,
  styleUrl: './costing.scss',
  styles: `
    .form {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 10px 16px;
      align-items: start;
      padding: 12px;
      border: 1px dashed var(--app-line-strong, #cbd5e1);
      border-radius: 14px;
      background: var(--mat-sys-surface-container-lowest);
    }
    .form.editing {
      border-style: solid;
      border-color: var(--mat-sys-primary);
    }
    .photo {
      display: grid;
      gap: 6px;
      justify-items: start;
      --thumb-size: 96px;
    }
    .photo-actions {
      display: flex;
      flex-wrap: wrap;
    }
    .big {
      width: 100%;
      min-height: 44px;
      justify-content: flex-start;
    }
    .fields {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 8px 12px;
      align-items: center;
    }
    .actions {
      grid-column: 1 / -1;
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    mat-progress-bar,
    .error {
      grid-column: 1 / -1;
    }
    @media (max-width: 599.98px) {
      .form {
        grid-template-columns: minmax(0, 1fr);
      }
      .photo {
        grid-template-columns: auto minmax(0, 1fr);
        align-items: center;
      }
      .photo .big {
        grid-column: 1 / -1;
      }
      .actions button {
        flex: 1;
      }
    }
  `,
})
export class EodInvoiceForm {
  private readonly api = inject(EndOfDayApi);
  protected readonly company = inject(Company);

  readonly date = input.required<string>();
  readonly section = input.required<EndOfDayInvoiceKind>();
  readonly suppliers = input.required<readonly PickItem[]>();
  // The purchase orders open for a delivery: the chosen supplier's are offered.
  readonly orders = input<readonly PurchaseOrderSummary[]>([]);
  // The invoice being changed; none for a new one.
  readonly invoice = input<EndOfDayInvoice | null>(null);
  readonly saved = output<EndOfDay>();
  readonly cancelled = output<void>();
  // Something typed or chosen on a new one, not added yet.
  readonly pendingChange = output<boolean>();

  protected readonly kind = signal<EndOfDayInvoiceKind>('Cash');
  protected readonly file = signal<File | null>(null);
  protected readonly supplierId = signal<string | null>(null);
  // The purchase order it delivers, for the batch to receive it against.
  protected readonly orderId = signal<string | null>(null);
  protected readonly ordersOf = computed(() => this.orders().filter((o) => o.supplierId === this.supplierId()));
  protected total: number | null = null;
  protected note = '';
  protected readonly saving = signal(false);
  protected readonly problem = signal<string | null>(null);
  private readonly version = signal(0);
  private id = crypto.randomUUID();

  protected readonly label = computed(() => (this.invoice() ? 'Invoice' : `New ${this.section() === 'Cash' ? 'cash' : 'credit'} invoice`));

  // The photo chosen here, else the one handed in.
  protected readonly source = computed<PhotoSource | null>(() => {
    const [file, invoice, date] = [this.file(), this.invoice(), this.date()];
    return file ?? (invoice ? () => this.api.photo(date, invoice.id) : null);
  });
  protected readonly fileName = computed(() => this.file()?.name ?? this.invoice()?.photo.fileName ?? '');

  protected readonly dirty = computed(() => {
    this.version();
    return !!this.file() || !!this.supplierId() || !!this.total || !!this.note.trim();
  });

  // Filled from the invoice being changed, once: the day saved again elsewhere leaves what is typed.
  private readonly invoiceId = computed(() => this.invoice()?.id ?? null);

  constructor() {
    effect(() => {
      const [, section] = [this.invoiceId(), this.section()];
      untracked(() => {
        const invoice = this.invoice();
        this.kind.set(invoice?.kind ?? section);
        this.supplierId.set(invoice?.supplierId ?? null);
        this.orderId.set(invoice?.purchaseOrderId ?? null);
        this.total = invoice?.reportedTotal ?? null;
        this.note = invoice?.note ?? '';
        this.file.set(null);
        this.touch();
      });
    });
    effect(() => {
      const dirty = this.dirty();
      if (!this.invoice()) {
        untracked(() => this.pendingChange.emit(dirty));
      }
    });
  }

  protected touch(): void {
    this.version.update((v) => v + 1);
    this.problem.set(null);
  }

  // The camera's photo or the file chosen: lighter to send when it is a big photo.
  protected async pick(input: HTMLInputElement): Promise<void> {
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen) {
      return;
    }
    const file = await shrinkPhoto(chosen);
    const problem = photoProblem(file);
    if (problem) {
      this.problem.set(problem);
      return;
    }
    this.file.set(file);
    this.touch();
  }

  protected clear(): void {
    this.file.set(null);
    this.supplierId.set(null);
    this.orderId.set(null);
    this.total = null;
    this.note = '';
    this.touch();
  }

  protected async save(): Promise<void> {
    const invoice = this.invoice();
    const total = Number(this.total);
    const problem = !this.file() && !invoice
      ? 'Photograph the invoice or attach its file. · صوّر الفاتورة أو أرفق ملفها.'
      : !this.supplierId()
        ? 'Choose the supplier from the list. · اختر المورد من القائمة.'
        : !(total > 0)
          ? "Enter the invoice's total. · أدخل إجمالي الفاتورة."
          : null;
    if (problem) {
      this.problem.set(problem);
      return;
    }
    this.saving.set(true);
    this.problem.set(null);
    // Another supplier's order is not this invoice's.
    const orderId = this.ordersOf().some((o) => o.id === this.orderId()) ? this.orderId() : null;
    const entry = {
      kind: this.kind(), supplierId: this.supplierId()!, reportedTotal: round(total), note: this.note.trim() || null, ...(orderId ? { purchaseOrderId: orderId } : {}),
    };
    try {
      let day: EndOfDay;
      if (!invoice) {
        day = await firstValueFrom(this.api.addInvoice(this.date(), this.id, entry, this.file()!));
        this.id = crypto.randomUUID();
        this.clear();
      } else {
        day = await firstValueFrom(this.api.changeInvoice(this.date(), invoice.id, entry));
        const file = this.file();
        if (file) {
          day = await firstValueFrom(this.api.replaceInvoicePhoto(this.date(), invoice.id, file));
        }
      }
      this.saved.emit(day);
    } catch (error) {
      this.problem.set(errorMessage(error, 'The invoice could not be saved. · تعذر حفظ الفاتورة.'));
    } finally {
      this.saving.set(false);
    }
  }
}

export interface EndOfDaySummaryData {
  day: EndOfDay;
  // Whether the one handing it in enters the safe's entries at once (a manager).
  canApprove?: boolean;
  // What to look at before it is closed, never stopping it; and whether it is closed with no sales.
  warnings?: string[];
  zeroSales?: boolean;
}

// A day with no sales entered, closed only once that is meant (يوم بدون مبيعات): so the days stay in
// order when the branch sold nothing. True once confirmed.
@Component({
  selector: 'app-end-of-day-zero-sales',
  imports: [DatePipe, MatButtonModule, MatDialogModule, MatIconModule],
  template: `
    <h2 mat-dialog-title>Close as a zero-sales day? <span class="inline-ar">تقفيل يوم بدون مبيعات</span></h2>
    <mat-dialog-content>
      <p class="muted">{{ data.date | date: 'EEEE d MMMM y' }}</p>
      <p>No POS sales found for this date. Are you sure you want to close this as a Zero-Sales day to maintain the sequence?</p>
      <p class="note-ar" lang="ar" dir="rtl">لا توجد مبيعات لهذا التاريخ. هل أنت متأكد من تقفيله كيوم بدون مبيعات للحفاظ على تسلسل الأيام؟</p>
      <p class="muted small">If the branch did sell that day, go back and enter its sales report instead.</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [mat-dialog-close]="false">Back · رجوع</button>
      <button mat-flat-button [mat-dialog-close]="true"><mat-icon>event_busy</mat-icon> Close with no sales · تقفيل بدون مبيعات</button>
    </mat-dialog-actions>
  `,
  styleUrl: './costing.scss',
  styles: `
    .small {
      font-size: 0.85em;
    }
  `,
})
export class EndOfDayZeroSalesDialog {
  protected readonly data = inject<{ date: string }>(MAT_DIALOG_DATA);
}

// The end of day summary report (تقرير ملخص تقفيل اليوم), before it is handed in: the cash purchases
// and those on credit, each counted and added up, the suppliers paid and the advances, the day's
// sales, what should be left in the drawer and what should reach the safe once all of it was paid
// out. True once confirmed.
@Component({
  selector: 'app-end-of-day-summary',
  imports: [DatePipe, MatButtonModule, MatDialogModule, MatIconModule, MoneyPipe],
  template: `
    <h2 mat-dialog-title>End of day summary report <span class="inline-ar">تقرير ملخص تقفيل اليوم</span></h2>
    <mat-dialog-content>
      @let d = data.day;
      <p class="muted">{{ d.date | date: 'EEEE d MMMM y' }}</p>
      <div class="blocks">
        <div class="block">
          <span class="label">Cash purchases <span class="inline-ar">المشتريات النقدية</span></span>
          <strong>{{ d.cashInvoicesTotal | money }}</strong>
          <small>{{ d.cashInvoices }} {{ d.cashInvoices === 1 ? 'invoice' : 'invoices' }} · فاتورة</small>
        </div>
        <div class="block">
          <span class="label">Credit purchases <span class="inline-ar">مشتريات آجل</span></span>
          <strong>{{ d.creditInvoicesTotal | money }}</strong>
          <small>{{ d.creditInvoices }} {{ d.creditInvoices === 1 ? 'invoice' : 'invoices' }} · فاتورة</small>
        </div>
        <div class="block">
          <span class="label">Paid to suppliers <span class="inline-ar">مدفوعات الموردين</span></span>
          <strong>{{ d.supplierPaymentsTotal | money }}</strong>
          <small>{{ d.supplierPayments }} {{ d.supplierPayments === 1 ? 'payment' : 'payments' }} · إذن صرف</small>
        </div>
        <div class="block">
          <span class="label">Employee advances <span class="inline-ar">سلفيات الموظفين</span></span>
          <strong>{{ d.advancesTotal | money }}</strong>
          <small>{{ d.advances }} {{ d.advances === 1 ? 'advance' : 'advances' }} · سلفة</small>
        </div>
        <div class="block key">
          <span class="label">Sales revenue <span class="inline-ar">إيراد المبيعات</span></span>
          <strong>{{ d.totalRevenue | money }}</strong>
          <small>cash + Visa + tax</small>
        </div>
      </div>
      <dl class="breakdown">
        <div><dt>Cash <span class="inline-ar">الكاش</span></dt><dd>{{ d.cashAmount ?? 0 | money }}</dd></div>
        <div><dt>Visa / card <span class="inline-ar">الفيزا</span></dt><dd>{{ d.cardAmount ?? 0 | money }}</dd></div>
        <div><dt>Tax collected <span class="inline-ar">الضريبة المحصلة</span></dt><dd>{{ d.taxAmount ?? 0 | money }}</dd></div>
        <div class="line"><dt>Total revenue <span class="inline-ar">إجمالي الإيراد</span></dt><dd>{{ d.totalRevenue | money }}</dd></div>
        <div><dt>Voids &amp; refunds <span class="inline-ar">الفويد والمرتجعات</span></dt><dd>{{ d.voidsAmount ?? 0 | money }}</dd></div>
        <div><dt>Cash invoices paid out <span class="inline-ar">المدفوع للفواتير النقدية</span></dt><dd>({{ d.cashInvoicesTotal | money }})</dd></div>
        <div class="line"><dt>Expected net cash after cash invoices <span class="inline-ar">صافي الكاش بعد الفواتير النقدية</span></dt>
          <dd [class.negative]="d.cashAfterInvoices < 0">{{ d.cashAfterInvoices | money }}</dd></div>
        <div><dt>Paid to suppliers <span class="inline-ar">مدفوعات الموردين</span></dt><dd>({{ d.supplierPaymentsTotal | money }})</dd></div>
        <div><dt>Employee advances <span class="inline-ar">سلفيات الموظفين</span></dt><dd>({{ d.advancesTotal | money }})</dd></div>
        <div class="total"><dt>Expected into the safe <span class="inline-ar">المتوقع توريده للخزنة</span>
          <small class="muted">total revenue less all paid out of it</small></dt><dd>{{ d.expectedIntoSafe | money }}</dd></div>
      </dl>
      <dl class="breakdown till" aria-label="Net cash expected in till">
        <div><dt>Opening float <span class="inline-ar">العهدة / الفكة</span></dt><dd>{{ d.openingFloat ?? 0 | money }}</dd></div>
        <div><dt>Cash sales with their tax <span class="inline-ar">مبيعات الكاش بالضريبة</span></dt><dd>{{ d.cashSalesCollected | money }}</dd></div>
        <div><dt>Paid out of the till <span class="inline-ar">المصروف من الكاش</span></dt><dd>({{ d.cashPaidOut | money }})</dd></div>
        <div class="total"><dt>Net cash expected in till <span class="inline-ar">الصافي الفعلي المتبقي في الكاش</span>
          <small class="muted">count the drawer against this: the Visa is not in it</small></dt>
          <dd [class.negative]="d.netCashInTill < 0">{{ d.netCashInTill | money }}</dd></div>
      </dl>
      @if (d.cashAfterInvoices < 0) {
        <p class="warn small">The cash invoices are {{ -d.cashAfterInvoices | money }} more than the day's cash. · الفواتير النقدية أكبر من الكاش.</p>
      }
      @if (d.supplierPayments + d.advances > 0) {
        <p class="muted small">Submitted, each payment and advance goes to the safe out of the day's takings{{ canApprove ? '' : ', once a manager approves it' }}.
          · عند الإرسال تُسجل المدفوعات والسلفيات في الخزنة{{ canApprove ? '' : ' بعد موافقة المدير' }}.</p>
      }
      @if (d.pos?.salesFromPos) {
        <p class="pos-note small" role="note">
          <mat-icon inline aria-hidden="true">sync_alt</mat-icon>
          From the POS (shift {{ d.pos!.shifts }}): confirmed, the takings go into the safe from this sales report, once; the sales and their stock are
          the POS's already, never counted again; the {{ d.cashInvoices + d.creditInvoices }} invoices wait on the daily batch to be posted.
          · يُورَّد الإيراد للخزنة مرة واحدة، والمبيعات مسجلة من نظام المبيعات، والفواتير في يومية المشتريات.
        </p>
      } @else if (!d.salesPhoto && !data.zeroSales) {
        <p class="muted small">No photo of the Z report: it is optional. · لا توجد صورة لتقرير Z.</p>
      }
      @if (data.zeroSales) {
        <p class="warn small">Closed as a day with no sales, to keep the days in order. · يُقفل كيوم بدون مبيعات.</p>
      }
      @for (w of data.warnings ?? []; track w) {
        <p class="warn small" role="note"><mat-icon inline>info</mat-icon> {{ w }}</p>
      }
      <p class="note">Once submitted it is locked; to change it, a manager undoes it while it is the last day closed.
        <span class="note-ar" lang="ar" dir="rtl">بعد الإرسال يُقفل اليوم، ويلغي المدير تقفيله للتعديل ما دام آخر يوم تم إغلاقه.</span></p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button [mat-dialog-close]="false">Back · رجوع</button>
      <button mat-flat-button [mat-dialog-close]="true"><mat-icon>task_alt</mat-icon> Confirm &amp; submit · تأكيد وإرسال التقفيل</button>
    </mat-dialog-actions>
  `,
  styleUrl: './costing.scss',
  styles: `
    // The four ways money went out side by side, the revenue under them across.
    .blocks {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 8px;
      margin: 4px 0 12px;
    }
    .block {
      display: grid;
      gap: 2px;
      padding: 12px 14px;
      border-radius: 14px;
      border: 1px solid var(--app-line);
      background: var(--mat-sys-surface-container-lowest);

      .label {
        font: var(--mat-sys-label-medium);
        color: var(--mat-sys-on-surface-variant);
      }
      strong {
        font: var(--mat-sys-title-medium);
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      &.key {
        grid-column: 1 / -1;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: baseline;
        background: var(--mat-sys-secondary-container);
        border-color: transparent;

        strong {
          grid-row: 1 / span 2;
          grid-column: 2;
          font: var(--mat-sys-title-large);
          font-weight: 700;
        }
      }
    }
    .breakdown {
      display: grid;
      gap: 4px;
      margin: 0 0 12px;
      padding: 10px 12px;
      border-radius: 10px;
      background: var(--mat-sys-surface-container);

      div {
        display: flex;
        justify-content: space-between;
        gap: 12px;
      }
      dt,
      dd {
        margin: 0;
      }
      dd {
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .line {
        padding-top: 4px;
        border-top: 1px solid var(--mat-sys-outline-variant);
        font-weight: 600;
      }
      .total {
        padding: 6px 0;
        border-top: 2px solid var(--mat-sys-outline-variant);
        font-weight: 700;

        small {
          display: block;
          font-weight: 400;
        }
      }
      .negative {
        color: var(--mat-sys-error);
      }
      &.till {
        background: color-mix(in srgb, var(--app-ok, #2e7d32) 10%, var(--mat-sys-surface-container));
      }
    }
    .warn {
      color: var(--app-warn);
    }
    .pos-note {
      padding: 8px 12px;
      border-radius: 10px;
      background: color-mix(in srgb, var(--app-ok, #2e7d32) 9%, transparent);
    }
    .small {
      font-size: 0.85em;
    }
    @media (max-width: 599.98px) {
      .blocks {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
  `,
})
export class EndOfDaySummaryDialog {
  protected readonly data = inject<EndOfDaySummaryData>(MAT_DIALOG_DATA);
  protected readonly canApprove = this.data.canApprove ?? false;
}

// The end of the day (تقفيل اليوم), as a branch closes it: the date, then the day's cash invoices
// and those on credit, each photographed with its supplier and total; the cash paid out of the till
// to suppliers and as advances to employees, each with its receipt; and the day's sales report with
// the drawer's opening float, and below it the cash that should be left in the drawer (الصافي
// الفعلي المتبقي في الكاش). Reviewed and submitted, it is locked: the daily batch of that date opens
// with an invoice for each, its photo with it; each payment and advance goes to the safe (asked of
// a manager when it is not one handing it in); the takings of the day come in from its sales.
// Everything is kept as it is typed: an entry once added, the sales a moment after.
@Component({
  selector: 'app-end-of-day-page',
  imports: [DatePick, DatePipe, EndOfDayCardSlips, EodInvoiceForm, EodPayoutForm, FormsModule, MatButtonModule, MatFormFieldModule, MatIconModule, MatInputModule, MatProgressBarModule, MoneyPipe,
    PhotoThumb, RouterLink, TextFieldModule],
  template: `
    <header class="head">
      <div>
        <h2>
          End of the day <span class="inline-ar">تقفيل اليوم</span>
          @if (sequence()?.branch; as branch) {
            <span class="branch-chip" title="Each branch closes its own days · كل فرع يقفل أيامه">{{ branch }}{{ sequence()?.branchAr ? ' · ' + sequence()?.branchAr : '' }}</span>
          }
        </h2>
        <p class="note">
          Photograph each of the day's invoices with its supplier and total, cash and on credit, and each receipt for cash paid to a supplier or
          advanced to an employee; enter the day's sales report and the drawer's float, and check the cash left against the drawer. Reviewed and
          submitted, the daily batch of that date opens with an invoice for each, and each payment and advance goes to the safe.
          <span class="note-ar" lang="ar" dir="rtl">صوّر فواتير اليوم وإيصالات المدفوعات والسلفيات، وسجّل ريبورت المبيعات والعهدة، وطابق الكاش المتبقي، ثم راجع وأرسل التقفيل.</span>
        </p>
      </div>
    </header>

    <section class="card step date-step" aria-label="Date">
      <span class="step-no">1</span>
      <mat-form-field subscriptSizing="dynamic">
        <mat-label>Date · تاريخ اليوم</mat-label>
        <input matInput type="date" [ngModel]="date()" (ngModelChange)="choose($event)" [max]="today()" [disabled]="dateLocked()" aria-label="Date" />
        @if (dateLocked()) {
          <mat-icon matSuffix aria-hidden="true">lock</mat-icon>
        }
      </mat-form-field>
      @if (day(); as d) {
        <span class="tag" [class.ok]="d.status === 'Submitted'" [class.warn]="d.status === 'Draft'">
          {{ statusLabels[d.status].en }}<span class="ar">{{ statusLabels[d.status].ar }}</span>
        </span>
        @if (d.isClosedDay) {
          <span class="tag closed-day">Closed day<span class="ar">يوم مغلق</span></span>
          <span class="muted small closed-reason">{{ d.closedDayReason }}</span>
        }
        @if (d.status === 'Submitted') {
          <span class="muted small">by {{ d.submittedBy }}, {{ d.submittedAtUtc | date: 'd MMM, HH:mm' }}</span>
        } @else if (d.reopenedBy) {
          <span class="muted small">undone by {{ d.reopenedBy }}{{ d.reopenReason ? ': ' + d.reopenReason : '' }}</span>
        }
      } @else if (!loading()) {
        <span class="tag">Not started<span class="ar">لم يبدأ</span></span>
      }
      <span class="spacer"></span>
      @if (day()?.status === 'Submitted') {
        @if (canBatch()) {
          <a mat-stroked-button [routerLink]="['/costing/purchases/batch']" [queryParams]="{ date: date() }">
            <mat-icon>inventory</mat-icon> Daily batch <span class="inline-ar">يومية المشتريات</span>
          </a>
        }
        @if (canTakings()) {
          @if (day()!.takingsEntered === null) {
            <button mat-stroked-button (click)="takings()"><mat-icon>savings</mat-icon> Takings in <span class="inline-ar">توريد الإيراد</span></button>
          } @else {
            <span class="tag ok">Takings in {{ day()!.takingsEntered! | money }}<span class="ar">تم التوريد</span></span>
          }
        }
        @if (canUndo()) {
          <button mat-button class="undo" (click)="undo()" [disabled]="busy()"><mat-icon>undo</mat-icon> Undo &amp; reopen day · إلغاء وفتح اليوم</button>
        }
      }
    </section>

    @if (sequence(); as s) {
      @if (s.allClosed) {
        <p class="sequence-banner done" role="status">
          <mat-icon>event_available</mat-icon>
          <span>All days are closed up to today. Come back tomorrow. <span class="inline-ar">(تم تقفيل جميع الأيام حتى تاريخ اليوم)</span></span>
        </p>
      } @else if (stranded(); as to) {
        <div class="sequence-banner stranded" role="alert">
          <mat-icon>warning</mat-icon>
          <span>
            This draft is dated <strong>{{ date() | date: 'EEE d MMM y' }}</strong>, after the day to close next, <strong>{{ to | date: 'EEE d MMM y' }}</strong>:
            it cannot be handed in before that day. Entered under the wrong date? Move its data there.
            <span class="line-ar" lang="ar" dir="rtl">هذه المسودة بتاريخ بعد اليوم المطلوب تقفيله ({{ to | date: 'd/M/y' }}): إن سُجلت بتاريخ خاطئ انقل بياناتها إليه.</span>
          </span>
          @if (canMigrate()) {
            <button mat-flat-button class="migrate" (click)="migrate()" [disabled]="busy()">
              <mat-icon>drive_file_move</mat-icon> Migrate Data to {{ to | date: 'EEE d MMM' }} · نقل البيانات وإصلاح التاريخ
            </button>
          } @else {
            <span class="muted small">A manager moves it, with the reason. · ينقلها المدير مع ذكر السبب.</span>
          }
          <button mat-stroked-button (click)="choose(to)">Go to {{ to | date: 'd MMM' }} · الذهاب لليوم</button>
        </div>
      } @else if (s.lastClosedDate && s.nextExpectedDate) {
        <p class="sequence-banner" role="status">
          <mat-icon>format_list_numbered</mat-icon>
          <span>
            The last closed day was <strong>{{ s.lastClosedDate | date: 'EEE d MMM y' }}</strong>. You are currently closing
            <strong>{{ s.nextExpectedDate | date: 'EEE d MMM y' }}</strong>. You must close days in exact order.
            <span class="line-ar" lang="ar" dir="rtl">(آخر يوم تم إغلاقه هو {{ s.lastClosedDate | date: 'd/M/y' }}، يجب إغلاق يوم {{ s.nextExpectedDate | date: 'd/M/y' }} أولاً)</span>
          </span>
          @if (date() !== s.nextExpectedDate) {
            <button mat-stroked-button (click)="choose(s.nextExpectedDate)">Go to {{ s.nextExpectedDate | date: 'd MMM' }} · الذهاب لليوم</button>
          }
        </p>
        @if (date() === s.nextExpectedDate) {
          @for (x of s.strandedDrafts ?? []; track x.id) {
            <p class="stranded-note" role="note">
              <mat-icon>info</mat-icon>
              <span>A draft dated {{ x.date | date: 'EEE d MMM' }} holds {{ x.invoices }} {{ x.invoices === 1 ? 'invoice' : 'invoices' }}, {{ x.payouts }}
                {{ x.payouts === 1 ? 'payment' : 'payments' }}{{ x.hasSales ? ' and a sales report' : '' }}: entered under the wrong date?
                <span class="inline-ar">مسودة بتاريخ لاحق</span></span>
              <button mat-button (click)="choose(x.date)">Open it · فتح</button>
            </p>
          }
        }
      } @else if (!s.lastClosedDate) {
        <p class="sequence-banner" role="status">
          <mat-icon>format_list_numbered</mat-icon>
          <span>No day is closed yet: the first day closed starts the sequence, and every day after it is closed in exact order.
            <span class="line-ar" lang="ar" dir="rtl">لم يُقفل أي يوم بعد: أول يوم يُقفل يبدأ التسلسل.</span></span>
        </p>
      }
    }

    @if (auditLines().length) {
      <section class="audit" aria-label="Audit trail">
        <h3><mat-icon>history</mat-icon> Audit trail <span class="inline-ar">سجل التدقيق</span></h3>
        <ul>
          @for (line of auditLines(); track $index) {
            <li>{{ line }}</li>
          }
        </ul>
      </section>
    }

    @if (day()?.pos; as p) {
      <section class="pos-banner" role="status" aria-label="Synced from POS">
        <mat-icon>sync_alt</mat-icon>
        <div class="pos-text">
          <strong>Synced from POS · مسحوب تلقائياً من نظام المبيعات{{ p.shifts ? ' (Shift ' + p.shifts + ')' : '' }}</strong>
          <span class="muted small">
            {{ p.invoices }} {{ p.invoices === 1 ? 'invoice' : 'invoices' }} and {{ p.payouts }} {{ p.payouts === 1 ? 'payment' : 'payments' }} from the till{{ p.salesFromPos ? ', and the sales report' : '' }}:
            review them, fix a supplier if needed, add a back-office invoice the till never saw, and confirm. Nothing to type again.
            <span class="line-ar" lang="ar" dir="rtl">راجع ما سجله الكاشير، صحح المورد إن لزم، أضف فاتورة لم تمر على الكاشير، ثم أكد. لا إعادة إدخال.</span>
          </span>
          @if (p.shiftList.length) {
            <div class="shift-badges" aria-label="Shifts from the POS">
              @for (x of p.shiftList; track x.shiftId) {
                <span class="shift-badge" [class.short]="(x.overShort ?? 0) < 0" [class.over]="(x.overShort ?? 0) > 0" [class.resend]="x.resend">
                  <strong>Shift {{ x.number ?? '—' }}</strong>
                  @if (x.closedBy) {
                    <span>{{ x.closedBy }}</span>
                  }
                  <span>float {{ x.openingFloat | money }}</span>
                  <span>cash {{ x.cashCollected ?? x.cash | money }}</span>
                  <span>card {{ x.card | money }}</span>
                  @if (x.countedCash !== null) {
                    <span>counted {{ x.countedCash | money }}</span>
                    <span class="variance">{{ varianceLabel(x.overShort) }}</span>
                  }
                  @if (x.resend) {
                    <span class="variance">send again · أعد الإرسال</span>
                  }
                </span>
              }
            </div>
          }
          @if (p.resend) {
            <p class="error small" role="alert">A shift was undone with the day: send it again from the POS (Past shifts → Retry sync) before confirming. · أعد إرسال الوردية من نظام المبيعات.</p>
          }
        </div>
      </section>
    }

    @if (loading()) {
      <mat-progress-bar mode="indeterminate" />
    } @else if (error()) {
      <p class="error">{{ error() }}</p>
    } @else {
      @for (kind of kinds; track kind) {
        <section class="card step" [attr.aria-label]="sections[kind].en">
          <h3><span class="step-no">{{ kind === 'Cash' ? 2 : 3 }}</span> {{ sections[kind].en }} <span class="inline-ar">{{ sections[kind].ar }}</span></h3>
          <div class="invoices">
            @for (inv of invoicesOf(kind); track inv.id; let i = $index) {
              @if (editing() === inv.id && !locked()) {
                <app-eod-invoice-form [date]="date()" [section]="kind" [suppliers]="suppliers()" [orders]="openOrders()" [invoice]="inv" (saved)="saved($event)"
                  (cancelled)="editing.set(null)" />
              } @else {
                <article class="invoice" [attr.aria-label]="sections[kind].en + ' ' + (i + 1)">
                  <app-photo-thumb [source]="photoOf(inv.id, inv.photo)" [fileName]="inv.photo.fileName" [contentType]="inv.photo.contentType" />
                  <div class="what">
                    <strong dir="auto">{{ inv.supplier }}</strong>
                    <span class="amount">{{ inv.reportedTotal | money }}</span>
                    @if (inv.note) {
                      <span class="muted small note-lines" dir="auto">{{ inv.note }}</span>
                    }
                    @if (inv.fromPos) {
                      <span class="tag pos" title="Entered at the till · من نظام المبيعات">POS{{ inv.posShiftNumber ? ' · shift ' + inv.posShiftNumber : '' }}</span>
                    }
                    @if (inv.purchaseInvoiceId) {
                      <a class="tag ok" [routerLink]="canBatch() ? ['/costing/purchases/invoices', inv.purchaseInvoiceId] : null">Posted<span class="ar">تم الترحيل</span></a>
                    }
                  </div>
                  @if (!locked() && !inv.purchaseInvoiceId) {
                    <div class="row-actions">
                      <button mat-icon-button (click)="editing.set(inv.id)" [disabled]="busy()" [attr.aria-label]="'Change ' + inv.supplier + ' ' + (i + 1)" title="Change · تعديل">
                        <mat-icon>edit</mat-icon>
                      </button>
                      <button mat-icon-button (click)="remove(inv)" [disabled]="busy()" [attr.aria-label]="'Take off ' + inv.supplier + ' ' + (i + 1)" title="Take off · حذف">
                        <mat-icon>delete</mat-icon>
                      </button>
                    </div>
                  }
                </article>
              }
            } @empty {
              @if (locked()) {
                <p class="muted">None handed in. · لا توجد فواتير.</p>
              }
            }
          </div>
          @if (!locked()) {
            <app-eod-invoice-form [date]="date()" [section]="kind" [suppliers]="suppliers()" [orders]="openOrders()" (saved)="saved($event)" (pendingChange)="pendingIn(kind, $event)" />
          }
          <footer class="counter" aria-live="polite">
            <span>{{ sections[kind].count.en }} <span class="inline-ar">{{ sections[kind].count.ar }}</span>: <strong>{{ countOf(kind) }}</strong></span>
            <span>{{ sections[kind].total.en }} <span class="inline-ar">{{ sections[kind].total.ar }}</span>: <strong>{{ totalOf(kind) | money }}</strong></span>
          </footer>
        </section>
      }

      @for (kind of payoutKinds; track kind) {
        <section class="card step" [attr.aria-label]="payoutSections[kind].en">
          <h3><span class="step-no">{{ payoutSections[kind].step }}</span> {{ payoutSections[kind].en }} <span class="inline-ar">{{ payoutSections[kind].ar }}</span></h3>
          <p class="section-hint muted small">{{ payoutSections[kind].hint }}<span class="line-ar" lang="ar" dir="rtl">{{ payoutSections[kind].hintAr }}</span></p>
          <div class="invoices">
            @for (p of payoutsOf(kind); track p.id; let i = $index) {
              @if (editing() === p.id && !locked() && p.voucher === 'None') {
                <app-eod-payout-form [date]="date()" [kind]="kind" [suppliers]="suppliers()" [employees]="employees()" [hrLinked]="hrLinked()" (staffAdded)="staffAdded($event)" [payout]="p" (saved)="saved($event)"
                  (cancelled)="editing.set(null)" />
              } @else {
                <article class="payout" [attr.aria-label]="payoutSections[kind].en + ' ' + (i + 1)">
                  <app-photo-thumb [source]="photoOf(p.id, p.receipt)" [fileName]="p.receipt.fileName" [contentType]="p.receipt.contentType" />
                  <div class="what">
                    <strong dir="auto">{{ p.payee }}</strong>
                    <span class="amount">{{ p.amount | money }}</span>
                    @if (p.note) {
                      <span class="muted small" dir="auto">{{ p.note }}</span>
                    }
                    @if (p.fromPos) {
                      <span class="tag pos" title="Paid out at the till · من نظام المبيعات">POS{{ p.posShiftNumber ? ' · shift ' + p.posShiftNumber : '' }}</span>
                    }
                    @if (vouchers[p.voucher]; as v) {
                      <span class="tag" [class]="v.tone">{{ v.en }}<span class="ar">{{ v.ar }}</span></span>
                    }
                  </div>
                  @if (!locked() && (p.voucher === 'None' || p.voucher === 'Refused')) {
                    <div class="row-actions">
                      @if (p.voucher === 'None') {
                        <button mat-icon-button (click)="editing.set(p.id)" [disabled]="busy()" [attr.aria-label]="'Change ' + p.payee + ' ' + (i + 1)" title="Change · تعديل">
                          <mat-icon>edit</mat-icon>
                        </button>
                      }
                      <button mat-icon-button (click)="removePayout(p)" [disabled]="busy()" [attr.aria-label]="'Take off ' + p.payee + ' ' + (i + 1)" title="Take off · حذف">
                        <mat-icon>delete</mat-icon>
                      </button>
                    </div>
                  }
                </article>
              }
            } @empty {
              @if (locked()) {
                <p class="muted">{{ payoutSections[kind].none }}</p>
              }
            }
          </div>
          @if (!locked()) {
            <app-eod-payout-form [date]="date()" [kind]="kind" [suppliers]="suppliers()" [employees]="employees()" [hrLinked]="hrLinked()" (staffAdded)="staffAdded($event)" (saved)="saved($event)"
              (pendingChange)="pendingIn(kind, $event)" />
          }
          <footer class="counter" aria-live="polite">
            <span>{{ payoutSections[kind].count.en }} <span class="inline-ar">{{ payoutSections[kind].count.ar }}</span>: <strong>{{ payoutCount(kind) }}</strong></span>
            <span>{{ payoutSections[kind].total.en }} <span class="inline-ar">{{ payoutSections[kind].total.ar }}</span>: <strong>{{ payoutTotal(kind) | money }}</strong></span>
          </footer>
        </section>
      }

      <section class="card step" [class.pos-locked]="salesLocked()" aria-label="Daily sales report">
        <h3>
          <span class="step-no">6</span> Daily sales report / revenue <span class="inline-ar">تسجيل ريبورت المبيعات والإيراد</span>
          @if (salesLocked()) {
            <span class="tag pos"><mat-icon inline aria-hidden="true">lock</mat-icon> Synced from POS<span class="ar">من نظام المبيعات</span></span>
          }
        </h3>
        @if (day()?.pos; as p) {
          @if (p.salesFromPos) {
            <div class="pos-lock" [class.unlocked]="!p.salesLocked" role="note">
              @if (p.salesLocked) {
                <span class="muted small">
                  Filled in from the POS's Z reports (shift {{ p.shifts }}), every shift together, and locked so it is never typed twice: the takings go
                  into the safe from it when the day is confirmed.
                  <span class="line-ar" lang="ar" dir="rtl">مسحوب من تقارير Z ومقفل، ويُورَّد الإيراد للخزنة منه عند التأكيد.</span>
                </span>
              } @else {
                <span class="small">
                  <strong>Unlocked by {{ p.overriddenBy }}</strong>{{ p.overrideNote ? ': ' + p.overrideNote : '' }}.
                  The POS says cash {{ p.figures?.cash ?? 0 | money }}, Visa {{ p.figures?.card ?? 0 | money }}, tax {{ p.figures?.tax ?? 0 | money }},
                  float {{ p.figures?.openingFloat ?? 0 | money }}.
                  <span class="line-ar" lang="ar" dir="rtl">مفتوح للتعديل اليدوي بواسطة المدير.</span>
                </span>
              }
              @if (canOverride()) {
                @if (p.salesLocked) {
                  <button mat-stroked-button (click)="unlockSales()" [disabled]="busy()"><mat-icon>lock_open</mat-icon> Unlock / Manual override · فتح للتعديل</button>
                } @else {
                  <button mat-stroked-button (click)="relockSales()" [disabled]="busy()"><mat-icon>lock</mat-icon> Lock to the POS again · إعادة القفل</button>
                }
              }
            </div>
          }
        }
        <div class="sales">
          <mat-form-field subscriptSizing="dynamic" floatLabel="always">
            <mat-label>Opening float · العهدة / الفكة</mat-label>
            <input matInput type="number" min="0" step="any" inputmode="decimal" [ngModel]="sales().openingFloat" (ngModelChange)="setSale('openingFloat', $event)"
              [disabled]="figuresLocked()" placeholder="0" data-western-digits aria-label="Opening float" />
            <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic" floatLabel="always">
            <mat-label>Cash · إيراد الكاش</mat-label>
            <input matInput type="number" min="0" step="any" inputmode="decimal" [ngModel]="sales().cashAmount" (ngModelChange)="setSale('cashAmount', $event)"
              [disabled]="figuresLocked()" placeholder="0" data-western-digits aria-label="Cash" />
            <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic" floatLabel="always">
            <mat-label>Visa / card · إيراد الفيزا</mat-label>
            <input matInput type="number" min="0" step="any" inputmode="decimal" [ngModel]="sales().cardAmount" (ngModelChange)="setSale('cardAmount', $event)"
              [disabled]="figuresLocked()" placeholder="0" data-western-digits aria-label="Visa" />
            <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic" floatLabel="always">
            <mat-label>Tax collected · الضريبة المحصلة</mat-label>
            <input matInput type="number" min="0" step="any" inputmode="decimal" [ngModel]="sales().taxAmount" (ngModelChange)="setSale('taxAmount', $event)"
              [disabled]="figuresLocked()" placeholder="0" data-western-digits aria-label="Tax" />
            <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic" floatLabel="always">
            <mat-label>Voids &amp; refunds · الفويد والمرتجعات</mat-label>
            <input matInput type="number" min="0" step="any" inputmode="decimal" [ngModel]="sales().voidsAmount" (ngModelChange)="setSale('voidsAmount', $event)"
              [disabled]="figuresLocked()" placeholder="0" data-western-digits aria-label="Voids" />
            <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
          </mat-form-field>
          <mat-form-field subscriptSizing="dynamic" floatLabel="always" class="discounts">
            <mat-label>Discounts &amp; promos · الخصومات والعروض</mat-label>
            <input matInput type="number" min="0" step="any" inputmode="decimal" [ngModel]="sales().discountsAmount" (ngModelChange)="setSale('discountsAmount', $event)"
              [disabled]="figuresLocked()" placeholder="0" data-western-digits aria-label="Discounts and promos" />
            <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
            <mat-hint>Never collected: not in the till · لا تدخل الدرج</mat-hint>
          </mat-form-field>
          <div class="revenue">
            <span class="label">Total revenue · إجمالي الإيراد</span>
            <strong>{{ totalRevenue() | money }}</strong>
            <small class="muted">cash + Visa + tax</small>
          </div>
          <mat-form-field subscriptSizing="dynamic" class="wide">
            <mat-label>Notes (void reasons) · ملاحظات</mat-label>
            <textarea matInput cdkTextareaAutosize cdkAutosizeMinRows="1" cdkAutosizeMaxRows="6" [ngModel]="sales().notes" (ngModelChange)="setSale('notes', $event)"
              [disabled]="locked()" maxlength="2000" aria-label="Sales notes"></textarea>
          </mat-form-field>
          @if ((sales().discountsAmount ?? 0) > 0 || (sales().discountReasons?.length ?? 0) > 0) {
            <div class="wide discount-reasons" role="group" aria-label="Discount reasons">
              <span class="label">Why · أسباب الخصومات</span>
              @for (r of sales().discountReasons ?? []; track $index; let i = $index) {
                <div class="reason">
                  <mat-form-field subscriptSizing="dynamic">
                    <input matInput [ngModel]="r.reason" (ngModelChange)="setReason(i, { reason: $event })" [disabled]="figuresLocked()" maxlength="60"
                      list="discount-reasons" placeholder="Loyalty, Staff…" [attr.aria-label]="'Discount reason ' + (i + 1)" />
                  </mat-form-field>
                  <mat-form-field subscriptSizing="dynamic" class="amount">
                    <input matInput type="number" min="0" step="any" inputmode="decimal" [ngModel]="r.amount || null"
                      (ngModelChange)="setReason(i, { amount: $event === null || $event === '' ? 0 : +$event })" [disabled]="figuresLocked()" placeholder="0"
                      data-western-digits [attr.aria-label]="'Discount reason amount ' + (i + 1)" />
                    <span matTextSuffix>&nbsp;{{ company.currency() }}</span>
                  </mat-form-field>
                  @if (!figuresLocked()) {
                    <button mat-icon-button type="button" (click)="removeReason(i)" [attr.aria-label]="'Remove reason ' + (i + 1)"><mat-icon>close</mat-icon></button>
                  }
                </div>
              }
              @if (!figuresLocked()) {
                <button mat-button type="button" (click)="addReason()"><mat-icon>add</mat-icon> Reason · سبب</button>
              }
              <datalist id="discount-reasons">
                @for (s of reasonSuggestions; track s) {
                  <option [value]="s"></option>
                }
              </datalist>
            </div>
          }
        </div>
        <div class="z-photo">
          <input #zCamera type="file" accept="image/*" capture="environment" hidden (change)="zPhoto(zCamera)" aria-label="Z report, take a photo" />
          <input #zUpload type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden (change)="zPhoto(zUpload)" aria-label="Z report, upload a file" />
          <span class="label">Z-report photo (optional) · صورة تقرير Z</span>
          @if (day()?.salesPhoto; as p) {
            <app-photo-thumb [source]="photoOf(day()!.id, p)" [fileName]="p.fileName" [contentType]="p.contentType" />
            @if (!locked()) {
              <button mat-button (click)="dropZPhoto()" [disabled]="busy()"><mat-icon>close</mat-icon> Take off · حذف</button>
            }
          } @else if (!locked()) {
            <button mat-stroked-button (click)="zCamera.click()" [disabled]="busy()"><mat-icon>photo_camera</mat-icon> Take photo · تصوير</button>
            <button mat-stroked-button (click)="zUpload.click()" [disabled]="busy()"><mat-icon>upload_file</mat-icon> Upload · رفع</button>
          } @else {
            <span class="muted">—</span>
          }
          <span class="spacer"></span>
          @if (!locked()) {
            <span class="muted small" aria-live="polite">{{ salesState() }}</span>
          }
        </div>
        <app-eod-card-slips [slips]="day()?.cardSlips ?? []" [cardAmount]="sales().cardAmount ?? 0" />
        @if (salesProblem(); as p) {
          <p class="error" role="alert">{{ p }}</p>
        }
      </section>

      <!-- The cash that should be in the drawer: counted against it -->
      @let till = netCashInTill();
      <section class="card till" [class.short]="till.net < 0" [class.off]="tillOff()" aria-label="Net cash expected in till">
        <div class="till-head">
          <mat-icon>point_of_sale</mat-icon>
          <div>
            <h3>Net cash expected in till <span class="inline-ar">الصافي الفعلي المتبقي في الكاش</span></h3>
            <p class="muted small">Cash only: the Visa, Instapay and online takings never reach the drawer. Count the drawer against this.
              <span class="line-ar" lang="ar" dir="rtl">الكاش فقط: الفيزا وإنستاباي والمدفوعات الإلكترونية لا تدخل الدرج.</span></p>
          </div>
          <strong class="till-net" aria-live="polite">{{ till.net | money }}</strong>
        </div>
        <dl class="till-sum">
          <div><dt>Opening float <span class="inline-ar">العهدة</span></dt><dd>{{ till.float | money }}</dd></div>
          <div class="plus"><dt>Cash sales <span class="inline-ar">مبيعات الكاش</span><small class="muted">with their tax, {{ till.cashTax | money }}</small></dt>
            <dd>+ {{ till.collected | money }}</dd></div>
          <div class="minus"><dt>Cash invoices <span class="inline-ar">الفواتير النقدية</span></dt><dd>− {{ totalOf('Cash') | money }}</dd></div>
          <div class="minus"><dt>Supplier payments <span class="inline-ar">مدفوعات الموردين</span></dt><dd>− {{ payoutTotal('SupplierPayment') | money }}</dd></div>
          <div class="minus"><dt>Employee advances <span class="inline-ar">السلفيات</span></dt><dd>− {{ payoutTotal('EmployeeAdvance') | money }}</dd></div>
        </dl>
        @if ((sales().discountsAmount ?? 0) > 0) {
          <p class="muted small discount-note">Discounts &amp; promos of {{ sales().discountsAmount! | money }} are not in it: they were never collected (the cash is after them).
            <span class="line-ar" lang="ar" dir="rtl">الخصومات لا تدخل الدرج: لم تُحصّل أصلًا.</span></p>
        }
        @if (day()?.pos; as p) {
          @if (p.countedCash !== null) {
            <p class="counted small" [class.exact]="!tillOff()" role="status">
              <mat-icon inline aria-hidden="true">{{ tillOff() ? 'error_outline' : 'verified' }}</mat-icon>
              Counted at the till{{ p.shiftList.length > 1 ? ', every shift together' : '' }}: <strong>{{ p.countedCash | money }}</strong>
              @if (tillOff()) {
                · {{ varianceLabel(round(p.countedCash - till.net)) }} against the cash expected
              } @else {
                · exact · مطابق
              }
            </p>
          }
        }
        @if (till.net < 0) {
          <p class="error small" role="status">More was paid out than the drawer took in: check the amounts. · المصروف أكبر من الكاش.</p>
        }
      </section>

      @if (!locked() && warnings().length) {
        <div class="warnings" role="note" aria-label="Before closing the day">
          <mat-icon>info</mat-icon>
          <ul>
            @for (w of warnings(); track w) {
              <li>{{ w }}</li>
            }
          </ul>
        </div>
      }
      @if (locked() && handedInWarnings().length) {
        <div class="warnings" role="note" aria-label="Handed in with">
          <mat-icon>info</mat-icon>
          <ul>
            @for (w of handedInWarnings(); track w) {
              <li>{{ w }}</li>
            }
          </ul>
        </div>
      }
      @if (!locked() || sequence()?.allClosed) {
        <div class="submit-bar">
          <span class="muted small">
            {{ countOf('Cash') }} cash · {{ countOf('Credit') }} on credit · {{ payoutCount('SupplierPayment') }} paid · {{ payoutCount('EmployeeAdvance') }} advanced ·
            revenue {{ totalRevenue() | money }} · in till {{ netCashInTill().net | money }}
          </span>
          <span class="spacer"></span>
          @if (canMarkClosed()) {
            <button mat-stroked-button class="closed-day" (click)="markClosed()" [disabled]="busy()">
              <mat-icon>event_busy</mat-icon> Mark as Closed/Off Day · تسجيل كيوم مغلق
            </button>
          }
          <button mat-flat-button (click)="review()" [disabled]="busy() || !!outOfOrder()">
            <mat-icon>fact_check</mat-icon> Review &amp; confirm <span class="inline-ar">مراجعة وتأكيد</span>
          </button>
        </div>
        @if (outOfOrder(); as o) {
          <p class="error" role="alert">{{ o }}</p>
        } @else if (reviewProblem(); as p) {
          <p class="error" role="alert">{{ p }}</p>
        }
      }

      <!-- Any day's closing, looked up by its date: only that day is fetched, never the whole history. -->
      <section class="card history lookup" aria-label="Open closing by date">
        <h3>Open closing by date <span class="inline-ar">عرض تقفيل تاريخ محدد</span></h3>
        <div class="lookup-bar">
          <button mat-stroked-button type="button" [class.on]="lookupDate() === today()" (click)="lookUp(today())">Today · اليوم</button>
          <button mat-stroked-button type="button" [class.on]="lookupDate() === yesterday()" (click)="lookUp(yesterday())">Yesterday · أمس</button>
          <!-- The same in every browser: the day before and after, and a calendar (never the browser's own date field). -->
          <app-date-pick label="Closing date to open · تاريخ التقفيل" [value]="lookupDate()" [max]="today()" [mark]="lookupMark"
            [legend]="lookupLegend()" (valueChange)="lookUp($event)" />
        </div>
        @if (lookupLoading()) {
          <mat-progress-bar mode="indeterminate" />
        } @else if (lookupError(); as message) {
          <p class="error" role="alert">{{ message }}</p>
        } @else if (lookedUp() === null) {
          <p class="muted empty" role="status">No closing recorded for {{ lookupDate() | date: 'EEE d MMM y' }} · لا يوجد تقفيل مسجل لهذا التاريخ</p>
        } @else if (lookedUp(); as h) {
          <!-- What the closing is at a glance: a draft, submitted (confirmed), or a closed (off) day. -->
          <p class="lookup-status" role="status">
            <strong>{{ h.date | date: 'EEE d MMM y' }}</strong>
            @if (h.isClosedDay) {
              <span class="tag closed-day">Closed day · يوم إغلاق</span>
            } @else {
              <span class="tag" [class.ok]="h.status === 'Submitted'" [class.warn]="h.status === 'Draft'">
                {{ statusLabels[h.status].en }} · {{ statusLabels[h.status].ar }}
              </span>
            }
            @if (h.status === 'Submitted' && h.submittedBy) {
              <span class="muted small">by {{ h.submittedBy }}{{ h.submittedAtUtc ? ', ' + (h.submittedAtUtc | date: 'd MMM, HH:mm') : '' }}</span>
            } @else if (h.status === 'Draft') {
              <span class="muted small">Not submitted yet · لم يُرسل بعد</span>
            }
          </p>
          <div class="table-wrap">
            <table class="grid">
              <thead>
                <tr>
                  <th>Date<span class="ar">التاريخ</span></th>
                  <th>Status<span class="ar">الحالة</span></th>
                  <th class="num">Cash invoices<span class="ar">نقدي</span></th>
                  <th class="num">Credit<span class="ar">آجل</span></th>
                  <th class="num">Revenue<span class="ar">الإيراد</span></th>
                  <th class="num">Paid out<span class="ar">المدفوعات والسلف</span></th>
                  <th class="num">Cash in till<span class="ar">الكاش المتبقي</span></th>
                  <th class="num">Posted<span class="ar">المرحّل</span></th>
                  <th class="num"><span class="visually-hidden">Open</span></th>
                </tr>
              </thead>
              <tbody>
                <tr [class.current]="h.date === date()">
                  <td>{{ h.date | date: 'EEE d MMM' }}</td>
                  <td>
                    <span class="tag" [class.ok]="h.status === 'Submitted'" [class.warn]="h.status === 'Draft'">{{ statusLabels[h.status].en }}</span>
                    @if (h.isClosedDay) {
                      <span class="tag closed-day">Closed day</span>
                    }
                  </td>
                  <td class="num">{{ h.cashInvoices }} · {{ h.cashInvoicesTotal | money }}</td>
                  <td class="num">{{ h.creditInvoices }} · {{ h.creditInvoicesTotal | money }}</td>
                  <td class="num">{{ h.totalRevenue | money }}</td>
                  <td class="num">{{ h.supplierPaymentsTotal + h.advancesTotal | money }}</td>
                  <td class="num">{{ h.netCashInTill | money }}</td>
                  <td class="num">{{ h.posted }} / {{ h.invoices.length }}</td>
                  <td class="num">
                    @if (h.date !== date()) {
                      <button mat-stroked-button type="button" (click)="choose(h.date)">Open · فتح</button>
                    } @else {
                      <span class="muted small">Shown above · معروض</span>
                    }
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        } @else {
          <p class="muted">Pick Today, Yesterday or a date to see its closing. · اختر تاريخًا لعرض تقفيله.</p>
        }
      </section>
    }
  `,
  styleUrl: './costing.scss',
  styles: `
    .head h2 {
      margin: 0 0 4px;
      font: var(--mat-sys-headline-small);
    }
    .card {
      margin: 0 0 14px;
      padding: 14px 16px;
      border: 1px solid var(--app-line);
      border-radius: 16px;
      background: var(--mat-sys-surface-container-lowest);
      box-shadow: var(--app-card-shadow);

      h3 {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin: 0 0 12px;
        font: var(--mat-sys-title-medium);
      }
    }
    .date-step {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;

      .spacer {
        flex: 1;
      }
    }
    .step-no {
      display: inline-grid;
      place-items: center;
      flex: none;
      width: 26px;
      height: 26px;
      border-radius: 50%;
      background: var(--mat-sys-primary);
      color: var(--mat-sys-on-primary);
      font: var(--mat-sys-label-large);
    }
    .invoices {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 10px;
      margin-bottom: 10px;

      &:empty {
        display: none;
      }
      app-eod-invoice-form {
        grid-column: 1 / -1;
      }
    }
    .invoice,
    .payout {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 10px;
      border: 1px solid var(--app-line);
      border-radius: 14px;
      background: var(--mat-sys-surface);
    }
    .invoices app-eod-payout-form {
      grid-column: 1 / -1;
    }
    .section-hint {
      margin: -6px 0 12px;
    }
    // Arabic on a line of its own under the English, as the page's notes have it.
    .line-ar {
      display: block;
      margin-top: 2px;
      text-align: right;
      unicode-bidi: isolate;
    }

    // Synced from the POS: the banner over the day, its shifts as badges, and what came from it tagged.
    .pos-banner {
      display: flex;
      gap: 10px 14px;
      align-items: flex-start;
      margin: 0 0 14px;
      padding: 12px 16px;
      border-radius: 14px;
      background: color-mix(in srgb, var(--app-ok, #2e7d32) 8%, var(--mat-sys-surface-container-lowest));
      border: 1px solid color-mix(in srgb, var(--app-ok, #2e7d32) 30%, transparent);

      > mat-icon {
        flex: none;
        color: var(--app-ok, #2e7d32);
      }
      .pos-text {
        display: grid;
        gap: 4px;
        min-width: 0;
        flex: 1;
      }
      p {
        margin: 4px 0 0;
      }
    }
    .shift-badges {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 4px;
    }
    .shift-badge {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 2px 8px;
      align-items: baseline;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--mat-sys-surface-container-lowest);
      border: 1px solid var(--app-line);
      font: var(--mat-sys-label-medium);
      font-variant-numeric: tabular-nums;

      .variance {
        color: var(--app-ok, #2e7d32);
      }
      &.short .variance,
      &.resend .variance {
        color: var(--mat-sys-error);
      }
      &.over .variance {
        color: var(--app-warn);
      }
    }
    .tag.pos {
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);

      mat-icon {
        vertical-align: -2px;
      }
    }
    h3 .tag.pos {
      margin-inline-start: 8px;
      vertical-align: middle;
      font: var(--mat-sys-label-medium);
    }
    .pos-lock {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 12px;
      margin: -4px 0 12px;
      padding: 8px 12px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container);

      > span {
        flex: 1;
        min-width: min(100%, 280px);
      }
      &.unlocked {
        background: var(--tag-warn-bg);
        color: var(--tag-warn-fg);
      }
    }
    .counted {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      margin: 10px 0 0 !important;
      color: var(--mat-sys-error);

      &.exact {
        color: var(--app-ok, #2e7d32);
      }
    }

    // The cash that should be in the drawer: the day's figure that matters at the close.
    .till {
      border: 2px solid color-mix(in srgb, var(--app-ok, #2e7d32) 45%, transparent);
      background: color-mix(in srgb, var(--app-ok, #2e7d32) 7%, var(--mat-sys-surface-container-lowest));

      &.short,
      &.off {
        border-color: color-mix(in srgb, var(--mat-sys-error) 55%, transparent);
        background: color-mix(in srgb, var(--mat-sys-error) 6%, var(--mat-sys-surface-container-lowest));

        .till-net {
          color: var(--mat-sys-error);
        }
      }
      h3 {
        margin: 0 0 2px;
      }
      p {
        margin: 0;
      }
    }
    .till-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 14px;

      > mat-icon {
        flex: none;
        width: 32px;
        height: 32px;
        font-size: 32px;
        color: var(--app-ok, #2e7d32);
      }
      > div {
        flex: 1 1 260px;
        min-width: 0;
      }
    }
    .till-net {
      margin-inline-start: auto;
      font: var(--mat-sys-headline-medium);
      font-weight: 800;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.01em;
      color: var(--app-ok, #2e7d32);
    }
    .till-sum {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 8px;
      margin: 14px 0 0;

      div {
        display: grid;
        gap: 2px;
        padding: 8px 12px;
        border-radius: 12px;
        background: var(--mat-sys-surface-container-lowest);
        border: 1px solid var(--app-line);
      }
      dt {
        font: var(--mat-sys-label-medium);
        color: var(--mat-sys-on-surface-variant);

        small {
          display: block;
          font-weight: 400;
        }
      }
      dd {
        margin: 0;
        font: var(--mat-sys-title-medium);
        font-variant-numeric: tabular-nums;
      }
      .minus dd {
        color: var(--mat-sys-error);
      }
    }
    .what {
      display: grid;
      gap: 2px;
      flex: 1;
      min-width: 0;

      strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .amount {
        font: var(--mat-sys-title-medium);
        font-variant-numeric: tabular-nums;
      }
      .tag {
        justify-self: start;
        text-decoration: none;
      }
    }
    .row-actions {
      display: flex;
      flex-direction: column;
    }
    .counter {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 24px;
      margin-top: 12px;
      padding: 10px 12px;
      border-radius: 10px;
      background: var(--mat-sys-surface-container);

      strong {
        font-variant-numeric: tabular-nums;
      }
    }
    .sales {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 10px 12px;
      align-items: center;

      .wide {
        grid-column: 1 / -1;
      }
    }
    .discount-reasons {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 12px;

      .label {
        font: var(--mat-sys-label-large);
        color: var(--mat-sys-on-surface-variant);
      }
      .reason {
        display: flex;
        flex: 1 1 320px;
        align-items: center;
        gap: 6px;
        min-width: 0;
        max-width: 100%;

        mat-form-field:first-child {
          flex: 1 1 auto;
          width: auto;
          min-width: 0;
        }
      }
      .amount {
        flex: 0 0 120px;
        width: 120px;
      }
    }
    .revenue {
      display: grid;
      padding: 8px 12px;
      border-radius: 12px;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);

      .label {
        font: var(--mat-sys-label-medium);
      }
      strong {
        font: var(--mat-sys-title-large);
        font-variant-numeric: tabular-nums;
      }
    }
    .z-photo {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-top: 12px;
      --thumb-size: 56px;

      .label {
        font: var(--mat-sys-label-large);
      }
      .spacer {
        flex: 1;
      }
    }
    .submit-bar {
      position: sticky;
      bottom: 0;
      z-index: 2;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;
      margin: 0 0 14px;
      padding: 10px 14px;
      border: 1px solid var(--app-line);
      border-radius: 16px;
      background: color-mix(in srgb, var(--mat-sys-surface-container-lowest) 92%, transparent);
      backdrop-filter: blur(6px);
      box-shadow: var(--app-card-shadow);

      .spacer {
        flex: 1;
      }
    }
    .branch-chip {
      display: inline-block;
      margin-inline-start: 8px;
      padding: 0 10px;
      border-radius: 999px;
      font: var(--mat-sys-label-large);
      line-height: 28px;
      vertical-align: middle;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .sequence-banner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px 12px;
      margin: 0 0 14px;
      padding: 10px 14px;
      border-radius: 14px;
      background: color-mix(in srgb, var(--mat-sys-primary) 9%, transparent);
      border: 1px solid color-mix(in srgb, var(--mat-sys-primary) 25%, transparent);

      > span {
        flex: 1;
        min-width: 220px;
      }
      .line-ar {
        display: block;
        margin-top: 2px;
      }
      &.done {
        background: color-mix(in srgb, var(--app-ok, #2e7d32) 12%, transparent);
        border-color: color-mix(in srgb, var(--app-ok, #2e7d32) 30%, transparent);
      }
    }
    .note-lines {
      white-space: pre-line;
    }
    .sequence-banner.stranded {
      background: var(--tag-warn-bg);

      > span {
        min-width: min(100%, 460px);
      }
      color: var(--tag-warn-fg);
      border-color: color-mix(in srgb, var(--tag-warn-fg) 35%, transparent);

      button.migrate {
        --mat-button-filled-container-color: var(--tag-warn-fg);
      }
    }
    .stranded-note {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 10px;
      margin: -6px 0 14px;
      padding: 6px 12px;
      border-radius: 12px;
      background: var(--mat-sys-surface-container);

      > span {
        flex: 1;
        min-width: 200px;
      }
    }
    .audit {
      margin: 0 0 14px;
      padding: 10px 14px;
      border: 1px dashed var(--app-line-strong);
      border-radius: 14px;

      h3 {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0 0 6px;
        font: var(--mat-sys-title-small);
      }
      ul {
        margin: 0;
        padding-inline-start: 18px;
        font: var(--mat-sys-body-small);
        color: var(--mat-sys-on-surface-variant);
        overflow-wrap: anywhere;
      }
    }
    .tag.closed-day {
      background: var(--mat-sys-surface-container-high);
    }
    .warnings {
      display: flex;
      gap: 8px;
      margin: 0 0 12px;
      padding: 10px 14px;
      border-radius: 14px;
      background: var(--tag-warn-bg);
      color: var(--tag-warn-fg);

      ul {
        margin: 0;
        padding-inline-start: 16px;
      }
    }
    button.undo {
      color: var(--mat-sys-error);
    }
    .lookup-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 8px;

      button.on {
        border-color: var(--mat-sys-primary);
        background: var(--mat-sys-primary-container);
        color: var(--mat-sys-on-primary-container);
      }
    }
    .lookup-status {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 10px;
      margin: 4px 0 8px;
    }
    .lookup .empty {
      margin: 8px 0;
    }
    .history tr.pick {
      cursor: pointer;
    }
    .history tr.current td {
      background: var(--mat-sys-secondary-container);
    }
    .small {
      font-size: 0.85em;
    }
    @media (max-width: 599.98px) {
      .card {
        padding: 12px;
      }
      .invoices {
        grid-template-columns: minmax(0, 1fr);
      }
      .submit-bar button {
        width: 100%;
      }
    }
  `,
})
export class EndOfDayPage {
  private readonly api = inject(EndOfDayApi);
  protected readonly company = inject(Company);
  private readonly costing = inject(CostingApi);
  private readonly notify = inject(NotifyService);
  private readonly dialog = inject(MatDialog);
  private readonly businessDay = inject(BusinessDay);
  private readonly treasury = inject(Treasury);
  private readonly access = inject(CostingAccess);
  private readonly approvals = inject(Approvals);
  private readonly route = inject(ActivatedRoute);
  private readonly menuSales = inject(MenuSalesApi);
  private readonly hrStaff = inject(HrStaffApi);
  private readonly undoer = inject(EndOfDayUndo);

  protected readonly kinds: EndOfDayInvoiceKind[] = ['Cash', 'Credit'];
  protected readonly sections = sectionLabels;
  protected readonly payoutKinds: EndOfDayPayoutKind[] = ['SupplierPayment', 'EmployeeAdvance'];
  protected readonly payoutSections = payoutSectionLabels;
  protected readonly vouchers = voucherLabels;
  protected readonly statusLabels = endOfDayStatusLabels;

  protected readonly today = signal(todayIso());
  protected readonly date = signal('');
  protected readonly day = signal<EndOfDay | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly suppliers = signal<PickItem[]>([]);
  // The purchase orders open for a delivery, for an invoice handed in to name the one it delivers.
  protected readonly openOrders = signal<PurchaseOrderSummary[]>([]);
  // The staff, those who left too (the day's advances name them); the form offers those still here.
  protected readonly employees = signal<Employee[]>([]);
  // The staff come from HR while it is linked: chosen from HR's, none added here.
  protected readonly hrLinked = signal(false);
  // A closing looked up by its date (Open closing by date): the date, and the day found there
  // (undefined: none asked yet; null: no closing that day).
  protected readonly lookupDate = signal('');
  protected readonly lookedUp = signal<EndOfDay | null | undefined>(undefined);
  protected readonly lookupLoading = signal(false);
  protected readonly lookupError = signal<string | null>(null);
  protected readonly yesterday = computed(() => addDays(this.today(), -1));
  // The calendar's marks, from what the page knows already (nothing fetched for them): the days after
  // the last one closed, up to today, not closed yet (days close in order); the last one closed.
  protected readonly lookupMark = (iso: string): string | null => {
    const last = this.sequence()?.lastClosedDate;
    if (!last) return null;
    if (iso === last) return 'date-mark-done';
    return iso > last && iso <= this.today() ? 'date-mark-open' : null;
  };
  protected readonly lookupLegend = computed(() =>
    this.sequence()?.lastClosedDate
      ? [
          { mark: 'date-mark-open', text: 'Not closed yet · لم يُقفل بعد' },
          { mark: 'date-mark-done', text: 'Last closed · آخر تقفيل' },
        ]
      : [],
  );
  // The days in their order: the next to close, and what undoing the last one would reverse.
  protected readonly sequence = signal<EndOfDaySequence | null>(null);
  // What the day was handed in with to look at, as the answer to handing it in said.
  protected readonly handedInWarnings = signal<string[]>([]);
  protected readonly editing = signal<string | null>(null);
  protected readonly reviewProblem = signal<string | null>(null);
  // New invoices and payments typed or chosen and not added yet, by section.
  private readonly pending = signal<Record<EndOfDayInvoiceKind | EndOfDayPayoutKind, boolean>>({
    Cash: false, Credit: false, SupplierPayment: false, EmployeeAdvance: false,
  });

  protected readonly sales = signal<EndOfDaySales>(blankSales());
  private readonly savedSales = signal<EndOfDaySales>(blankSales());
  protected readonly savingSales = signal(false);
  protected readonly salesProblem = signal<string | null>(null);
  private salesTimer: ReturnType<typeof setTimeout> | null = null;
  // Each photo fetched once: by what it is, so a replaced one is fetched again.
  private readonly photos = new Map<string, PhotoSource>();

  protected readonly locked = computed(() => this.day()?.status === 'Submitted');
  // Synced from the POS: its figures as it gave them, until a manager unlocks them.
  protected readonly salesLocked = computed(() => !!this.day()?.pos?.salesLocked);
  protected readonly figuresLocked = computed(() => this.locked() || this.salesLocked());
  protected readonly canOverride = computed(() => this.approvals.canApprove() && !this.locked());
  // The drawers as counted at the POS, apart from the cash expected in the till.
  protected readonly tillOff = computed(() => {
    const counted = this.day()?.pos?.countedCash;
    return counted !== null && counted !== undefined && Math.abs(counted - this.netCashInTill().net) >= 0.005;
  });
  protected readonly round = round;
  protected readonly canBatch = computed(() => this.access.has('Purchases'));
  protected readonly canTakings = computed(() => this.access.has('Financials'));
  // Locked to the next day in order once a day is closed (the days before it are opened from Open closing by date).
  protected readonly dateLocked = computed(() => !!this.sequence()?.lastClosedDate);
  // Only the next day in order is handed in: why this one is not, or null.
  protected readonly outOfOrder = computed(() => {
    const s = this.sequence();
    if (!s) {
      return null;
    }
    if (s.allClosed) {
      return 'All days are closed up to today. Come back tomorrow. (تم تقفيل جميع الأيام حتى تاريخ اليوم)';
    }
    return s.nextExpectedDate && this.date() !== s.nextExpectedDate
      ? `Close ${s.nextExpectedDate} first: days are closed in exact order. · يجب إغلاق يوم ${s.nextExpectedDate} أولاً.`
      : null;
  });
  // What to look at before closing the day shown, when it is the one to close next.
  protected readonly warnings = computed(() => {
    const s = this.sequence();
    return s && !s.allClosed && this.date() === (s.nextExpectedDate ?? s.today) ? s.warnings : [];
  });
  // A draft dated after the day to close next: the day it belongs to, to move it there, or null.
  protected readonly stranded = computed(() => {
    const s = this.sequence();
    const d = this.day();
    // An empty one (a multi-day sales import makes them) waits for its turn: nothing to move.
    const entries = !!d && (d.invoices.length > 0 || d.payouts.length > 0 || !!d.salesPhoto || !!d.notes
      || [d.cashAmount, d.cardAmount, d.taxAmount, d.voidsAmount, d.openingFloat, d.discountsAmount].some((n) => (n ?? 0) > 0));
    return s && !s.allClosed && s.nextExpectedDate && d?.status === 'Draft' && entries && d.date > s.nextExpectedDate ? s.nextExpectedDate : null;
  });
  protected readonly canMigrate = computed(() => this.approvals.canApprove());
  // A day the restaurant did not trade is closed as such from its blank page, in its turn.
  protected readonly canMarkClosed = computed(() => {
    const s = this.sequence();
    const d = this.day();
    const typed = this.sales();
    const blank =
      !d?.invoices.length && !d?.payouts.length && !d?.salesPhoto
      && ![typed.cashAmount, typed.cardAmount, typed.taxAmount, typed.voidsAmount, typed.openingFloat, typed.discountsAmount].some((n) => (Number(n) || 0) > 0);
    return !!s && !s.allClosed && !this.locked() && !this.outOfOrder() && blank;
  });
  protected readonly auditLines = computed(() => (this.day()?.auditTrail ?? '').split('\n').filter((l) => l.trim()));
  // A manager's, on the last closed day only, outside the books locked.
  protected readonly canUndo = computed(() => {
    const s = this.sequence();
    return this.approvals.canApprove() && this.locked() && !!s?.lastClosed && s.lastClosedDate === this.date() && !s.lastClosed.locked;
  });
  protected readonly salesDirty = computed(() => !sameSales(this.sales(), this.savedSales()));
  protected readonly totalRevenue = computed(() => {
    const s = this.sales();
    return round((Number(s.cashAmount) || 0) + (Number(s.cardAmount) || 0) + (Number(s.taxAmount) || 0));
  });
  // The cash that should be in the drawer, as the sales are typed: the float and the cash sales with
  // their tax, less the cash invoices, the suppliers paid and the advances.
  protected readonly netCashInTill = computed(() => {
    const day = this.day();
    const paidOut = day ? (day.cashInvoicesTotal ?? 0) + (day.supplierPaymentsTotal ?? 0) + (day.advancesTotal ?? 0) : 0;
    // As saved, the server's own share of the tax: the POS's, to the piastre.
    return netCash(this.sales(), round(paidOut), day && !this.salesDirty() ? day.cashTax : null);
  });
  protected readonly salesState = computed(() =>
    this.savingSales() ? 'Saving… · جارٍ الحفظ' : this.salesDirty() ? 'Not saved yet · لم يُحفظ' : this.day()?.netSales ? 'Saved · تم الحفظ' : '',
  );

  constructor() {
    bindViewState({
      query: {
        date: strParam(this.date),
        lookup: strParam(this.lookupDate),
      },
      loading: () => this.loading(),
    });
    void this.start();
  }

  protected invoicesOf(kind: EndOfDayInvoiceKind): EndOfDayInvoice[] {
    return (this.day()?.invoices ?? []).filter((i) => i.kind === kind);
  }

  protected countOf(kind: EndOfDayInvoiceKind): number {
    const day = this.day();
    return day ? (kind === 'Cash' ? day.cashInvoices : day.creditInvoices) : 0;
  }

  protected totalOf(kind: EndOfDayInvoiceKind): number {
    const day = this.day();
    return day ? (kind === 'Cash' ? day.cashInvoicesTotal : day.creditInvoicesTotal) : 0;
  }

  protected payoutsOf(kind: EndOfDayPayoutKind): EndOfDayPayout[] {
    return (this.day()?.payouts ?? []).filter((p) => p.kind === kind);
  }

  protected payoutCount(kind: EndOfDayPayoutKind): number {
    const day = this.day();
    return day ? ((kind === 'SupplierPayment' ? day.supplierPayments : day.advances) ?? 0) : 0;
  }

  protected payoutTotal(kind: EndOfDayPayoutKind): number {
    const day = this.day();
    return day ? ((kind === 'SupplierPayment' ? day.supplierPaymentsTotal : day.advancesTotal) ?? 0) : 0;
  }

  protected photoOf(id: string, photo: EndOfDayPhoto): PhotoSource {
    const date = this.date();
    const key = `${date}/${id}/${photo.fileName}/${photo.bytes}`;
    let source = this.photos.get(key);
    if (!source) {
      source = () => this.api.photo(date, id);
      this.photos.set(key, source);
    }
    return source;
  }

  protected pendingIn(kind: EndOfDayInvoiceKind | EndOfDayPayoutKind, pending: boolean): void {
    this.pending.update((p) => ({ ...p, [kind]: pending }));
    if (!pending) {
      this.reviewProblem.set(null);
    }
  }

  protected async choose(date: string): Promise<void> {
    if (!date || date === this.date()) {
      return;
    }
    await this.flushSales();
    this.date.set(date);
    this.editing.set(null);
    this.reviewProblem.set(null);
    this.handedInWarnings.set([]);
    await this.load();
  }

  protected saved(day: EndOfDay): void {
    this.editing.set(null);
    this.show(day, false);
    void this.loadHistory();
  }

  protected async remove(invoice: EndOfDayInvoice): Promise<void> {
    await this.run(() => this.api.removeInvoice(this.date(), invoice.id), 'The invoice could not be taken off.');
  }

  protected async removePayout(payout: EndOfDayPayout): Promise<void> {
    await this.run(() => this.api.removePayout(this.date(), payout.kind, payout.id), 'The payment could not be taken off.');
  }

  // A figure typed: kept a moment later, unless another follows.
  protected readonly reasonSuggestions = ['Loyalty', 'Staff', 'Manager promo', 'Happy hour', 'Delivery app promo', 'Complaint'];

  // A day's discount reasons: each its name and what it took off, saved with the sales.
  protected setReason(index: number, patch: Partial<DiscountReason>): void {
    this.changeReasons((reasons) => reasons.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }

  protected addReason(): void {
    this.changeReasons((reasons) => [...reasons, { reason: '', amount: 0, count: 1 }]);
  }

  protected removeReason(index: number): void {
    this.changeReasons((reasons) => reasons.filter((_, i) => i !== index));
  }

  private changeReasons(change: (reasons: DiscountReason[]) => DiscountReason[]): void {
    this.sales.update((s) => ({ ...s, discountReasons: change(s.discountReasons ?? []) }));
    this.salesProblem.set(null);
    if (this.salesTimer) {
      clearTimeout(this.salesTimer);
    }
    this.salesTimer = setTimeout(() => void this.flushSales(), 900);
  }

  protected setSale(field: keyof EndOfDaySales, value: number | string | null): void {
    const cleaned = field === 'notes' ? ((value as string | null) ?? '') : value === '' || value === null ? null : Number(value);
    this.sales.update((s) => ({ ...s, [field]: cleaned }));
    this.salesProblem.set(null);
    this.reviewProblem.set(null);
    if (this.salesTimer) {
      clearTimeout(this.salesTimer);
    }
    this.salesTimer = setTimeout(() => void this.flushSales(), 900);
  }

  protected async zPhoto(input: HTMLInputElement): Promise<void> {
    const chosen = input.files?.[0];
    input.value = '';
    if (!chosen) {
      return;
    }
    const file = await shrinkPhoto(chosen);
    const problem = photoProblem(file);
    if (problem) {
      this.salesProblem.set(problem);
      return;
    }
    await this.flushSales();
    await this.run(() => this.api.attachSalesPhoto(this.date(), file), 'The photo could not be attached.');
  }

  protected async dropZPhoto(): Promise<void> {
    await this.run(() => this.api.removeSalesPhoto(this.date()), 'The photo could not be taken off.');
  }

  // The summary first; confirmed there, handed in and locked. Only the next day in order; with no
  // sales entered, only once confirmed as a day that sold nothing.
  protected async review(): Promise<void> {
    this.reviewProblem.set(null);
    if (this.outOfOrder() || !(await this.flushSales())) {
      return;
    }
    const day = this.day();
    const pending = this.pending();
    const problem =
      pending.Cash || pending.Credit
        ? `An invoice is filled in ${pending.Cash ? 'under cash' : 'under credit'} but not added: add it, or clear it. · توجد فاتورة لم تُضف بعد.`
        : pending.SupplierPayment || pending.EmployeeAdvance
          ? `${pending.SupplierPayment ? 'A supplier payment' : 'An advance'} is filled in but not added: add it, or clear it. · يوجد مبلغ لم يُضف بعد.`
        : this.editing()
          ? 'Save or cancel the entry being changed. · احفظ التعديل أو ألغِه.'
          : day && day.netSales > 0 && (day.taxAmount ?? 0) > day.netSales
            ? "The tax collected cannot be more than the day's sales. · الضريبة لا تزيد عن إجمالي المبيعات."
            : null;
    if (problem) {
      this.reviewProblem.set(problem);
      return;
    }
    const date = this.date();
    const zeroSales = !day || day.netSales <= 0;
    if (
      zeroSales &&
      !(await firstValueFrom(
        this.dialog.open<EndOfDayZeroSalesDialog, { date: string }, boolean>(EndOfDayZeroSalesDialog, { data: { date }, width: '480px', maxWidth: '96vw' }).afterClosed(),
      ))
    ) {
      return;
    }
    // Nothing handed in at all: the confirmation is the review.
    if (day) {
      const confirmed = await firstValueFrom(
        this.dialog
          .open<EndOfDaySummaryDialog, EndOfDaySummaryData, boolean>(EndOfDaySummaryDialog, {
            data: { day, canApprove: this.approvals.canApprove(), warnings: this.warnings(), zeroSales },
            width: '680px',
            maxWidth: '96vw',
          })
          .afterClosed(),
      );
      if (!confirmed) {
        return;
      }
    }
    if (await this.run(() => this.api.submit(date, zeroSales), 'The end of day could not be submitted.')) {
      const handedIn = this.day();
      const asked = (handedIn?.payouts ?? []).filter((p) => p.voucher === 'Requested').length;
      this.handedInWarnings.set(handedIn?.warnings ?? []);
      // From the POS: the takings are in the safe now, once; the invoices wait on the daily batch.
      const fromPos = handedIn?.pos?.salesFromPos && handedIn.takingsEntered !== null
        ? `: the takings are in the safe (${this.company.money(handedIn.takingsEntered)}) and ${handedIn.invoices.length} ${handedIn.invoices.length === 1 ? 'invoice waits' : 'invoices wait'} on the daily batch`
        : '';
      this.notify.info(
        `The end of day of ${date} is submitted${zeroSales ? ' with no sales' : ''}${fromPos}${asked ? `; ${asked} ${asked === 1 ? 'payment waits' : 'payments wait'} for a manager's approval` : ''}. · تم إرسال التقفيل.`,
      );
      await this.fetchSequence();
    }
  }

  // A day the restaurant did not trade, closed with why from its blank page; then on to the next.
  protected async markClosed(): Promise<void> {
    const date = this.date();
    const reason = await firstValueFrom(
      this.dialog.open<ClosedDayDialog, ClosedDayData, string>(ClosedDayDialog, { data: { date }, width: '480px', maxWidth: '96vw' }).afterClosed(),
    );
    if (!reason) {
      return;
    }
    this.busy.set(true);
    try {
      const closed = await firstValueFrom(this.api.markClosedDay(date, reason));
      this.notify.info(`${date} is closed as a day with no trade. · تم تسجيله كيوم مغلق.`);
      const sequence = await this.fetchSequence();
      void this.loadHistory();
      if (sequence?.nextExpectedDate && !sequence.allClosed) {
        await this.choose(sequence.nextExpectedDate);
      } else {
        this.show(closed);
      }
    } catch (error) {
      this.notify.error(error, 'The day could not be closed.');
    } finally {
      this.busy.set(false);
    }
  }

  // A manager's: the draft entered under the wrong date moved to the day to close next with the
  // reason, which is required; the page then opens that day with all of it.
  protected async migrate(): Promise<void> {
    const to = this.stranded();
    if (!to || !(await this.flushSales())) {
      return;
    }
    const day = this.day()!;
    const reason = await firstValueFrom(
      this.dialog
        .open<ReassignDateDialog, ReassignDateData, string>(ReassignDateDialog, {
          data: { from: day.date, to, invoices: day.invoices.length, payouts: day.payouts.length, hasSales: day.netSales > 0 },
          width: '560px',
          maxWidth: '96vw',
        })
        .afterClosed(),
    );
    if (!reason) {
      return;
    }
    this.busy.set(true);
    try {
      const moved = await firstValueFrom(this.api.reassignDate(day.id, to, reason));
      const invoices = moved.purchaseInvoicesMoved;
      this.notify.info(
        `Moved from ${moved.from} to ${to}${invoices ? `, with ${invoices} draft purchase ${invoices === 1 ? 'invoice' : 'invoices'} paid out of its takings` : ''}. · تم نقل البيانات.`,
      );
      await this.fetchSequence();
      void this.loadHistory();
      await this.choose(to);
    } catch (error) {
      this.notify.error(error, 'The data could not be moved.');
    } finally {
      this.busy.set(false);
    }
  }

  // A manager's: the last closed day undone (its takings, the POS's sales, the invoices posted from
  // it and its payments reversed), a draft again to hand in again.
  protected async undo(): Promise<void> {
    const preview = this.sequence()?.lastClosed;
    if (!preview) {
      return;
    }
    this.busy.set(true);
    try {
      const undone = await this.undoer.undo(preview);
      if (undone) {
        this.show(undone.day);
        this.handedInWarnings.set([]);
        void this.loadHistory();
        await this.fetchSequence();
      }
    } finally {
      this.busy.set(false);
    }
  }

  // Short (عجز) or over (زيادة) by how much, or exact.
  protected varianceLabel(amount: number | null): string {
    if (amount === null || Math.abs(amount) < 0.005) {
      return 'exact · مطابق';
    }
    return `${amount < 0 ? 'short · عجز' : 'over · زيادة'} ${this.company.money(Math.abs(amount))}`;
  }

  // A manager's: the POS's figures opened to correct them, why required.
  protected async unlockSales(): Promise<void> {
    const p = this.day()?.pos;
    const note = await firstValueFrom(
      this.dialog
        .open<SalesOverrideDialog, SalesOverrideData, string>(SalesOverrideDialog, { data: { date: this.date(), shifts: p?.shifts ?? null }, width: '520px', maxWidth: '96vw' })
        .afterClosed(),
    );
    if (note && (await this.run(() => this.api.unlockSales(this.date(), note), 'The sales report could not be unlocked.'))) {
      this.notify.info('Unlocked: correct the figures, then confirm. · تم الفتح للتعديل.');
    }
  }

  // A manager's: the POS's figures back, locked.
  protected async relockSales(): Promise<void> {
    if (await this.run(() => this.api.relockSales(this.date()), 'The sales report could not be locked again.')) {
      this.notify.info("Locked to the POS's figures again. · تمت إعادة القفل.");
    }
  }

  // The day's takings on Financials, filled in from its sales report.
  protected async takings(): Promise<void> {
    if (await this.treasury.enter('RevenueTransfer', { revenueDate: this.date() })) {
      await this.load();
    }
  }

  // The sales as typed, kept: true once they are, or there was nothing to keep.
  private async flushSales(): Promise<boolean> {
    if (this.salesTimer) {
      clearTimeout(this.salesTimer);
      this.salesTimer = null;
    }
    if (!this.salesDirty() || this.locked() || !this.date()) {
      return true;
    }
    const sales = this.sales();
    if ([sales.cashAmount, sales.cardAmount, sales.taxAmount, sales.voidsAmount, sales.openingFloat, sales.discountsAmount ?? null]
      .some((n) => n !== null && (!Number.isFinite(n) || n < 0))) {
      this.salesProblem.set('The float, cash, Visa, tax, voids and discounts are zero or more. · المبالغ صفر أو أكثر.');
      return false;
    }
    // A reason still blank is not sent; their amounts no more than the discounts.
    const reasons = (sales.discountReasons ?? []).filter((r) => r.reason.trim()).map((r) => ({ ...r, reason: r.reason.trim(), amount: Number(r.amount) || 0 }));
    if (reasons.some((r) => r.amount < 0) || reasons.reduce((sum, r) => sum + r.amount, 0) > (sales.discountsAmount ?? 0) + 0.001) {
      this.salesProblem.set('The reasons add up to more than the discounts. · مجموع الأسباب أكبر من الخصومات.');
      return false;
    }
    const date = this.date();
    this.savingSales.set(true);
    try {
      const day = await firstValueFrom(this.api.saveSales(date, { ...sales, notes: sales.notes?.trim() || null, discountReasons: reasons }));
      this.savedSales.set(sales);
      if (this.date() === date) {
        this.day.set(day);
      }
      void this.loadHistory();
      return true;
    } catch (error) {
      this.salesProblem.set(errorMessage(error, 'The sales report could not be saved. · تعذر حفظ الريبورت.'));
      return false;
    } finally {
      this.savingSales.set(false);
    }
  }

  private async run(call: () => ReturnType<EndOfDayApi['submit']>, failed: string): Promise<boolean> {
    this.busy.set(true);
    try {
      this.show(await firstValueFrom(call()), false);
      void this.loadHistory();
      return true;
    } catch (error) {
      this.notify.error(error, failed);
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  // The day as the server has it; its sales into the fields unless some are being typed (keep).
  private show(day: EndOfDay | null, replaceSales = true): void {
    this.day.set(day);
    const sales = day ? salesOf(day) : blankSales();
    if (replaceSales || !this.salesDirty()) {
      this.sales.set(sales);
    }
    this.savedSales.set(sales);
  }

  private async start(): Promise<void> {
    const asked = this.route.snapshot.queryParamMap.get('date');
    const [businessToday, sequence] = await Promise.all([this.businessDay.today(), this.fetchSequence()]);
    const today = sequence?.today ?? businessToday;
    this.today.set(today);
    // The day to close next; every day closed up to today, the last one closed, to look at.
    const next = sequence ? (sequence.allClosed ? sequence.lastClosedDate : sequence.nextExpectedDate) : null;
    this.date.set(asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) && asked <= today ? asked : (next ?? today));
    try {
      const suppliers = await firstValueFrom(this.costing.suppliers());
      this.suppliers.set(
        suppliers.map((s) => ({ id: s.id, name: s.name, kind: 'supplier' as const, detail: [s.contactPerson, s.phone].filter(Boolean).join(' · ') || null })),
      );
    } catch (error) {
      this.error.set(errorMessage(error, 'The suppliers could not be loaded.'));
    }
    try {
      this.openOrders.set(await firstValueFrom(this.costing.purchaseOrders({ open: true })));
    } catch {
      // Not offered: invoices are handed in without an order.
    }
    try {
      const [staff, hr] = await Promise.all([
        firstValueFrom(this.menuSales.staff()),
        firstValueFrom(this.hrStaff.status()).catch(() => ({ linked: false, employeesSyncedAtUtc: null })),
      ]);
      this.employees.set(staff);
      this.hrLinked.set(hr.linked);
    } catch {
      // No staff to choose from: an advance cannot be added, the rest of the day can.
      this.employees.set([]);
    }
    await this.load();
  }

  // Someone added to the staff from an advance's form: on every form's list from now.
  protected staffAdded(e: Employee): void {
    this.employees.update((all) => [...all.filter((x) => x.id !== e.id), e]);
  }

  private async load(): Promise<void> {
    const date = this.date();
    this.loading.set(true);
    try {
      const day = await firstValueFrom(this.api.day(date));
      if (this.date() === date) {
        this.show(day);
      }
    } catch (error) {
      this.error.set(errorMessage(error, 'The end of day could not be loaded.'));
    } finally {
      this.loading.set(false);
    }
    void this.loadHistory();
  }

  private async fetchSequence(): Promise<EndOfDaySequence | null> {
    try {
      const sequence = await firstValueFrom(this.api.sequence());
      this.sequence.set(sequence);
      return sequence;
    } catch {
      // Not known: the server still refuses a day out of order.
      return null;
    }
  }

  // The closing of one date, fetched alone: that day, or none recorded.
  protected async lookUp(date: string): Promise<void> {
    if (!date) {
      return;
    }
    this.lookupDate.set(date);
    this.lookupLoading.set(true);
    this.lookupError.set(null);
    try {
      const days = await firstValueFrom(this.api.days(date, date));
      if (this.lookupDate() === date) {
        this.lookedUp.set(days.find((d) => d.date === date) ?? null);
      }
    } catch (error) {
      if (this.lookupDate() === date) {
        this.lookupError.set(errorMessage(error, 'That day could not be looked up. · تعذر عرض هذا اليوم.'));
      }
    } finally {
      if (this.lookupDate() === date) {
        this.lookupLoading.set(false);
      }
    }
  }

  // After a change: the day looked up, again (nothing is fetched when none was).
  private async loadHistory(): Promise<void> {
    const date = this.lookupDate();
    if (date) {
      await this.lookUp(date);
    }
  }
}

function blankSales(): EndOfDaySales {
  return { cashAmount: null, cardAmount: null, taxAmount: null, voidsAmount: null, notes: '', openingFloat: null, discountsAmount: null, discountReasons: [] };
}

function salesOf(day: EndOfDay): EndOfDaySales {
  return {
    cashAmount: day.cashAmount, cardAmount: day.cardAmount, taxAmount: day.taxAmount, voidsAmount: day.voidsAmount, notes: day.notes ?? '',
    openingFloat: day.openingFloat ?? null, discountsAmount: day.discountsAmount ?? null, discountReasons: day.discountReasons ?? [],
  };
}

function sameSales(a: EndOfDaySales, b: EndOfDaySales): boolean {
  return a.cashAmount === b.cashAmount && a.cardAmount === b.cardAmount && a.taxAmount === b.taxAmount && a.voidsAmount === b.voidsAmount
    && a.openingFloat === b.openingFloat && (a.notes ?? '').trim() === (b.notes ?? '').trim()
    && (a.discountsAmount ?? null) === (b.discountsAmount ?? null) && JSON.stringify(a.discountReasons ?? []) === JSON.stringify(b.discountReasons ?? []);
}

function todayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// The photo of a day handed in, over the page.
export function viewEndOfDayPhoto(dialog: MatDialog, api: EndOfDayApi, date: string, photoId: string, fileName: string): void {
  viewPhoto(dialog, () => api.photo(date, photoId), fileName);
}
