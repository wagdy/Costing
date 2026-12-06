import { DatePipe } from '@angular/common';
import { Component, OnDestroy, computed, effect, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Observable, firstValueFrom } from 'rxjs';
import { EndOfDayApi, EndOfDayCardSlip } from '../../core/costing/end-of-day.api';
import { MoneyPipe } from '../../core/ui/money.pipe';

export interface CardSlipLightboxData {
  slips: readonly EndOfDayCardSlip[];
  index: number;
  dayCardAmount: number;
  loadBlob: (slipId: string) => Observable<Blob>;
}

// Interactive Lightbox Viewer Modal for auditing printed Visa/Card terminal settlement slips
// against the shift's & day's recorded POS Card revenue (zoom, rotate CW/CCW, prev/next, download).
@Component({
  selector: 'app-card-slip-lightbox',
  imports: [DatePipe, MatButtonModule, MatDialogModule, MatIconModule, MatProgressSpinnerModule, MatTooltipModule, MoneyPipe],
  template: `
    @let slip = current();
    <div class="lb-head">
      <div class="lb-title">
        <mat-icon>credit_card</mat-icon>
        <div>
          <h3>
            Visa Settlement Report <span class="inline-ar">تقرير تسوية الفيزا</span>
            @if (slip.shiftNumber) {
              <span class="pill">Shift #{{ slip.shiftNumber }}</span>
            }
          </h3>
          <small class="muted">
            @if (slip.cashierName) { {{ slip.cashierName }} · }
            {{ slip.capturedAtUtc | date: 'd MMM y, HH:mm' }}
            @if (slip.fileName) { · {{ slip.fileName }} }
          </small>
        </div>
      </div>
      <button mat-icon-button type="button" mat-dialog-close aria-label="Close">
        <mat-icon>close</mat-icon>
      </button>
    </div>

    <!-- Side-by-side POS Card Revenue vs Terminal Slip comparison strip -->
    <div class="compare-strip" data-testid="lightbox-compare">
      <div>
        <span class="label">Day POS Visa Revenue · إيراد الفيزا باليوم</span>
        <strong>{{ data.dayCardAmount | money }}</strong>
      </div>
      <div>
        <span class="label">Shift POS Card · فيزا الوردية</span>
        <strong>{{ slip.expectedCardAmount | money }}</strong>
      </div>
      <div>
        <span class="label">Terminal Slip Total · إجمالي الماكينة</span>
        <strong>{{ slip.terminalTotal !== null ? (slip.terminalTotal | money) : '—' }}</strong>
      </div>
      @if (slip.variance !== null) {
        <div class="var" [class.ok]="slip.variance === 0" [class.bad]="slip.variance !== 0">
          <span class="label">Variance · الفرق</span>
          <strong>{{ slip.variance > 0 ? '+' : '' }}{{ slip.variance | money }}</strong>
        </div>
      }
    </div>

    <div class="lb-toolbar">
      <button mat-icon-button type="button" (click)="zoomOut()" [disabled]="zoom() <= 0.5" matTooltip="Zoom out · تصغير" aria-label="Zoom out">
        <mat-icon>zoom_out</mat-icon>
      </button>
      <span class="zoom-pct">{{ Math.round(zoom() * 100) }}%</span>
      <button mat-icon-button type="button" (click)="zoomIn()" [disabled]="zoom() >= 3" matTooltip="Zoom in · تكبير" aria-label="Zoom in">
        <mat-icon>zoom_in</mat-icon>
      </button>
      <button mat-icon-button type="button" (click)="resetView()" matTooltip="Fit to screen · ملائمة الشاشة" aria-label="Fit to screen">
        <mat-icon>fit_screen</mat-icon>
      </button>
      <span class="sep"></span>
      <button mat-icon-button type="button" (click)="rotateLeft()" matTooltip="Rotate 90° CCW · تدوير يسار" aria-label="Rotate left">
        <mat-icon>rotate_left</mat-icon>
      </button>
      <button mat-icon-button type="button" (click)="rotateRight()" matTooltip="Rotate 90° CW · تدوير يمين" aria-label="Rotate right">
        <mat-icon>rotate_right</mat-icon>
      </button>
      @if (data.slips.length > 1) {
        <span class="sep"></span>
        <button mat-icon-button type="button" (click)="prev()" [disabled]="index() === 0" matTooltip="Previous · السابق" aria-label="Previous slip">
          <mat-icon>chevron_left</mat-icon>
        </button>
        <span class="nav-count">{{ index() + 1 }} / {{ data.slips.length }}</span>
        <button mat-icon-button type="button" (click)="next()" [disabled]="index() >= data.slips.length - 1" matTooltip="Next · التالي" aria-label="Next slip">
          <mat-icon>chevron_right</mat-icon>
        </button>
      }
      <span class="spacer"></span>
      @if (imageUrl(); as url) {
        <a mat-stroked-button [href]="url" [download]="slip.fileName || 'visa-slip.jpg'">
          <mat-icon>download</mat-icon> Download · تحميل
        </a>
      }
    </div>

    <div class="lb-stage">
      @if (loading()) {
        <mat-spinner diameter="36" />
      } @else if (error()) {
        <p class="error">{{ error() }}</p>
      } @else if (imageUrl(); as url) {
        <img [src]="url" [alt]="slip.fileName || 'Visa settlement slip'" [style.transform]="transform()" />
      }
    </div>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-rows: auto auto auto minmax(260px, 68vh);
      width: min(92vw, 960px);
      max-height: 92vh;
      overflow: hidden;
    }
    .lb-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--app-line, #e2e8f0);
    }
    .lb-title {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
      h3 {
        margin: 0;
        font: var(--mat-sys-title-medium);
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
      }
    }
    .pill {
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      font: var(--mat-sys-label-small);
    }
    .compare-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 24px;
      padding: 10px 16px;
      background: var(--mat-sys-surface-container);
      border-bottom: 1px solid var(--app-line, #e2e8f0);
      > div {
        display: grid;
        gap: 2px;
      }
      .label {
        font: var(--mat-sys-label-small);
        color: var(--mat-sys-on-surface-variant);
      }
      strong {
        font: var(--mat-sys-title-small);
        font-variant-numeric: tabular-nums;
      }
      .var.ok strong {
        color: var(--app-ok, #2e7d32);
      }
      .var.bad strong {
        color: var(--mat-sys-error);
      }
    }
    .lb-toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--app-line, #e2e8f0);
      .zoom-pct,
      .nav-count {
        min-width: 44px;
        text-align: center;
        font: var(--mat-sys-label-medium);
        font-variant-numeric: tabular-nums;
      }
      .sep {
        width: 1px;
        height: 22px;
        background: var(--app-line, #e2e8f0);
        margin: 0 4px;
      }
      .spacer {
        flex: 1;
      }
    }
    .lb-stage {
      display: grid;
      place-items: center;
      overflow: auto;
      padding: 16px;
      background: color-mix(in srgb, var(--mat-sys-on-surface) 8%, var(--mat-sys-surface));
      img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
        border-radius: 6px;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.25);
        transition: transform 140ms ease;
      }
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
    }
    .error {
      color: var(--mat-sys-error);
    }
  `,
})
export class CardSlipLightboxDialog implements OnDestroy {
  protected readonly data = inject<CardSlipLightboxData>(MAT_DIALOG_DATA);
  protected readonly Math = Math;

