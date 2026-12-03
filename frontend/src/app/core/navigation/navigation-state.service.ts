import { Location, ViewportScroller } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { NavigationEnd, NavigationStart, Router, Scroll } from '@angular/router';

interface HistoryEntry {
  id: number;
  url: string;
}

export function normalizeRoutePath(url: string): string {
  const withoutHash = url.split('#')[0] ?? '';
  const withoutQuery = withoutHash.split('?')[0] ?? '';
  if (!withoutQuery) {
    return '/';
  }
  return withoutQuery.length > 1 && withoutQuery.endsWith('/') ? withoutQuery.slice(0, -1) : withoutQuery;
}

// Tracks in-app navigation history, route-keyed view state, and async-safe scroll positions across
// forward and back/forward navigations. Initialized at app startup so every route transition is
// recorded from the very first screen.
@Injectable({ providedIn: 'root' })
export class NavigationStateService {
  private readonly router = inject(Router, { optional: true });
  private readonly location = inject(Location, { optional: true });
  private readonly scroller = inject(ViewportScroller, { optional: true });
  private readonly destroyRef = inject(DestroyRef);

  private historyStack: HistoryEntry[] = [];
  private cursor = -1;
  private readonly scrollByNavId = new Map<number, [number, number]>();
  private readonly scrollByPath = new Map<string, [number, number]>();
  private readonly viewStates = new Map<string, Record<string, unknown>>();

  private pendingScroll: { path: string; position: [number, number] } | null = null;
  private lastTrigger: 'imperative' | 'popstate' | 'hashchange' = 'imperative';
  private pendingReplaceUrl = false;
  private pendingRestoredId: number | null = null;

