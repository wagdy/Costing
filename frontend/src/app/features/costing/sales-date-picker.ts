import { Component, ElementRef, computed, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';

export type SalesDatePresetKey =
  | 'today'
  | 'yesterday'
  | 'last7'
  | 'last14'
  | 'last30'
  | 'thisMonth'
  | 'lastMonth'
  | 'thisQuarter'
  | 'ytd';

export interface SalesDateRange {
  from: string;
  to: string;
}

export interface SalesDatePreset {
  key: SalesDatePresetKey;
  en: string;
  ar: string;
  shortEn?: string;
  range: (today: string) => SalesDateRange;
}

const enMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const arMonths = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const arDigits = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

export function toArabicDigits(value: number | string): string {
  return String(value).replace(/\d/g, (d) => arDigits[Number(d)]);
}

function parseIso(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0);
}

export function formatIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function isValidIso(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso);
}

export function shiftIsoDays(iso: string, days: number): string {
  const d = parseIso(iso);
  d.setDate(d.getDate() + days);
  return formatIso(d);
}

export function countDaysInclusive(from: string, to: string): number {
  if (!isValidIso(from) || !isValidIso(to) || from > to) return 0;
  const a = parseIso(from);
  const b = parseIso(to);
  return Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1;
}

function daysInMonth(year: number, monthIndex0: number): number {
  return new Date(year, monthIndex0 + 1, 0, 12, 0, 0).getDate();
}

function isFullCalendarMonth(from: string, to: string): boolean {
  if (!isValidIso(from) || !isValidIso(to)) return false;
  const a = parseIso(from);
  const b = parseIso(to);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === 1 &&
    b.getDate() === daysInMonth(b.getFullYear(), b.getMonth())
  );
}

/** Shifts a date range backward (-1) or forward (+1) by its active span (or full calendar month), never past today. */
export function shiftDateRange(from: string, to: string, direction: -1 | 1, today: string): SalesDateRange {
  if (!isValidIso(from) || !isValidIso(to) || !isValidIso(today)) {
    return { from, to };
  }
  if (direction === 1 && to >= today) {
    return { from, to };
  }

  // Full calendar month steps month-by-month cleanly.
  if (isFullCalendarMonth(from, to)) {
    const a = parseIso(from);
    const targetYear = a.getFullYear();
    const targetMonth = a.getMonth() + direction;
    const first = new Date(targetYear, targetMonth, 1, 12, 0, 0);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12, 0, 0);
    const nextFrom = formatIso(first);
    const nextTo = formatIso(last);
    if (direction === 1 && nextFrom > today) {
      return { from, to };
    }
    return { from: nextFrom, to: nextTo > today ? today : nextTo };
  }

  const span = Math.max(1, countDaysInclusive(from, to));
  if (direction === -1) {
    return {
      from: shiftIsoDays(from, -span),
      to: shiftIsoDays(to, -span),
    };
  }

  const candidateTo = shiftIsoDays(to, span);
  if (candidateTo > today) {
    return {
      from: shiftIsoDays(today, -(span - 1)),
      to: today,
    };
  }
  return {
    from: shiftIsoDays(from, span),
    to: candidateTo,
  };
}

/** Computes the immediately preceding equal-length comparison window (matching backend SalesAnalyticsService). */
export function computeComparisonRange(from: string, to: string): SalesDateRange | null {
  if (!isValidIso(from) || !isValidIso(to) || from > to) return null;
  const span = countDaysInclusive(from, to);
  return {
    from: shiftIsoDays(from, -span),
    to: shiftIsoDays(from, -1),
  };
}