  protected readonly index = signal(Math.max(0, Math.min(this.data.index, this.data.slips.length - 1)));
  protected readonly zoom = signal(1);
  protected readonly rotation = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly imageUrl = signal<string | null>(null);

  protected readonly current = computed(() => this.data.slips[this.index()]);
  protected readonly transform = computed(() => `scale(${this.zoom()}) rotate(${this.rotation()}deg)`);

  private readonly cache = new Map<string, string>();

  constructor() {
    effect(() => {
      const slip = this.current();
      void this.load(slip);
    });
  }

  protected zoomIn(): void {
    this.zoom.update((z) => Math.min(3, Math.round((z + 0.25) * 100) / 100));
  }

  protected zoomOut(): void {
    this.zoom.update((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100));
  }

  protected resetView(): void {
    this.zoom.set(1);
    this.rotation.set(0);
  }

  protected rotateLeft(): void {
    this.rotation.update((r) => (r - 90 + 360) % 360);
  }

  protected rotateRight(): void {
    this.rotation.update((r) => (r + 90) % 360);
  }

  protected prev(): void {
    if (this.index() > 0) {
      this.resetView();
      this.index.update((i) => i - 1);
    }
  }

  protected next(): void {
    if (this.index() < this.data.slips.length - 1) {
      this.resetView();
      this.index.update((i) => i + 1);
    }
  }

  private async load(slip: EndOfDayCardSlip): Promise<void> {
    const cached = this.cache.get(slip.id);
    if (cached) {
      this.imageUrl.set(cached);
      this.error.set(null);
      return;
    }
    this.loading.set(true);
    this.error.set(null);
    this.imageUrl.set(null);
    try {
      const blob = await firstValueFrom(this.data.loadBlob(slip.id));
      const url = URL.createObjectURL(blob);
      this.cache.set(slip.id, url);
      if (this.current().id === slip.id) {
        this.imageUrl.set(url);
      }
    } catch {
      if (this.current().id === slip.id) {
        this.error.set('Could not load Visa settlement slip image. · تعذر تحميل صورة تقرير الفيزا.');
      }
    } finally {
      this.loading.set(false);
    }
  }

