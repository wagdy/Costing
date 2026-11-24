import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DatePick, dateToIso, isoToDate, shiftIso } from './date-pick';

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

@Component({
  imports: [DatePick],
  template: `<app-date-pick [value]="value()" max="2026-11-24" [mark]="mark" [legend]="legend" (valueChange)="picked($event)" />`,
})
class Host {
  readonly value = signal('2026-11-23');
  readonly chosen: string[] = [];
  readonly mark = (iso: string) => (iso === '2026-11-20' ? 'date-mark-done' : iso > '2026-11-20' && iso <= '2026-11-24' ? 'date-mark-open' : null);
  readonly legend = [{ mark: 'date-mark-open', text: 'Not closed yet' }, { mark: 'date-mark-done', text: 'Last closed' }];
  picked(value: string): void {
    this.chosen.push(value);
    this.value.set(value);
  }
}

// One way to pick a day in every browser: steps a day at a time, a calendar on a solid card.
describe('picking a day', () => {
  async function render() {
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const host = fixture.componentInstance;
    const button = (label: string) => el.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;
    const pop = () => document.querySelector('.date-pop');
    return { el, host, settle, button, pop, field: () => el.querySelector<HTMLButtonElement>('button.field')! };
  }

  afterEach(() => document.querySelectorAll('.cdk-overlay-container').forEach((c) => (c.innerHTML = '')));

  it('keeps a day as 2026-11-24 whatever the browser, and steps across months', () => {
    expect(dateToIso(isoToDate('2026-11-24')!)).toBe('2026-11-24');
    expect(isoToDate('24/11/2026')).toBeNull();
    expect([shiftIso('2026-11-30', 1), shiftIso('2026-03-01', -1), shiftIso('2026-12-31', 1)]).toEqual(['2026-12-01', '2026-02-28', '2027-01-01']);
  });

  it('shows the day in one format, and steps a day back or on, never past the latest', async () => {
    const { host, settle, button, field } = await render();
    expect(text(field().querySelector('.value')!)).toBe('Mon 23 Nov 2026');

    button('Previous day').click();
    await settle();
    expect(host.chosen).toEqual(['2026-11-22']);
    button('Next day').click();
    button('Next day').click();
    await settle();
    expect(host.chosen).toEqual(['2026-11-22', '2026-11-23', '2026-11-24']);
    // On the latest day: no step past it.
    expect(button('Next day').disabled).toBe(true);
    button('Next day').click();
    expect(host.chosen).toHaveLength(3);
  });

  it('opens a calendar on the day, a day tapped chosen and the calendar closed, the days after the latest not offered', async () => {
    const { host, settle, field, pop } = await render();
    field().click();
    await settle();
    expect(pop()).not.toBeNull();
    expect(field().getAttribute('aria-expanded')).toBe('true');
    // Its month, a tap from the year view.
    expect(text(pop()!.querySelector('.mat-calendar-period-button')!)).toContain('NOV 2026');
    const cell = (day: number) => [...pop()!.querySelectorAll<HTMLElement>('.mat-calendar-body-cell')].find((c) => text(c) === String(day))!;
    expect(cell(23).classList).toContain('mat-calendar-body-active');
    expect(cell(25).classList).toContain('mat-calendar-body-disabled');
    // The marks, and what they mean.
    expect(cell(20).classList).toContain('date-mark-done');
    expect(cell(22).classList).toContain('date-mark-open');
    expect(cell(19).classList).not.toContain('date-mark-open');
    expect([...pop()!.querySelectorAll('.legend span')].map(text)).toEqual(['Not closed yet', 'Last closed']);

    cell(9).click();
    await settle();
    expect(host.chosen).toEqual(['2026-11-09']);
    expect(pop()).toBeNull();
  });

  it('jumps to another month and year from the calendar’s header', async () => {
    const { settle, field, pop } = await render();
    field().click();
    await settle();
    pop()!.querySelector<HTMLButtonElement>('.mat-calendar-period-button')!.click();
    await settle();
    // The years: 2026 among them, one tap from its months.
    const year = [...pop()!.querySelectorAll<HTMLElement>('.mat-calendar-body-cell')].find((c) => text(c) === '2025')!;
    year.click();
    await settle();
    const march = [...pop()!.querySelectorAll<HTMLElement>('.mat-calendar-body-cell')].find((c) => text(c) === 'MAR')!;
    march.click();
    await settle();
    expect(text(pop()!.querySelector('.mat-calendar-period-button')!)).toContain('MAR 2025');
  });

  it('closes on Escape, nothing chosen', async () => {
    const { host, settle, field, pop } = await render();
    field().click();
    await settle();
    pop()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(pop()).toBeNull();
    expect(host.chosen).toEqual([]);
  });
});