  constructor() {
    if (!this.router?.events) {
      return;
    }
    const sub = this.router.events.subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.onNavigationStart(event);
      } else if (event instanceof NavigationEnd) {
        this.onNavigationEnd(event);
      } else if (event instanceof Scroll) {
        this.onScroll(event);
      }
    });
    this.destroyRef.onDestroy(() => sub.unsubscribe());
  }

  canGoBack(): boolean {
    return this.cursor > 0;
  }

  isRestoring(): boolean {
    return this.lastTrigger === 'popstate';
  }

  currentPath(): string {
    return normalizeRoutePath(this.router?.url ?? '');
  }

  // Returns to the previous in-app entry via browser history when prior in-app history exists;
  // otherwise navigates to the fallback parent list route (e.g. when a detail URL was opened directly).
  back(fallback: string | readonly unknown[]): void {
    if (this.canGoBack() && this.location) {
      this.location.back();
      return;
    }
    if (!this.router) {
      return;
    }
    if (typeof fallback === 'string') {
      void this.router.navigateByUrl(fallback);
    } else {
      void this.router.navigate([...fallback]);
    }
  }

  saveState(key: string, state: Record<string, unknown>): void {
    if (!key) {
      return;
    }
    this.viewStates.set(key, state);
  }

  readState(key: string): Record<string, unknown> | undefined {
    return key ? this.viewStates.get(key) : undefined;
  }

  clearState(key: string): void {
    this.viewStates.delete(key);
  }

  // Returns and consumes any pending restored scroll position for the given route path.
  consumePendingScroll(path?: string): [number, number] | null {
    const pending = this.pendingScroll;
    if (!pending) {
      return null;
    }
    if (path && pending.path !== normalizeRoutePath(path)) {
      return null;
    }
    this.pendingScroll = null;
    return pending.position;
  }

  peekPendingScroll(path?: string): [number, number] | null {
    const pending = this.pendingScroll;
    if (!pending) {
      return null;
    }
    if (path && pending.path !== normalizeRoutePath(path)) {
      return null;
    }
    return pending.position;
  }

  // Manually queue a scroll position for a path (also useful in tests).
  setPendingScroll(path: string, position: [number, number]): void {
    this.pendingScroll = { path: normalizeRoutePath(path), position };
  }

  applyScroll(position: [number, number]): void {
    const scroll = () => {
      if (this.scroller) {
        this.scroller.scrollToPosition(position);
      } else if (typeof window !== 'undefined') {
        window.scrollTo(position[0], position[1]);
      }
    };
    scroll();
    // Re-apply once on the next paint frame in case dynamic tables/images expanded the height.
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(() => {
        if (typeof window === 'undefined' || Math.abs(window.scrollY - position[1]) > 2) {
          scroll();
        }
      });
    }
  }

  private readCurrentScroll(): [number, number] {
    if (this.scroller) {
      return this.scroller.getScrollPosition();
    }
    if (typeof window !== 'undefined') {
      return [window.scrollX, window.scrollY];
    }
    return [0, 0];
  }

  private onNavigationStart(event: NavigationStart): void {
    const currentNav = this.router?.currentNavigation();
    const isReplace = Boolean(currentNav?.extras.replaceUrl);
    const fromPath = normalizeRoutePath(this.router?.url ?? '');
    const toPath = normalizeRoutePath(event.url);

    this.pendingReplaceUrl = isReplace;
    this.lastTrigger = event.navigationTrigger ?? 'imperative';
    this.pendingRestoredId = event.restoredState?.navigationId ?? null;

    // Record the outgoing page's scroll position before leaving it (ignoring in-place queryParam
    // filter syncs on the same route).
    if (!isReplace || fromPath !== toPath) {
      const pos = this.readCurrentScroll();
      if (this.cursor >= 0) {
        this.scrollByNavId.set(this.historyStack[this.cursor].id, pos);
      }
      if (fromPath) {
        this.scrollByPath.set(fromPath, pos);
      }
    }

    if (event.navigationTrigger === 'popstate') {
      const saved = (this.pendingRestoredId !== null ? this.scrollByNavId.get(this.pendingRestoredId) : undefined) ?? this.scrollByPath.get(toPath);
      this.pendingScroll = saved ? { path: toPath, position: saved } : null;
    } else if (!isReplace || fromPath !== toPath) {
      this.pendingScroll = null;
    }
  }

  private onNavigationEnd(event: NavigationEnd): void {
    const url = event.urlAfterRedirects;
    if (this.cursor === -1) {
      this.historyStack = [{ id: event.id, url }];
      this.cursor = 0;
    } else if (this.lastTrigger === 'popstate') {
      const idx = this.pendingRestoredId !== null ? this.historyStack.findIndex((e) => e.id === this.pendingRestoredId) : -1;
      if (idx >= 0) {
        this.cursor = idx;
        this.historyStack[idx] = { id: this.historyStack[idx].id, url };
      } else if (this.cursor > 0) {
        this.cursor -= 1;
      }
    } else if (this.pendingReplaceUrl) {
      const prevId = this.historyStack[this.cursor]?.id;
      if (prevId !== undefined && this.scrollByNavId.has(prevId)) {
        this.scrollByNavId.set(event.id, this.scrollByNavId.get(prevId)!);
      }
      this.historyStack[this.cursor] = { id: event.id, url };
    } else if (this.historyStack[this.cursor]?.url !== url) {
      this.historyStack = [...this.historyStack.slice(0, this.cursor + 1), { id: event.id, url }];
      this.cursor = this.historyStack.length - 1;
    }

    this.pendingReplaceUrl = false;
    this.pendingRestoredId = null;
  }

  private onScroll(event: Scroll): void {
    const routerUrl = event.routerEvent instanceof NavigationEnd ? event.routerEvent.urlAfterRedirects : event.routerEvent.url;
    const path = normalizeRoutePath(routerUrl);
    if (event.position) {
      const [x, y] = event.position;
      // Prefer a non-zero Router position; if Router reported [0, 0] after a replaceUrl, keep any
      // non-zero scroll we already captured for this path on NavigationStart.
      if (x !== 0 || y !== 0 || !this.pendingScroll || this.pendingScroll.path !== path) {
        this.pendingScroll = { path, position: [x, y] };
      }
    } else if (event.anchor) {
      this.pendingScroll = null;
    } else if (this.lastTrigger !== 'popstate') {
      this.pendingScroll = null;
    }
  }
}