  ngOnDestroy(): void {
    for (const url of this.cache.values()) {
      URL.revokeObjectURL(url);
    }
    this.cache.clear();
  }
}

// Embedded panel inside End of Day -> Revenue showing all synced Visa/Card settlement slips
// (thumbnail cards + variance pills + manager override audit warnings + missing-slip reminder).
@Component({
  selector: 'app-eod-card-slips',
  imports: [DatePipe, MatButtonModule, MatIconModule, MoneyPipe],
  template: `
    @if (slips().length > 0 || cardAmount() > 0) {
      <div class="visa-panel" data-testid="eod-visa-slips">
        <div class="vp-head">
          <div class="vp-title">
            <mat-icon>credit_card</mat-icon>
            <strong>Visa Settlement Reports <span class="inline-ar">تقارير تسوية الفيزا</span></strong>
          </div>
          @if (photoSlips().length > 0) {
            <span class="tag ok">{{ photoSlips().length }} {{ photoSlips().length === 1 ? 'slip' : 'slips' }} · مرفق</span>
          }
          @if (overrides().length > 0) {
            <span class="tag bad">{{ overrides().length }} override · تجاوز مدير</span>
          }
        </div>

        @if (slips().length === 0 && cardAmount() > 0) {
          <p class="vp-missing" role="note" data-testid="eod-visa-missing">
            <mat-icon inline aria-hidden="true">info</mat-icon>
            No Visa settlement slip synced yet for this day's {{ cardAmount() | money }} card revenue.
            <span class="inline-ar">لم يتم مزامنة تقرير تسوية الفيزا لهذا اليوم بعد.</span>
          </p>
        }

        @for (ov of overrides(); track ov.id) {
          <div class="vp-override" role="alert" data-testid="eod-visa-override">
            <mat-icon>warning</mat-icon>
            <div>
              <strong>
                @if (ov.shiftNumber) { Shift #{{ ov.shiftNumber }} · }
                Closed without Visa slip (Manager Override)
                <span class="inline-ar">أُغلقت بدون تقرير الفيزا (تجاوز مدير)</span>
              </strong>
              <p>
                POS Card: <strong>{{ ov.expectedCardAmount | money }}</strong>
                @if (ov.overrideByUserName) { · Approved by {{ ov.overrideByUserName }} }
                @if (ov.cashierName) { · Cashier: {{ ov.cashierName }} }
              </p>
              @if (ov.overrideReason) {
                <p class="reason">Reason · السبب: {{ ov.overrideReason }}</p>
              }
            </div>
          </div>
        }

        @if (photoSlips().length > 0) {
          <div class="vp-grid">
            @for (slip of photoSlips(); track slip.id; let i = $index) {
              <button type="button" class="vp-card" (click)="open(i)" [attr.aria-label]="'Open Visa slip ' + (slip.fileName || i + 1)">
                <div class="vp-thumb">
                  @if (thumbs()[slip.id]; as src) {
                    <img [src]="src" [alt]="slip.fileName || 'Visa settlement slip'" />
                  } @else {
                    <mat-icon>receipt_long</mat-icon>
                  }
                  <span class="vp-zoom-hint"><mat-icon>zoom_in</mat-icon></span>
                </div>
                <div class="vp-meta">
                  <div class="vp-row">
                    @if (slip.shiftNumber) {
                      <span class="shift-pill">Shift #{{ slip.shiftNumber }}</span>
                    }
                    @if (slip.cashierName) {
                      <span class="cashier">{{ slip.cashierName }}</span>
                    }
                  </div>
                  <div class="vp-nums">
                    <span>POS: <strong>{{ slip.expectedCardAmount | money }}</strong></span>
                    @if (slip.terminalTotal !== null) {
                      <span>Slip: <strong>{{ slip.terminalTotal | money }}</strong></span>
                    }
                  </div>
                  @if (slip.variance !== null) {
                    <span class="var-pill" [class.ok]="slip.variance === 0" [class.bad]="slip.variance !== 0">
                      {{ slip.variance === 0 ? 'Matched · مطابق' : (slip.variance > 0 ? '+' : '') + (slip.variance | money) }}
                    </span>
                  }
                  <small class="muted">{{ slip.capturedAtUtc | date: 'd MMM, HH:mm' }}</small>
                </div>
              </button>
            }
          </div>
        }
      </div>
    }
  `,
  styles: `
    .visa-panel {
      margin-top: 14px;
      padding: 12px 14px;
      border-radius: 12px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: var(--mat-sys-surface-container-low);
      display: grid;
      gap: 10px;
    }
    .vp-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .vp-title {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font: var(--mat-sys-title-small);
    }
    .tag {
      padding: 2px 8px;
      border-radius: 999px;
      font: var(--mat-sys-label-small);
      &.ok {
        background: color-mix(in srgb, var(--app-ok, #2e7d32) 14%, transparent);
        color: var(--app-ok, #2e7d32);
      }
      &.bad {
        background: color-mix(in srgb, var(--mat-sys-error) 14%, transparent);
        color: var(--mat-sys-error);
      }
    }
    .vp-missing {
      margin: 0;
      padding: 8px 10px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--app-warn, #ed6c02) 10%, transparent);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-small);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .vp-override {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid color-mix(in srgb, var(--mat-sys-error) 45%, transparent);
      background: color-mix(in srgb, var(--mat-sys-error) 8%, var(--mat-sys-surface));
      color: var(--mat-sys-on-surface);
      mat-icon {
        color: var(--mat-sys-error);
        flex: none;
      }
      p {
        margin: 2px 0 0;
        font: var(--mat-sys-body-small);
      }
      .reason {
        font-weight: 500;
      }
    }
    .vp-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
      gap: 10px;
    }
    .vp-card {
      display: flex;
      gap: 10px;
      align-items: stretch;
      text-align: start;
      padding: 8px;
      border-radius: 10px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: var(--mat-sys-surface-container-lowest);
      cursor: pointer;
      color: inherit;
      transition: border-color 120ms ease, box-shadow 120ms ease;
      &:hover {
        border-color: var(--mat-sys-primary);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
      }
    }
    .vp-thumb {
      position: relative;
      width: 72px;
      height: 86px;
      flex: none;
      border-radius: 8px;
      overflow: hidden;
      background: var(--mat-sys-surface-container);
      display: grid;
      place-items: center;
      img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }
      .vp-zoom-hint {
        position: absolute;
        inset-inline-end: 4px;
        bottom: 4px;
        width: 22px;
        height: 22px;
        border-radius: 50%;
        background: rgba(0, 0, 0, 0.6);
        color: #fff;
        display: grid;
        place-items: center;
        mat-icon {
          font-size: 14px;
          width: 14px;
          height: 14px;
        }
      }
    }
    .vp-meta {
      display: grid;
      gap: 4px;
      align-content: start;
      min-width: 0;
      flex: 1;
      font: var(--mat-sys-body-small);
    }
    .vp-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 6px;
    }
    .shift-pill {
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
      font: var(--mat-sys-label-small);
    }
    .cashier {
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .vp-nums {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 10px;
      font-variant-numeric: tabular-nums;
    }
    .var-pill {
      width: fit-content;
      padding: 1px 6px;
      border-radius: 6px;
      font: var(--mat-sys-label-small);
      font-variant-numeric: tabular-nums;
      &.ok {
        background: color-mix(in srgb, var(--app-ok, #2e7d32) 14%, transparent);
        color: var(--app-ok, #2e7d32);
      }
      &.bad {
        background: color-mix(in srgb, var(--mat-sys-error) 14%, transparent);
        color: var(--mat-sys-error);
      }
    }
    .muted {
      color: var(--mat-sys-on-surface-variant);
      font: var(--mat-sys-label-small);
    }
  `,
})
export class EndOfDayCardSlips implements OnDestroy {
  private readonly api = inject(EndOfDayApi);
  private readonly dialog = inject(MatDialog);