export function formatHumanRange(from: string, to: string, includeYear = true): string {
  if (!isValidIso(from) || !isValidIso(to)) return '';
  const a = parseIso(from);
  const b = parseIso(to);
  const aStr = `${a.getDate()} ${enMonths[a.getMonth()]}`;
  const bStr = `${b.getDate()} ${enMonths[b.getMonth()]}`;
  if (from === to) {
    return includeYear ? `${aStr} ${a.getFullYear()}` : aStr;
  }
  if (a.getFullYear() !== b.getFullYear()) {
    return `${aStr} ${a.getFullYear()} – ${bStr} ${b.getFullYear()}`;
  }
  return includeYear ? `${aStr} – ${bStr} ${b.getFullYear()}` : `${aStr} – ${bStr}`;
}

export function formatArabicRange(from: string, to: string, includeYear = false): string {
  if (!isValidIso(from) || !isValidIso(to)) return '';
  const a = parseIso(from);
  const b = parseIso(to);
  const aStr = `${toArabicDigits(a.getDate())} ${arMonths[a.getMonth()]}`;
  const bStr = `${toArabicDigits(b.getDate())} ${arMonths[b.getMonth()]}`;
  if (from === to) {
    return includeYear ? `${aStr} ${toArabicDigits(a.getFullYear())}` : aStr;
  }
  if (a.getFullYear() !== b.getFullYear()) {
    return `${aStr} ${toArabicDigits(a.getFullYear())} – ${bStr} ${toArabicDigits(b.getFullYear())}`;
  }
  return includeYear ? `${aStr} – ${bStr} ${toArabicDigits(b.getFullYear())}` : `${aStr} – ${bStr}`;
}

export function formatDurationBadge(days: number): { en: string; ar: string } {
  const n = Math.max(0, days);
  const en = n === 1 ? '1 day' : `${n} days`;
  const ar = n === 1 ? 'يوم واحد' : n === 2 ? 'يومان' : n <= 10 ? `${toArabicDigits(n)} أيام` : `${toArabicDigits(n)} يوم`;
  return { en, ar };
}

export const salesDatePresets: readonly SalesDatePreset[] = [
  {
    key: 'today',
    en: 'Today',
    ar: 'اليوم',
    shortEn: 'Today',
    range: (t) => ({ from: t, to: t }),
  },
  {
    key: 'yesterday',
    en: 'Yesterday',
    ar: 'أمس',
    range: (t) => {
      const y = shiftIsoDays(t, -1);
      return { from: y, to: y };
    },
  },
  {
    key: 'last7',
    en: 'Last 7 Days',
    ar: 'آخر ٧ أيام',
    shortEn: '7D',
    range: (t) => ({ from: shiftIsoDays(t, -6), to: t }),
  },
  {
    key: 'last14',
    en: 'Last 14 Days',
    ar: 'آخر ١٤ يوم',
    range: (t) => ({ from: shiftIsoDays(t, -13), to: t }),
  },
  {
    key: 'last30',
    en: 'Last 30 Days',
    ar: 'آخر ٣٠ يوم',
    shortEn: '30D',
    range: (t) => ({ from: shiftIsoDays(t, -29), to: t }),
  },
  {
    key: 'thisMonth',
    en: 'This Month',
    ar: 'هذا الشهر',
    shortEn: 'This Month',
    range: (t) => ({ from: `${t.slice(0, 8)}01`, to: t }),
  },
  {
    key: 'lastMonth',
    en: 'Last Month',
    ar: 'الشهر الماضي',
    range: (t) => {
      const d = parseIso(t);
      const first = new Date(d.getFullYear(), d.getMonth() - 1, 1, 12, 0, 0);
      const last = new Date(d.getFullYear(), d.getMonth(), 0, 12, 0, 0);
      return { from: formatIso(first), to: formatIso(last) };
    },
  },
  {
    key: 'thisQuarter',
    en: 'This Quarter',
    ar: 'هذا الربع',
    range: (t) => {
      const d = parseIso(t);
      const qMonth = Math.floor(d.getMonth() / 3) * 3;
      const first = new Date(d.getFullYear(), qMonth, 1, 12, 0, 0);
      return { from: formatIso(first), to: t };
    },
  },
  {
    key: 'ytd',
    en: 'Year to Date',
    ar: 'منذ بداية العام',
    range: (t) => ({ from: `${t.slice(0, 4)}-01-01`, to: t }),
  },
];

