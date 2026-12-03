import { A11yModule } from '@angular/cdk/a11y';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, NavigationEnd, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { filter, map } from 'rxjs';

// Narrower than this, the sections are a drawer behind a menu button, above the page (as the
// styles' own media query says).
const Compact = '(max-width: 959.98px)';

// A group of a module's sections, shown above its first: its key, and its names.
export interface SideGroup {
  key: string;
  en: string;
  ar: string;
}

// A section of a module: its address (relative to the module's), its names, its icon, the group it
// is listed under, and what waits there (count, said by countLabel to a screen reader).
export interface SideSection {
  path: string;
  en: string;
  ar: string;
  icon: string;
  group?: SideGroup;
  count?: number;
  countLabel?: string;
}

// A module's sections in a sidebar at the start of the page, the page (projected) beside it: on the
// left, or on the right for right-to-left (its sides are logical, start and end). It stays in view
// under the shell's bar as the page scrolls. On a phone they are a drawer, opened from a bar above
// the page that names the section open, with a dot when something waits in one; picking one,
// Escape or the backdrop closes it, and Tab stays in it while open. Costing & Financials'.
@Component({
  selector: 'app-side-layout',
  imports: [A11yModule, MatButtonModule, MatIconModule, MatTooltipModule, RouterLink, RouterLinkActive],
  template: `
    <div class="side-layout">
      <div class="mobile-bar no-print">
        <button
          #menuButton
          mat-icon-button
          class="menu"
          (click)="openMenu()"
          aria-controls="side-sections"
          [attr.aria-expanded]="menuOpen()"
          [attr.aria-label]="titleEn() + ' sections'"
        >
          <mat-icon>menu</mat-icon>
          @if (waiting()) {
            <span class="dot" aria-hidden="true"></span>
          }
        </button>
        @if (current(); as section) {
          <mat-icon class="current-icon">{{ section.icon }}</mat-icon>
          <span class="current">{{ section.en }}<span class="inline-ar">{{ section.ar }}</span></span>
        } @else {
          <span class="current">{{ titleEn() }}<span class="inline-ar">{{ titleAr() }}</span></span>
        }
      </div>

      @if (menuOpen()) {
        <div class="backdrop no-print" (click)="closeMenu(true)" aria-hidden="true"></div>
      }

      <aside
        #side
        id="side-sections"
        class="side no-print"
        [class.open]="menuOpen()"
        [style.--side-sticky-top]="stickyTop()"
        [cdkTrapFocus]="menuOpen()"
        [attr.role]="menuOpen() ? 'dialog' : null"
        [attr.aria-modal]="menuOpen() || null"
        aria-labelledby="side-sections-title"
        (keydown.escape)="closeMenu(true)"
      >
        <header class="side-head">
          <h1 id="side-sections-title">{{ titleEn() }} <span class="sub">{{ titleAr() }}</span></h1>
          <button mat-icon-button class="close" (click)="closeMenu(true)" aria-label="Close the sections"><mat-icon>close</mat-icon></button>
        </header>
        <nav [attr.aria-label]="titleEn() + ' sections'">
          @for (section of sections(); track section.path; let i = $index) {
            @if (section.group && section.group.key !== sections()[i - 1]?.group?.key) {
              <p class="group" [class.first]="i === 0">
                <span>{{ section.group.en }}</span><span class="group-ar" lang="ar">{{ section.group.ar }}</span>
              </p>
            }
            <a
              class="side-link"
              [routerLink]="section.path"
              routerLinkActive="active"
              ariaCurrentWhenActive="page"
              [matTooltip]="section.en + ' · ' + section.ar"
              matTooltipPosition="after"
              [matTooltipShowDelay]="500"
              [matTooltipDisabled]="compact()"
            >
              <mat-icon>{{ section.icon }}</mat-icon>
              <span class="label"><span class="en">{{ section.en }}</span><span class="sub" lang="ar">{{ section.ar }}</span></span>
              @if (section.count) {
                <span class="count" [attr.aria-label]="section.countLabel ?? null">{{ section.count }}</span>
              }
            </a>
          }
        </nav>
      </aside>

      <div class="body"><ng-content /></div>
    </div>
  `,
  styles: `
    // The shell's sticky bar above this (--app-sticky-top): the sidebar and the
    // phone's bar stay in view under it. The sidebar scales smoothly with desktop width
    // so bilingual labels breathe without crowding tables or toolbars.
    .side-layout {
      display: grid;
      grid-template-columns: clamp(268px, 23vw, 320px) minmax(0, 1fr);
      gap: clamp(16px, 1.8vw, 24px);
      align-items: start;
    }
    .body {
      min-width: 0;
    }
    .mobile-bar,
    .close {
      display: none;
    }

    // Desktop: never trapped inside a cramped nested scroll box. When the list fits in the
    // viewport it sticks right below the top bar; when taller, --side-sticky-top shifts
    // negatively so scrolling the page smoothly brings the bottom sections into view.
    .side {
      position: sticky;
      top: var(--side-sticky-top, calc(var(--app-sticky-top, 0px) + 12px));
      padding: 10px;
      box-sizing: border-box;
      border-radius: 16px;
      background: var(--mat-sys-surface-container-lowest);
      border: 1px solid color-mix(in srgb, var(--mat-sys-outline-variant) 70%, transparent);
      box-shadow:
        0 1px 2px rgb(15 23 42 / 4%),
        0 10px 28px -14px rgb(15 23 42 / 14%);
    }
    .side-head {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 2px 8px 8px;
      margin-bottom: 4px;
      border-bottom: 1px solid color-mix(in srgb, var(--mat-sys-outline-variant) 70%, transparent);

      h1 {
        display: grid;
        gap: 1px;
        margin: 0;
        min-width: 0;
        font: var(--mat-sys-title-medium);
        font-size: 15px;
        font-weight: 650;
        letter-spacing: -0.01em;
        line-height: 1.25;
      }
    }
    nav {
      display: grid;
      gap: 1px;
    }

    // A group's name above its first section, a hairline over it from the second group on.
    .group {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      column-gap: 8px;
      row-gap: 1px;
      margin: 6px 0 2px;
      padding: 7px 8px 2px;
      border-top: 1px solid var(--app-slate-200, #e2e8f0);
      color: var(--app-slate-400, #94a3b8);
      font: var(--mat-sys-label-small);
      font-size: 10.5px;
      font-weight: 650;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      line-height: 1.3;

      > span {
        min-width: 0;
        overflow-wrap: break-word;
      }

      &.first {
        margin-top: 0;
        border-top: 0;
        padding-top: 2px;
      }
      .group-ar {
        unicode-bidi: isolate;
        letter-spacing: 0;
        font-weight: 500;
        text-transform: none;
      }
    }

    // A section: icon, English name, Arabic quietly at the end (wrapping cleanly onto a second
    // line for long bilingual pairs so neither language is ever clipped). Active is tinted indigo
    // with a bar on its start side; the rest are slate.
    .side-link {
      position: relative;
      display: flex;
      align-items: center;
      gap: 9px;
      min-height: 32px;
      padding: 5px 10px;
      border-radius: 10px;
      color: var(--app-slate-600, #475569);
      text-decoration: none;
      transition:
        background-color 150ms ease,
        color 150ms ease;

      mat-icon {
        flex: none;
        width: 19px;
        height: 19px;
        font-size: 19px;
        color: var(--app-slate-500, #64748b);
        transition:
          transform 150ms ease,
          color 150ms ease;
      }
      &:hover {
        background: var(--app-slate-100, #f1f5f9);
        color: var(--app-slate-900, #0f172a);

        mat-icon {
          transform: scale(1.06);
          color: var(--app-slate-700, #334155);
        }
      }
      &:focus-visible {
        outline: 2px solid var(--app-indigo-500, #6366f1);
        outline-offset: 1px;
      }
      &.active {
        background: var(--app-indigo-50, #eef2ff);
        color: var(--app-indigo-700, #4338ca);

        mat-icon {
          color: var(--app-indigo-600, #4f46e5);
        }
        .en {
          font-weight: 650;
        }
        .sub {
          opacity: 0.86;
        }
        &::before {
          content: '';
          position: absolute;
          inset-inline-start: 0;
          inset-block: 6px;
          width: 3px;
          border-start-end-radius: 3px;
          border-end-end-radius: 3px;
          background: var(--app-indigo-600, #4f46e5);
        }
      }
    }
    .label {
      display: flex;
      flex: 1 1 auto;
      flex-wrap: wrap;
      align-items: baseline;
      justify-content: space-between;
      column-gap: 8px;
      row-gap: 1px;
      min-width: 0;
      line-height: 1.28;

      // Both languages stay readable: short pairs sit side by side on one line, while long
      // labels like Material & demand intelligence wrap cleanly without horizontal clipping.
      .en {
        flex: 0 1 auto;
        min-width: 0;
        max-width: 100%;
        font: var(--mat-sys-label-large);
        font-size: 13.5px;
        line-height: 1.3;
        overflow-wrap: break-word;
      }
    }
    // The Arabic at the end of the line (or neatly beneath the English when wrapped), isolated so
    // it never reorders the words around it.
    .sub {
      flex: 0 1 auto;
      min-width: 0;
      max-width: 100%;
      white-space: normal;
      overflow-wrap: break-word;
      unicode-bidi: isolate;
      font: var(--mat-sys-body-small);
      font-size: 11.5px;
      line-height: 1.3;
      opacity: 0.72;
    }
    .count {
      flex: none;
      margin-inline-start: 4px;
      min-width: 20px;
      padding: 0 6px;
      box-sizing: border-box;
      border-radius: 999px;
      font: var(--mat-sys-label-small);
      font-weight: 700;
      line-height: 20px;
      text-align: center;
      background: var(--app-warn);
      color: #000;
    }

    @media (max-width: 959.98px) {
      .side-layout {
        display: block;
      }

      // The tab open, under the shell's bar; the menu button opens the rest.
      .mobile-bar {
        position: sticky;
        top: calc(var(--app-sticky-top, 0px) + 4px);
        z-index: 5;
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0 0 12px;
        padding-block: 6px;
        padding-inline: 4px 14px;
        border-radius: 16px;
        background: color-mix(in srgb, var(--mat-sys-surface-container-lowest) 90%, transparent);
        backdrop-filter: blur(10px);
        border: 1px solid color-mix(in srgb, var(--mat-sys-outline-variant) 70%, transparent);
        box-shadow: 0 6px 18px -12px rgb(15 23 42 / 25%);
      }
      .menu {
        position: relative;
        flex: none;
      }
      .dot {
        position: absolute;
        top: 9px;
        inset-inline-end: 9px;
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: var(--app-warn);
        box-shadow: 0 0 0 2px var(--mat-sys-surface-container-lowest);
      }
      .current-icon {
        flex: none;
        color: var(--mat-sys-primary);
      }
      .current {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        column-gap: 6px;
        min-width: 0;
        font: var(--mat-sys-title-small);
        line-height: 1.3;
        overflow-wrap: break-word;

        .inline-ar {
          margin-left: 0;
        }
      }

      .backdrop {
        position: fixed;
        inset: 0;
        z-index: 40;
        background: rgb(15 23 42 / 42%);
        animation: hr-fade 200ms ease;
      }

      // A drawer from the start side, over everything; hidden, it is not reached by Tab either.
      .side {
        position: fixed;
        top: 0;
        bottom: 0;
        inset-inline-start: calc(-1 * min(340px, 88vw) - 24px);
        z-index: 41;
        width: min(340px, 88vw);
        max-height: 100dvh;
        overflow-y: auto;
        overflow-x: hidden;
        overscroll-behavior: contain;
        padding: 12px;
        border-radius: 0;
        border-start-end-radius: 20px;
        border-end-end-radius: 20px;
        box-shadow: 0 24px 48px -12px rgb(15 23 42 / 35%);
        visibility: hidden;
        transition:
          inset-inline-start 240ms cubic-bezier(0.2, 0.8, 0.2, 1),
          visibility 0s linear 240ms;

        &.open {
          inset-inline-start: 0;
          visibility: visible;
          transition: inset-inline-start 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
        }
      }
      .close {
        display: inline-flex;
        flex: none;
        margin-block: -6px;
        margin-inline: auto -6px;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .side,
      .side.open,
      .side-link,
      .side-link mat-icon,
      .backdrop {
        transition: none;
        animation: none;
      }
    }

    @keyframes hr-fade {
      from {
        opacity: 0;
      }
    }

    @media print {
      .side-layout {
        display: block;
      }
    }

    // Beside English, isolated so it never reorders the words around it.
    .inline-ar {
      direction: rtl;
      unicode-bidi: isolate;
      opacity: 0.75;
      margin-left: 6px;
    }
    @media print {
      .no-print {
        display: none !important;
      }
    }
`,
})
export class SideLayout {
  readonly titleEn = input.required<string>();
  readonly titleAr = input.required<string>();
  readonly sections = input.required<SideSection[]>();

  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly menuOpen = signal(false);
  protected readonly stickyTop = signal<string | null>(null);
  protected readonly waiting = computed(() => this.sections().some((s) => (s.count ?? 0) > 0));
  protected readonly compact = toSignal(
    inject(BreakpointObserver)
      .observe(Compact)
      .pipe(map((state) => state.matches)),
    { initialValue: false },
  );
  private readonly url = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map(() => this.router.url),
    ),
    { initialValue: this.router.url },
  );
  // The section open, named on the phone's bar.
  protected readonly current = computed(() => {
    this.url();
    return this.sections().find((section) =>
      this.router.isActive(this.router.createUrlTree([section.path], { relativeTo: this.route }), {
        paths: 'subset',
        queryParams: 'ignored',
        fragment: 'ignored',
        matrixParams: 'ignored',
      }),
    );
  });

  private readonly side = viewChild.required<ElementRef<HTMLElement>>('side');
  private readonly menuButton = viewChild.required<unknown, ElementRef<HTMLElement>>('menuButton', { read: ElementRef });

  constructor() {
    // A section picked, or the screen grown wide enough for the sidebar: the drawer closes.
    effect(() => {
      this.url();
      this.compact();
      untracked(() => this.menuOpen.set(false));
    });

    // Recompute the desktop sticky offset whenever sections or viewport mode change.
    effect(() => {
      this.sections();
      this.compact();
      afterNextRender(() => this.syncStickyTop(), { injector: this.injector });
    });

    afterNextRender(() => {
      const sideEl = this.side().nativeElement;
      const update = () => this.syncStickyTop();
      if (typeof ResizeObserver !== 'undefined') {
        const observer = new ResizeObserver(update);
        observer.observe(sideEl);
        this.destroyRef.onDestroy(() => observer.disconnect());
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', update, { passive: true });
        this.destroyRef.onDestroy(() => window.removeEventListener('resize', update));
      }
      update();
    });
  }

  // Keep the desktop sidebar pinned below the top bar when it fits in the viewport; when taller,
  // allow a negative sticky offset so scrolling the page smoothly exposes the lower sections
  // without trapping the user inside a cramped inner scroll box.
  private syncStickyTop(): void {
    if (this.compact() || typeof window === 'undefined') {
      this.stickyTop.set(null);
      return;
    }
    const sideEl = this.side().nativeElement;
    const sideHeight = sideEl.offsetHeight;
    if (!sideHeight) {
      this.stickyTop.set(null);
      return;
    }
    const barTop = parseFloat(getComputedStyle(sideEl).getPropertyValue('--app-sticky-top')) || 64;
    const topGap = barTop + 12;
    const bottomGap = 16;
    const offset = Math.min(topGap, window.innerHeight - sideHeight - bottomGap);
    this.stickyTop.set(`${Math.round(offset)}px`);
  }

  // Open, the section open has the focus (or the first), and Tab stays in the drawer.
  protected openMenu(): void {
    this.menuOpen.set(true);
    afterNextRender(
      () => {
        const side = this.side().nativeElement;
        (side.querySelector<HTMLElement>('a.active') ?? side.querySelector<HTMLElement>('a'))?.focus();
      },
      { injector: this.injector },
    );
  }

  protected closeMenu(returnFocus = false): void {
    if (!this.menuOpen()) {
      return;
    }
    this.menuOpen.set(false);
    if (returnFocus) {
      this.menuButton().nativeElement.focus();
    }
  }
}
