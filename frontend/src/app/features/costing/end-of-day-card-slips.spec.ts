import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { vi } from 'vitest';
import { EndOfDayApi, EndOfDayCardSlip } from '../../core/costing/end-of-day.api';
import { CardSlipLightboxData, CardSlipLightboxDialog, EndOfDayCardSlips } from './end-of-day-card-slips';

const makeSlip = (overrides: Partial<EndOfDayCardSlip> = {}): EndOfDayCardSlip => ({
  id: 'slip-1',
  externalSlipId: 'ext-1',
  externalShiftId: 'shift-1',
  shiftNumber: 2,
  cashierName: 'Mona',
  expectedCardAmount: 500,
  terminalTotal: 495,
  variance: -5,
  fileName: 'batch-1.jpg',
  contentType: 'image/jpeg',
  sizeBytes: 1234,
  hasImage: true,
  imageUrl: '/api/eod/card-slips/slip-1/image',
  capturedAtUtc: '2026-12-06T00:10:00Z',
  closedAtUtc: '2026-12-06T00:15:00Z',
  isOverride: false,
  overrideReason: null,
  overrideByUserName: null,
  ...overrides,
});

describe('EndOfDayCardSlips', () => {
  const api = {
    cardSlipImage: vi.fn(() => of(new Blob(['img'], { type: 'image/jpeg' }))),
  };
  const dialog = {
    open: vi.fn(),
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    await TestBed.configureTestingModule({
      imports: [EndOfDayCardSlips],
      providers: [
        { provide: EndOfDayApi, useValue: api },
        { provide: MatDialog, useValue: dialog },
      ],
    }).compileComponents();
  });

  it('shows missing-slip reminder when cardAmount > 0 and no slips synced', () => {
    const fixture = TestBed.createComponent(EndOfDayCardSlips);
    fixture.componentRef.setInput('slips', []);
    fixture.componentRef.setInput('cardAmount', 350);
    fixture.detectChanges();

    const missing = fixture.nativeElement.querySelector('[data-testid="eod-visa-missing"]');
    expect(missing).toBeTruthy();
    expect(missing.textContent).toContain('No Visa settlement slip synced yet');
  });

  it('renders synced slips, variance badge, and opens Lightbox on click', () => {
    const fixture = TestBed.createComponent(EndOfDayCardSlips);
    const slip = makeSlip();
    fixture.componentRef.setInput('slips', [slip]);
    fixture.componentRef.setInput('cardAmount', 500);
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector('.vp-card') as HTMLButtonElement;
    expect(card).toBeTruthy();
    expect(card.textContent).toContain('Shift #2');
    expect(card.textContent).toContain('Mona');
    card.click();
    expect(dialog.open).toHaveBeenCalledTimes(1);
  });

  it('renders manager override warning alert', () => {
    const fixture = TestBed.createComponent(EndOfDayCardSlips);
    fixture.componentRef.setInput('slips', [
      makeSlip({
        id: 'ov-1',
        hasImage: false,
        imageUrl: null,
        isOverride: true,
        overrideReason: 'Printer paper jam',
        overrideByUserName: 'Boss',
      }),
    ]);
    fixture.componentRef.setInput('cardAmount', 500);
    fixture.detectChanges();

    const alert = fixture.nativeElement.querySelector('[data-testid="eod-visa-override"]');
    expect(alert).toBeTruthy();
    expect(alert.textContent).toContain('Printer paper jam');
    expect(alert.textContent).toContain('Boss');
  });
});

describe('CardSlipLightboxDialog', () => {
  it('supports zoom, rotate, prev/next navigation and displays POS Card comparison strip', async () => {
    const slips = [
      makeSlip({ id: 's1', shiftNumber: 1, fileName: 'one.jpg' }),
      makeSlip({ id: 's2', shiftNumber: 2, fileName: 'two.jpg', terminalTotal: 500, variance: 0 }),
    ];
    const data: CardSlipLightboxData = {
      slips,
      index: 0,
      dayCardAmount: 1000,
      loadBlob: () => of(new Blob(['img'], { type: 'image/jpeg' })),
    };

    await TestBed.configureTestingModule({
      imports: [CardSlipLightboxDialog],
      providers: [{ provide: MAT_DIALOG_DATA, useValue: data }],
    }).compileComponents();

    const fixture = TestBed.createComponent(CardSlipLightboxDialog);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="lightbox-compare"]')?.textContent).toContain('Day POS Visa Revenue');
    expect(el.querySelector('.nav-count')?.textContent?.trim()).toBe('1 / 2');

    // Zoom in
    (el.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('.zoom-pct')?.textContent?.trim()).toBe('125%');

    // Rotate CW
    (el.querySelector('button[aria-label="Rotate right"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const img = el.querySelector('.lb-stage img') as HTMLImageElement;
    expect(img.style.transform).toContain('rotate(90deg)');

    // Next slip resets zoom/rotation
    (el.querySelector('button[aria-label="Next slip"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('.nav-count')?.textContent?.trim()).toBe('2 / 2');
    expect(el.querySelector('.zoom-pct')?.textContent?.trim()).toBe('100%');
  });
});