// Smart executive date range control: ‹ / › period steppers, human-readable range trigger with
// duration pill, and a popover with 9 bilingual quick presets + validated custom range inputs.
@Component({
  selector: 'app-sales-date-picker',
  imports: [FormsModule, MatButtonModule, MatIconModule, MatTooltipModule],
  host: {
    '(document:pointerdown)': 'onDocumentPointerDown($event)',
    '(document:keydown.escape)': 'closePopover()',
  },
  template: `
    <div class="picker-shell">
      <div class="stepper-group" role="group" aria-label="Date range navigation">
        <button
          type="button"
          class="step-btn"
          (click)="step(-1)"
          [disabled]="!canStepBack()"
          aria-label="Previous period"
          matTooltip="Previous period · الفترة السابقة"
        >
          <mat-icon>chevron_left</mat-icon>
        </button>

        <button
          type="button"
          class="range-trigger"
          [class.open]="open()"
          (click)="togglePopover()"
          [attr.aria-expanded]="open()"
          aria-haspopup="dialog"
          aria-label="Choose date range"
        >
          <mat-icon class="cal-icon">calendar_month</mat-icon>
          <span class="range-text">{{ displayLabel() }}</span>
          @if (durationBadge(); as dur) {
            <span class="duration-pill">
              {{ dur.en }} <span class="sep">·</span> <span lang="ar">{{ dur.ar }}</span>
            </span>
          }
          <mat-icon class="chev" [class.flipped]="open()">expand_more</mat-icon>
        </button>

        <button
          type="button"
          class="step-btn"
          (click)="step(1)"
          [disabled]="!canStepForward()"
          aria-label="Next period"
          matTooltip="Next period · الفترة التالية"
        >
          <mat-icon>chevron_right</mat-icon>
        </button>
      </div>

      @if (open()) {
        <section class="popover" role="dialog" aria-label="Select date range">
          <div class="pop-section">
            <div class="pop-heading">
              <span>Quick Presets</span>
              <span class="ar" lang="ar">فترات جاهزة</span>
            </div>
            <div class="preset-grid">
              @for (p of presets; track p.key) {
                <button
                  type="button"
                  class="preset-tile"
                  [class.active]="activePresetKey() === p.key"
                  (click)="pickPreset(p)"
                >
                  <span class="p-en">{{ p.en }}</span>
                  <span class="p-ar" lang="ar">{{ p.ar }}</span>
                </button>
              }
            </div>
          </div>

          <div class="pop-divider"></div>

          <div class="pop-section">
            <div class="pop-heading">
              <span>Custom Range</span>
              <span class="ar" lang="ar">فترة مخصصة</span>
            </div>
            <div class="custom-inputs">
              <label class="date-field">
                <span>From <small lang="ar">من</small></span>
                <input
                  type="date"
                  [ngModel]="draftFrom()"
                  (ngModelChange)="draftFrom.set($event)"
                  [max]="today() || null"
                  aria-label="Custom start date"
                />
              </label>
              <label class="date-field">
                <span>To <small lang="ar">إلى</small></span>
                <input
                  type="date"
                  [ngModel]="draftTo()"
                  (ngModelChange)="draftTo.set($event)"
                  [max]="today() || null"
                  aria-label="Custom end date"
                />
              </label>
            </div>

            @if (draftError(); as err) {
              <p class="draft-error" role="alert">{{ err }}</p>
            } @else if (draftPreview(); as prev) {
              <div class="draft-preview">
                <span class="preview-days">{{ prev.duration.en }} · <span lang="ar">{{ prev.duration.ar }}</span></span>
                @if (prev.comparison) {
                  <span class="preview-cmp">
                    vs. {{ prev.comparison.en }} · <span lang="ar">{{ prev.comparison.ar }}</span>
                  </span>
                }
              </div>
            }

            <div class="pop-actions">
              <button mat-button type="button" (click)="closePopover()">Cancel · إلغاء</button>
              <button
                mat-flat-button
                type="button"
                class="apply-btn"
                [disabled]="!canApplyDraft()"
                (click)="applyDraft()"
              >
                Apply · تطبيق
              </button>
            </div>
          </div>
        </section>
      }
    </div>
  `,
  styles: `
    :host {
      display: inline-block;
      position: relative;
      max-width: 100%;
    }
    .picker-shell {
      position: relative;
      display: inline-flex;
      max-width: 100%;
    }
    .stepper-group {
      display: inline-flex;
      align-items: stretch;
      border-radius: 12px;
      border: 1px solid var(--app-line-strong, #cbd5e1);
      background: #fff;
      box-shadow: 0 1px 2px rgb(15 23 42 / 6%);
      overflow: hidden;
      max-width: 100%;
      transition: border-color 140ms ease, box-shadow 140ms ease;

      &:focus-within {
        border-color: var(--app-indigo-500, #6366f1);
        box-shadow: 0 0 0 3px rgb(99 102 241 / 14%);
      }
    }
    .step-btn {
      display: inline-grid;
      place-items: center;
      width: 36px;
      min-height: 40px;
      padding: 0;
      border: 0;
      background: var(--app-slate-50, #f8fafc);
      color: var(--app-slate-700, #334155);
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease;

      &:first-child {
        border-inline-end: 1px solid var(--app-line, #e2e8f0);
      }
      &:last-child {
        border-inline-start: 1px solid var(--app-line, #e2e8f0);
      }
      &:hover:not(:disabled) {
        background: var(--app-indigo-50, #eef2ff);
        color: var(--app-indigo-700, #4338ca);
      }
      &:disabled {
        opacity: 0.38;
        cursor: not-allowed;
      }
      mat-icon {
        width: 20px;
        height: 20px;
        font-size: 20px;
      }
    }
    :host-context([dir='rtl']) .step-btn mat-icon {
      transform: scaleX(-1);
    }
    .range-trigger {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-height: 40px;
      padding: 6px 12px;
      border: 0;
      background: #fff;
      color: var(--app-slate-900, #0f172a);
      font: var(--mat-sys-label-large);
      font-weight: 650;
      cursor: pointer;
      white-space: nowrap;
      min-width: 0;
      transition: background-color 140ms ease;

      &:hover,
      &.open {
        background: var(--app-slate-50, #f8fafc);
      }
      .cal-icon {
        width: 18px;
        height: 18px;
        font-size: 18px;
        color: var(--app-indigo-600, #4f46e5);
        flex: none;
      }
      .range-text {
        font-variant-numeric: tabular-nums;
        letter-spacing: -0.01em;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .duration-pill {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 2px 9px;
        border-radius: 999px;
        background: var(--app-indigo-50, #eef2ff);
        color: var(--app-indigo-700, #4338ca);
        font-size: 11.5px;
        font-weight: 700;
        flex: none;
        .sep {
          opacity: 0.55;
        }
      }
      .chev {
        width: 18px;
        height: 18px;
        font-size: 18px;
        color: var(--app-slate-500, #64748b);
        flex: none;
        transition: transform 160ms ease;
        &.flipped {
          transform: rotate(180deg);
          color: var(--app-indigo-600, #4f46e5);
        }
      }
    }

    /* Smart Popover Panel */
    .popover {
      position: absolute;
      top: calc(100% + 8px);
      inset-inline-start: 0;
      z-index: 35;
      width: min(440px, 92vw);
      padding: 16px;
      border-radius: 16px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: #fff;
      box-shadow: 0 20px 40px -12px rgb(15 23 42 / 24%), 0 4px 12px -4px rgb(15 23 42 / 10%);
      animation: pop-in 150ms cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    @keyframes pop-in {
      from {
        opacity: 0;
        transform: translateY(-4px) scale(0.985);
      }
    }
    .pop-heading {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 10px;
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--app-slate-500, #64748b);
      .ar {
        text-transform: none;
        letter-spacing: 0;
        font-weight: 600;
        direction: rtl;
        unicode-bidi: isolate;
      }
    }
    .preset-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 6px;
    }
    .preset-tile {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 8px 11px;
      border-radius: 10px;
      border: 1px solid var(--app-line, #e2e8f0);
      background: var(--app-slate-50, #f8fafc);
      color: var(--app-slate-800, #1e293b);
      cursor: pointer;
      text-align: start;
      transition: background-color 130ms ease, border-color 130ms ease, color 130ms ease, box-shadow 130ms ease;

      .p-en {
        font-size: 12.5px;
        font-weight: 650;
      }
      .p-ar {
        font-size: 11.5px;
        color: var(--app-slate-500, #64748b);
        direction: rtl;
        unicode-bidi: isolate;
      }
      &:hover {
        background: var(--app-indigo-50, #eef2ff);
        border-color: var(--app-indigo-200, #c7d2fe);
        color: var(--app-indigo-700, #4338ca);
      }
      &.active {
        background: linear-gradient(135deg, #4f46e5, #4338ca);
        border-color: #4338ca;
        color: #fff;
        box-shadow: 0 3px 10px rgb(79 70 229 / 25%);
        .p-ar {
          color: rgb(255 255 255 / 86%);
        }
      }
    }
    .pop-divider {
      height: 1px;
      margin: 14px 0;
      background: var(--app-line, #e2e8f0);
    }
    .custom-inputs {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .date-field {
      display: grid;
      gap: 4px;
      span {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        font-size: 12px;
        font-weight: 600;
        color: var(--app-slate-700, #334155);
        small {
          color: var(--app-slate-500, #64748b);
          font-weight: 500;
        }
      }
      input[type='date'] {
        width: 100%;
        box-sizing: border-box;
        height: 38px;
        padding: 0 10px;
        border-radius: 10px;
        border: 1px solid var(--app-line-strong, #cbd5e1);
        background: #fff;
        color: var(--app-slate-900, #0f172a);
        font: inherit;
        font-size: 13px;
        font-variant-numeric: tabular-nums;
        &:focus {
          outline: none;
          border-color: var(--app-indigo-500, #6366f1);
          box-shadow: 0 0 0 3px rgb(99 102 241 / 14%);
        }
      }
    }
    .draft-error {
      margin: 8px 0 0;
      padding: 6px 10px;
      border-radius: 8px;
      background: #fde7e7;
      color: #b3261e;
      font-size: 12px;
      font-weight: 600;
    }
    .draft-preview {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-top: 10px;
      padding: 8px 10px;
      border-radius: 10px;
      background: var(--app-slate-50, #f8fafc);
      border: 1px solid var(--app-line, #e2e8f0);
      font-size: 12px;
      .preview-days {
        font-weight: 700;
        color: var(--app-indigo-700, #4338ca);
      }
      .preview-cmp {
        color: var(--app-slate-600, #475569);
      }
    }
    .pop-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 12px;
    }
    .apply-btn {
      background: #4f46e5;
      color: #fff;
    }

    @media (max-width: 599.98px) {
      .range-trigger {
        padding: 6px 8px;
        gap: 6px;
        .duration-pill {
          display: none;
        }
      }
      .preset-grid,
      .custom-inputs {
        grid-template-columns: 1fr;
      }
    }
  `,
})
export class SalesDatePicker {
  private readonly host = inject(ElementRef<HTMLElement>);

