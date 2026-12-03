import { Location, ViewportScroller } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, RouterOutlet, withInMemoryScrolling } from '@angular/router';
import { SortState } from '../../features/shared/smart-search';
import { BackLinkDirective } from './back-link.directive';
import { NavigationStateService } from './navigation-state.service';
import { bindViewState, boolParam, numParam, restoreScrollWhenReady, setMemory, sortParam, strParam } from './view-state';

@Component({
  imports: [RouterOutlet],
  template: `<router-outlet />`,
})
class HostComponent {}

let lastListInstance: ListPage | null = null;

@Component({
  template: `<p>List</p>`,
})
class ListPage {
  readonly category = signal('');
  readonly search = signal('');
  readonly showDeleted = signal(false);
  readonly sort = signal<SortState<'name' | 'cost'>>({ key: 'name', direction: 1 });
  readonly pageNumber = signal(1);
  readonly open = signal(new Set<string>());
  readonly loading = signal(true);

  constructor() {
    lastListInstance = this;
    bindViewState({
      query: {
        cat: strParam(this.category),
        q: strParam(this.search),
        deleted: boolParam(this.showDeleted),
        sort: sortParam(this.sort, { key: 'name', direction: 1 }),
        page: numParam(this.pageNumber, 1, { min: 1 }),
      },
      memory: {
        open: setMemory(this.open),
      },
      loading: () => this.loading(),
    });
  }
}

@Component({
  imports: [BackLinkDirective],
  template: `<a class="back" appBackLink="/items">All items</a>`,
})
class DetailPage {
  readonly nav = inject(NavigationStateService);
}

let lastOtherInstance: OtherPage | null = null;

@Component({
  template: `<p>Other</p>`,
})
class OtherPage {
  readonly loading = signal(true);

  constructor() {
    lastOtherInstance = this;
    restoreScrollWhenReady(() => this.loading());
  }
}

describe('NavigationStateService, bindViewState, BackLinkDirective, and async scroll restoration', () => {
  let scrollPos: [number, number];
  let scrollToPosition: ReturnType<typeof vi.fn>;

  async function setup(initialUrl = '/items') {
    lastListInstance = null;
    lastOtherInstance = null;
    scrollPos = [0, 0];
    scrollToPosition = vi.fn((pos: [number, number]) => {
      scrollPos = pos;
    });

    TestBed.configureTestingModule({
      providers: [
        provideRouter(
          [
            { path: 'items', component: ListPage },
            { path: 'items/:id', component: DetailPage },
            { path: 'other', component: OtherPage },
          ],
          withInMemoryScrolling({ scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled' }),
        ),
        provideLocationMocks(),
        {
          provide: ViewportScroller,
          useValue: {
            getScrollPosition: () => scrollPos,
            scrollToPosition,
            scrollToAnchor: vi.fn(),
            setOffset: vi.fn(),
            setHistoryScrollRestoration: vi.fn(),
          },
        },
      ],
    });

    // Instantiate NavigationStateService before the first navigation (as app.config.ts does).
    const nav = TestBed.inject(NavigationStateService);
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    const fixture = TestBed.createComponent(HostComponent);
    router.initialNavigation();
    await router.navigateByUrl(initialUrl, { replaceUrl: true });
    fixture.detectChanges();
    await fixture.whenStable();
    return { nav, router, location, fixture };
  }

  it('syncs category, search, filters, sort, page, and memory state across forward and back navigation without polluting history', async () => {
    const { nav, router, location, fixture } = await setup('/items');
    const list = lastListInstance!;

    list.category.set('grill');
    list.search.set('burger');
    list.showDeleted.set(true);
    list.sort.set({ key: 'cost', direction: -1 });
    list.pageNumber.set(3);
    list.open.set(new Set(['row-9']));
    list.loading.set(false);
    fixture.detectChanges();
    await fixture.whenStable();

    // Filter changes sync to URL queryParams via replaceUrl: true (canGoBack stays false).
    expect(router.url).toBe('/items?cat=grill&q=burger&deleted=1&sort=cost:desc&page=3');
    expect(nav.canGoBack()).toBe(false);

    // Simulate user scrolled down before opening a detail page.
    scrollPos = [0, 640];
    await router.navigate(['/items', '42']);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(router.url).toBe('/items/42');
    expect(nav.canGoBack()).toBe(true);

    // Click the smart back link on DetailPage -> uses Location.back() to return to exact list state.
    const backSpy = vi.spyOn(location, 'back');
    const backLink = fixture.nativeElement.querySelector('a.back') as HTMLAnchorElement;
    backLink.click();
    expect(backSpy).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(router.url).toContain('/items?'));
    fixture.detectChanges();
    await fixture.whenStable();

    // New ListPage instance hydrated synchronously from URL queryParams and route store.
    const restored = lastListInstance!;
    expect(restored).not.toBe(list);
    expect(restored.category()).toBe('grill');
    expect(restored.search()).toBe('burger');
    expect(restored.showDeleted()).toBe(true);
    expect(restored.sort()).toEqual({ key: 'cost', direction: -1 });
    expect(restored.pageNumber()).toBe(3);
    expect([...restored.open()]).toEqual(['row-9']);

    // Scroll restoration waits until async loading finishes (loading() === false).
    scrollToPosition.mockClear();
    expect(restored.loading()).toBe(true);
    expect(scrollToPosition).not.toHaveBeenCalledWith([0, 640]);

    restored.loading.set(false);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(scrollToPosition).toHaveBeenCalledWith([0, 640]);
  });

  it('falls back to the parent list route when a detail page is opened directly without prior in-app history', async () => {
    const { nav, router, location, fixture } = await setup('/items/42');
    expect(nav.canGoBack()).toBe(false);

    const backSpy = vi.spyOn(location, 'back');
    const backLink = fixture.nativeElement.querySelector('a.back') as HTMLAnchorElement;
    expect(backLink.getAttribute('href')).toBe('/items');
    backLink.click();
    expect(backSpy).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(router.url).toBe('/items'));
  });

  it('does not hijack modified link clicks (Ctrl/Cmd/middle click) on BackLinkDirective', async () => {
    const { router, location, fixture } = await setup('/items/42');
    const backSpy = vi.spyOn(location, 'back');
    const navSpy = vi.spyOn(router, 'navigateByUrl');

    const backLink = fixture.nativeElement.querySelector('a.back') as HTMLAnchorElement;
    backLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));

    expect(backSpy).not.toHaveBeenCalled();
    expect(navSpy).not.toHaveBeenCalled();
  });

  it('does not leak a pending scroll position to an unrelated route path', async () => {
    const { nav, router, fixture } = await setup('/other');
    nav.setPendingScroll('/items', [0, 500]);
    scrollToPosition.mockClear();

    const other = lastOtherInstance!;
    other.loading.set(false);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(router.url).toBe('/other');
    expect(scrollToPosition).not.toHaveBeenCalledWith([0, 500]);
    expect(nav.peekPendingScroll('/items')).toEqual([0, 500]);
  });
});
