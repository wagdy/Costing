import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { PhotoSource } from './end-of-day-photo';
import { InvoiceWorkspace } from './invoice-workspace';

@Component({
  imports: [InvoiceWorkspace],
  template: `
    <app-invoice-workspace [photo]="photo()" fileName="receipt.jpg" [photoShown]="shown()">
      <div class="lines">The lines</div>
    </app-invoice-workspace>
  `,
})
class Host {
  readonly photo = signal<PhotoSource | null>(new File([new Uint8Array([0xff, 0xd8])], 'receipt.jpg', { type: 'image/jpeg' }));
  readonly shown = signal(true);
}

// The invoice workspace: the receipt's photo on the left on its dark canvas, the lines on the right,
// side by side in one fixed height; the photo hidden (or none), the lines take the whole width.
describe('the invoice workspace', () => {
  async function render() {
    URL.createObjectURL = vi.fn(() => 'blob:receipt');
    URL.revokeObjectURL = vi.fn();
    TestBed.configureTestingModule({ providers: [{ provide: MatDialog, useValue: { open: vi.fn() } }] });
    const fixture = TestBed.createComponent(Host);
    await fixture.whenStable();
    fixture.detectChanges();
    const settle = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    return { fixture, el: fixture.nativeElement as HTMLElement, host: fixture.componentInstance, settle };
  }

  it('puts the photo, on its canvas, beside the lines, and gives the lines the width when it is hidden or there is none', async () => {
    const { el, host, settle } = await render();
    await settle();
    const split = el.querySelector('.split')!;
    expect(split.classList.contains('with-photo')).toBe(true);
    expect(el.querySelector('.photo-pane app-photo-viewer')!.classList.contains('canvas')).toBe(true);
    expect(el.querySelector('.lines-pane .lines')!.textContent).toBe('The lines');
    expect(el.querySelector('.photo-pane + .lines-pane')).not.toBeNull();

    host.shown.set(false);
    await settle();
    expect(el.querySelector('.photo-pane')).toBeNull();
    expect(split.classList.contains('with-photo')).toBe(false);
    expect(el.querySelector('.lines-pane .lines')).not.toBeNull();

    host.shown.set(true);
    host.photo.set(null);
    await settle();
    expect(el.querySelector('.photo-pane')).toBeNull();
  });

  it('zooms the photo with the wheel over it, without scrolling the page, and back by the buttons', async () => {
    const { el, settle } = await render();
    await vi.waitFor(async () => {
      await settle();
      expect(el.querySelector('.stage img')).not.toBeNull();
    });
    const level = () => el.querySelector('.level')!.textContent!.trim();
    expect(level()).toBe('100%');
    const wheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    el.querySelector('.stage')!.dispatchEvent(wheel);
    await settle();
    expect(wheel.defaultPrevented).toBe(true);
    expect(level()).toBe('110%');
    el.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!.click();
    await settle();
    expect(level()).toBe('100%');
    el.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click();
    await settle();
    expect(level()).toBe('150%');
  });
});