  readonly from = input.required<string>();
  readonly to = input.required<string>();
  readonly today = input.required<string>();
  readonly rangeChange = output<SalesDateRange>();

  protected readonly presets = salesDatePresets;
  protected readonly open = signal(false);
  protected readonly draftFrom = signal('');
  protected readonly draftTo = signal('');

  constructor() {
    effect(() => {
      const f = this.from();
      const t = this.to();
      if (!this.open()) {
        this.draftFrom.set(f);
        this.draftTo.set(t);
      }
    });
  }

  protected readonly displayLabel = computed(() => {
    const f = this.from();
    const t = this.to();
    return isValidIso(f) && isValidIso(t) ? formatHumanRange(f, t, true) : 'Select dates';
  });

  protected readonly durationBadge = computed(() => {
    const days = countDaysInclusive(this.from(), this.to());
    return days > 0 ? formatDurationBadge(days) : null;
  });

  protected readonly activePresetKey = computed<SalesDatePresetKey | null>(() => {
    const t = this.today();
    const f = this.from();
    const to = this.to();
    if (!isValidIso(t) || !isValidIso(f) || !isValidIso(to)) return null;
    for (const p of this.presets) {
      const r = p.range(t);
      if (r.from === f && r.to === to) return p.key;
    }
    return null;
  });

