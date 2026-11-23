import { Component, computed, input } from '@angular/core';
import { PhotoSource, PhotoViewer } from './end-of-day-photo';

// An invoice typed from its paper, side by side (مساحة إدخال الفاتورة): the receipt's photo on the
// left, on a dark canvas filling its pane, zoomed and dragged on its own; the invoice's lines on the
// right (projected: app-invoice-lines), their header and totals pinned and only the lines between
// them scrolling. The two share one fixed height, so the card never grows with the lines and
// neither the photo nor the page moves while typing. No photo, or it hidden: the lines take the
// whole width. Narrower than 1024px (a tablet upright, a phone): the photo, short, above the lines.
@Component({
  selector: 'app-invoice-workspace',
  imports: [PhotoViewer],
  template: `
    <div class="split" [class.with-photo]="withPhoto()">
      @if (withPhoto()) {
        <div class="photo-pane" aria-label="The invoice's photo · صورة الفاتورة">
          <app-photo-viewer [source]="photo()!" [fileName]="fileName()" variant="canvas" />
        </div>
      }
      <div class="lines-pane">
        <ng-content />
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .split {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
      height: var(--workspace-height, clamp(460px, 64vh, 600px));
    }
    .split.with-photo {
      grid-template-columns: minmax(0, 38fr) minmax(0, 62fr);
    }
    .photo-pane,
    .lines-pane {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      height: 100%;
    }
    .photo-pane {
      animation: appear 160ms ease-out;
    }
    @keyframes appear {
      from {
        opacity: 0;
      }
    }
    /* A tablet upright, a phone: the photo above, short; the lines below, in their own height. */
    @media (max-width: 1023.98px) {
      .split,
      .split.with-photo {
        display: flex;
        flex-direction: column;
        height: auto;
      }
      .photo-pane {
        flex: none;
        height: 260px;
      }
      .lines-pane {
        height: var(--workspace-lines-height, clamp(420px, 62vh, 560px));
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .photo-pane {
        animation: none;
      }
    }
  `,
})
export class InvoiceWorkspace {
  // The receipt's photo, when it has one; shown unless hidden from the card's header.
  readonly photo = input<PhotoSource | null>(null);
  readonly fileName = input('');
  readonly photoShown = input(true);

  protected readonly withPhoto = computed(() => !!this.photo() && this.photoShown());
}