  readonly slips = input<readonly EndOfDayCardSlip[]>([]);
  readonly cardAmount = input<number>(0);

  protected readonly photoSlips = computed(() => this.slips().filter((s) => !s.isOverride && s.hasImage));
  protected readonly overrides = computed(() => this.slips().filter((s) => s.isOverride));
  protected readonly thumbs = signal<Record<string, string>>({});

  private readonly requested = new Set<string>();

  constructor() {
    effect(() => {
      for (const slip of this.photoSlips()) {
        if (!this.requested.has(slip.id)) {
          this.requested.add(slip.id);
          void this.loadThumb(slip.id);
        }
      }
    });
  }

  protected open(index: number): void {
    const list = this.photoSlips();
    if (!list.length) return;
    this.dialog.open<CardSlipLightboxDialog, CardSlipLightboxData>(CardSlipLightboxDialog, {
      data: {
        slips: list,
        index,
        dayCardAmount: this.cardAmount(),
        loadBlob: (id) => this.api.cardSlipImage(id),
      },
      maxWidth: '96vw',
      panelClass: 'card-slip-lightbox-panel',
    });
  }

  private async loadThumb(id: string): Promise<void> {
    try {
      const blob = await firstValueFrom(this.api.cardSlipImage(id));
      const url = URL.createObjectURL(blob);
      this.thumbs.update((map) => ({ ...map, [id]: url }));
    } catch {
      this.requested.delete(id);
    }
  }

  ngOnDestroy(): void {
    for (const url of Object.values(this.thumbs())) {
      URL.revokeObjectURL(url);
    }
  }
}