  protected readonly canStepBack = computed(() => isValidIso(this.from()) && isValidIso(this.to()));
  protected readonly canStepForward = computed(() => {
    const t = this.today();
    const to = this.to();
    return isValidIso(t) && isValidIso(to) && to < t;
  });

  protected readonly draftError = computed<string | null>(() => {
    const f = this.draftFrom();
    const t = this.draftTo();
    if (!isValidIso(f) || !isValidIso(t)) return 'Choose valid start and end dates · اختر تاريخ بداية ونهاية صحيحين.';
    if (f > t) return 'Start date must be on or before end date · تاريخ البداية يجب أن يسبق أو يساوي النهاية.';
    if (countDaysInclusive(f, t) > 366) return 'Select up to 366 days at most · الحد الأقصى ٣٦٦ يوماً.';
    return null;
  });

  protected readonly canApplyDraft = computed(() => this.draftError() === null);

  protected readonly draftPreview = computed(() => {
    if (this.draftError() !== null) return null;
    const f = this.draftFrom();
    const t = this.draftTo();
    const days = countDaysInclusive(f, t);
    const cmp = computeComparisonRange(f, t);
    return {
      duration: formatDurationBadge(days),
      comparison: cmp
        ? { en: formatHumanRange(cmp.from, cmp.to, false), ar: formatArabicRange(cmp.from, cmp.to, false) }
        : null,
    };
  });

  protected togglePopover(): void {
    const next = !this.open();
    if (next) {
      this.draftFrom.set(this.from());
      this.draftTo.set(this.to());
    }
    this.open.set(next);
  }

  protected closePopover(): void {
    this.open.set(false);
  }

  protected onDocumentPointerDown(event: Event): void {
    if (!this.open()) return;
    const target = event.target as Node | null;
    if (target && !this.host.nativeElement.contains(target)) {
      this.open.set(false);
    }
  }

  protected step(direction: -1 | 1): void {
    const next = shiftDateRange(this.from(), this.to(), direction, this.today());
    if (next.from !== this.from() || next.to !== this.to()) {
      this.rangeChange.emit(next);
    }
  }

  protected pickPreset(preset: SalesDatePreset): void {
    const t = this.today();
    if (!isValidIso(t)) return;
    const next = preset.range(t);
    this.draftFrom.set(next.from);
    this.draftTo.set(next.to);
    this.open.set(false);
    this.rangeChange.emit(next);
  }

  protected applyDraft(): void {
    if (!this.canApplyDraft()) return;
    const next = { from: this.draftFrom(), to: this.draftTo() };
    this.open.set(false);
    this.rangeChange.emit(next);
  }
}
