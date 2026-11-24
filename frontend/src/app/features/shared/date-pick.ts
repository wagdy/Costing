import { CdkConnectedOverlay, CdkOverlayOrigin, ConnectedPosition } from '@angular/cdk/overlay';
import { DatePipe } from '@angular/common';
import { Component, afterNextRender, computed, inject, Injector, input, linkedSignal, output, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MatCalendar, MatCalendarCellClassFunction } from '@angular/material/datepicker';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';

// A day as the app keeps it (2026-11-24) and as the calendar does (a Date at midnight, local).
export function isoToDate(iso: string | null | undefined): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
}

export function dateToIso(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function shiftIso(iso: string, days: number): string {
  const date = isoToDate(iso)!;
  date.setDate(date.getDate() + days);
  return dateToIso(date);
}

// A day picked the same way in every browser, never the browser's own date field (a segmented
// field in one, a wheel in another): the day before and after a tap away (never past max), and the
// day itself shown as "Tue 24 Nov 2026" on a button that opens a calendar on a solid card, with its
// month and year a tap from changing. A day can be marked on the calendar (mark: a class for it, as
// a closing recorded or not); the legend says what each mark means.
@Component({
  selector: 'app-date-pick',
  imports: [CdkConnectedOverlay, CdkOverlayOrigin, DatePipe, MatButtonModule, MatCalendar, MatIconModule, MatTooltipModule],
  providers: [provideNativeDateAdapter()],
  template: `
    <div class="date-pick" role="group" [attr.aria-label]="label()">
      <button mat-icon-button type="button" class="step prev" (click)="step(-1)" [disabled]="!canStep(-1)"
        aria-label="Previous day · اليوم السابق" matTooltip="Previous day · اليوم السابق">
        <mat-icon>chevron_left</mat-icon>
      </button>
      <button type="button" class="field" cdkOverlayOrigin #origin="cdkOverlayOrigin" (click)="toggle()" aria-haspopup="dialog"
        [attr.aria-expanded]="open()" [attr.aria-label]="label() + ': ' + (value() ? (value() | date: 'EEEE d MMMM y') : 'none') + '. Open the calendar'">
        <mat-icon>calendar_month</mat-icon>
        <span class="value">{{ value() ? (value() | date: 'EEE d MMM y') : 'Pick a date · اختر تاريخًا' }}</span>
        <mat-icon class="chev">expand_more</mat-icon>
      </button>
      <button mat-icon-button type="button" class="step next" (click)="step(1)" [disabled]="!canStep(1)"
        aria-label="Next day · اليوم التالي" matTooltip="Next day · اليوم التالي">
        <mat-icon>chevron_right</mat-icon>
      </button>
    </div>

    <ng-template cdkConnectedOverlay [cdkConnectedOverlayOrigin]="origin" [cdkConnectedOverlayOpen]="open()" [cdkConnectedOverlayPositions]="positions"
      [cdkConnectedOverlayPush]="true" (overlayOutsideClick)="close()" (detach)="close()" (overlayKeydown)="keydown($event)">
      <div class="date-pop" role="dialog" [attr.aria-label]="label() + ' · ' + 'Calendar'">
        <mat-calendar #calendar [startAt]="startAt()" [selected]="selected()" [minDate]="minDate()" [maxDate]="maxDate()" [dateClass]="cellClass"
          (selectedChange)="pick($event)" />
        @if (legend().length) {
          <div class="legend">
            @for (l of legend(); track l.mark) {
              <span><i class="dot" [class]="l.mark"></i> {{ l.text }}</span>
            }
          </div>
        }
      </div>
    </ng-template>
  `,
  styles: `
    :host {
      display: inline-block;
    }
    .date-pick {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }
    .field {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      min-width: 210px;
      height: 44px;
      padding: 0 10px 0 12px;
      border: 1px solid var(--mat-sys-outline);
      border-radius: 10px;
      background: var(--mat-sys-surface-container-lowest, #fff);
      color: var(--mat-sys-on-surface);
      font: var(--mat-sys-body-large);
      font-variant-numeric: tabular-nums;
      cursor: pointer;
    }
    .field:hover,
    .field[aria-expanded='true'] {
      border-color: var(--mat-sys-primary);
    }
    .field:focus-visible {
      outline: 2px solid var(--mat-sys-primary);
      outline-offset: 2px;
    }
    .field .value {
      flex: 1;
      text-align: start;
      white-space: nowrap;
    }
    .field mat-icon {
      color: var(--mat-sys-on-surface-variant);
    }
    .date-pop {
      width: 300px;
      padding: 4px 4px 8px;
      border: 1px solid var(--mat-sys-outline-variant);
      border-radius: 16px;
      background: var(--mat-sys-surface-container-lowest, #fff);
      box-shadow: 0 12px 32px rgb(15 23 42 / 18%);
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 4px 12px;
      padding: 4px 12px 0;
      font-size: 12px;
      color: var(--mat-sys-on-surface-variant);
    }
    .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      vertical-align: middle;
      background: currentColor;
    }
    .dot.date-mark-open {
      background: #f59e0b;
    }
    .dot.date-mark-done {
      background: #16a34a;
    }
  `,
})
export class DatePick {
  private readonly injector = inject(Injector);

  // The day, as 2026-11-24 ('' for none), and the days it may go back and forward to.
  readonly value = input('');
  readonly max = input<string | null>(null);
  readonly min = input<string | null>(null);
  readonly label = input('Date · التاريخ');
  // A day's mark on the calendar (a class: date-mark-open, date-mark-done), and what each means.
  readonly mark = input<(iso: string) => string | null>(() => null);
  readonly legend = input<{ mark: string; text: string }[]>([]);
  readonly valueChange = output<string>();

  protected readonly open = signal(false);
  private readonly calendar = viewChild<MatCalendar<Date>>('calendar');

  protected readonly selected = computed(() => isoToDate(this.value()));
  protected readonly maxDate = computed(() => isoToDate(this.max()));
  protected readonly minDate = computed(() => isoToDate(this.min()));
  // The calendar opens on the day chosen, else on the latest it may show.
  protected readonly startAt = computed(() => this.selected() ?? this.maxDate() ?? new Date());

  // Below the field, or above it near the bottom of the screen.
  protected readonly positions: ConnectedPosition[] = [
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
    { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -6 },
  ];

  // The calendar's days as marked (its month view only).
  protected readonly cellClass: MatCalendarCellClassFunction<Date> = (date, view) => (view === 'month' ? (this.mark()(dateToIso(date)) ?? '') : '');

  // The day a step counts from: the one shown (with none yet, the latest it may show, today), and
  // the one just stepped to before the page shows it, so two quick taps make two days.
  private readonly base = linkedSignal(() => this.value() || this.max() || '');

  protected canStep(days: number): boolean {
    const base = this.base();
    if (!base) return false;
    const next = shiftIso(base, days);
    const max = this.max();
    const min = this.min();
    return (!max || next <= max) && (!min || next >= min);
  }

  protected step(days: number): void {
    if (!this.canStep(days)) return;
    const next = shiftIso(this.base(), days);
    this.base.set(next);
    this.valueChange.emit(next);
  }

  protected toggle(): void {
    if (this.open()) {
      this.close();
      return;
    }
    this.open.set(true);
    // The day chosen focused, for the arrow keys.
    afterNextRender(() => this.calendar()?.focusActiveCell(), { injector: this.injector });
  }

  protected close(): void {
    this.open.set(false);
  }

  protected keydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    }
  }

  protected pick(date: Date | null): void {
    if (!date) return;
    this.close();
    this.valueChange.emit(dateToIso(date));
  }
}
