import { DestroyRef, Injector, WritableSignal, afterNextRender, effect, inject, untracked } from '@angular/core';
import { ActivatedRoute, ParamMap, Params, Router } from '@angular/router';
import { skip } from 'rxjs';
import { SortState } from '../../features/shared/smart-search';
import { NavigationStateService } from './navigation-state.service';

export interface QueryField<T> {
  signal: WritableSignal<T>;
  defaultValue: T;
  parse: (raw: string) => T | undefined;
  serialize: (value: T) => string | null;
  equals?: (a: T, b: T) => boolean;
}

export interface MemoryField<T> {
  signal: WritableSignal<T>;
  clone?: (value: T) => T;
}

export interface BindViewStateOptions {
  /** Signals synchronized with URL queryParams (using replaceUrl: true) and route state store. */
  query?: Record<string, QueryField<any>>;
  /** Extra UI state (such as expanded row Sets) persisted in the route-keyed store on Back/Forward. */
  memory?: Record<string, MemoryField<any>>;
  /** When provided, restores saved scroll position once loading() becomes false. */
  loading?: () => boolean;
  /** Optional explicit route store key; defaults to the normalized current route path. */
  key?: string;
}

export function strParam(signal: WritableSignal<string>, defaultValue = ''): QueryField<string> {
  return {
    signal,
    defaultValue,
    parse: (raw) => raw,
    serialize: (value) => (value === defaultValue ? null : value),
  };
}

export function nullableStrParam(signal: WritableSignal<string | null>, defaultValue: string | null = null): QueryField<string | null> {
  return {
    signal,
    defaultValue,
    parse: (raw) => (raw === '' ? null : raw),
    serialize: (value) => (value === defaultValue || value === null || value === '' ? null : value),
  };
}

export function numParam(signal: WritableSignal<number>, defaultValue: number, opts?: { min?: number; max?: number; integer?: boolean }): QueryField<number> {
  return {
    signal,
    defaultValue,
    parse: (raw) => {
      const n = Number(raw);
      if (!Number.isFinite(n)) return undefined;
      if (opts?.integer !== false && !Number.isInteger(n)) return undefined;
      if (opts?.min !== undefined && n < opts.min) return undefined;
      if (opts?.max !== undefined && n > opts.max) return undefined;
      return n;
    },
    serialize: (value) => (value === defaultValue ? null : String(value)),
  };
}

export function nullableNumParam(signal: WritableSignal<number | null>, defaultValue: number | null = null): QueryField<number | null> {
  return {
    signal,
    defaultValue,
    parse: (raw) => {
      if (raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : undefined;
    },
    serialize: (value) => (value === defaultValue || value === null ? null : String(value)),
  };
}

export function boolParam(signal: WritableSignal<boolean>, defaultValue = false): QueryField<boolean> {
  return {
    signal,
    defaultValue,
    parse: (raw) => (raw === '1' || raw === 'true' ? true : raw === '0' || raw === 'false' ? false : undefined),
    serialize: (value) => (value === defaultValue ? null : value ? '1' : '0'),
  };
}

export function enumParam<T extends string>(signal: WritableSignal<T>, defaultValue: T, allowed: readonly T[]): QueryField<T> {
  const set = new Set<string>(allowed);
  return {
    signal,
    defaultValue,
    parse: (raw) => (set.has(raw) ? (raw as T) : undefined),
    serialize: (value) => (value === defaultValue ? null : value),
  };
}

export function sortParam<K extends string>(
  signal: WritableSignal<SortState<K>>,
  defaultSort: SortState<K>,
  allowedKeys?: readonly K[],
): QueryField<SortState<K>> {
  const allowed = allowedKeys ? new Set<string>(allowedKeys) : null;
  return {
    signal,
    defaultValue: defaultSort,
    parse: (raw) => {
      const idx = raw.lastIndexOf(':');
      const key = idx > 0 ? raw.slice(0, idx) : raw;
      const dirRaw = idx > 0 ? raw.slice(idx + 1) : '';
      if (allowed && !allowed.has(key)) return undefined;
      const direction: 1 | -1 = dirRaw === 'desc' || dirRaw === '-1' ? -1 : dirRaw === 'asc' || dirRaw === '1' ? 1 : defaultSort.direction;
      return { key: key as K, direction };
    },
    serialize: (value) => {
      if (value.key === defaultSort.key && value.direction === defaultSort.direction) {
        return null;
      }
      return `${value.key}:${value.direction === -1 ? 'desc' : 'asc'}`;
    },
    equals: (a, b) => a.key === b.key && a.direction === b.direction,
  };
}

export function setMemory<T>(signal: WritableSignal<Set<T>>): MemoryField<Set<T>> {
  return {
    signal,
    clone: (value) => new Set(value),
  };
}

// Restores the saved browser scroll position for the active route once async data finishes loading.
// Safe to call in any component constructor (even in tests without a Router).
export function restoreScrollWhenReady(isLoading: () => boolean): void {
  const nav = inject(NavigationStateService);
  const injector = inject(Injector);
  const path = nav.currentPath();
  let restored = false;

  effect(() => {
    if (restored || isLoading()) {
      return;
    }
    const target = nav.consumePendingScroll(path);
    if (!target) {
      return;
    }
    restored = true;
    afterNextRender(
      () => {
        nav.applyScroll(target);
      },
      { injector },
    );
  });
}

// Hydrates declared view-state signals synchronously from URL queryParams (or the route-keyed
// store on Back/Forward), keeps them synchronized with the URL via replaceUrl: true so filtering
// never pollutes browser history, and restores scroll position once async loading completes.
export function bindViewState(options: BindViewStateOptions): void {
  const nav = inject(NavigationStateService);
  const router = inject(Router, { optional: true });
  const route = inject(ActivatedRoute, { optional: true });
  const destroyRef = inject(DestroyRef);

  const queryFields = options.query ?? {};
  const memoryFields = options.memory ?? {};
  const storeKey = options.key ?? nav.currentPath();

  const applyFromParams = (paramMap: ParamMap | null, allowMemoryFallback: boolean): void => {
    const stored = allowMemoryFallback ? nav.readState(storeKey) : undefined;
    for (const [key, field] of Object.entries(queryFields)) {
      if (paramMap?.has(key)) {
        const raw = paramMap.get(key);
        if (raw !== null) {
          const parsed = field.parse(raw);
          if (parsed !== undefined) {
            field.signal.set(parsed);
            continue;
          }
        }
      }
      if (stored && key in stored) {
        field.signal.set(stored[key]);
      }
    }
    if (stored) {
      for (const [key, field] of Object.entries(memoryFields)) {
        if (key in stored) {
          const value = stored[key];
          field.signal.set(field.clone ? field.clone(value) : value);
        }
      }
    }
  };

  // Synchronous initial hydration before component data-loading effects execute.
  applyFromParams(route?.snapshot?.queryParamMap ?? null, nav.isRestoring());

  let selfWriting = 0;

  // Keep URL queryParams and route-keyed state snapshot synchronized as signals change.
  effect(() => {
    const snapshot: Record<string, unknown> = {};
    const patch: Params = {};
    let hasQueryDiff = false;
    const currentParams = route?.snapshot?.queryParamMap ?? null;

    for (const [key, field] of Object.entries(queryFields)) {
      const value = field.signal();
      snapshot[key] = value;
      const serialized = field.serialize(value);
      const currentRaw = currentParams?.get(key) ?? null;
      if (serialized !== currentRaw) {
        patch[key] = serialized;
        hasQueryDiff = true;
      }
    }

    for (const [key, field] of Object.entries(memoryFields)) {
      const value = field.signal();
      snapshot[key] = field.clone ? field.clone(value) : value;
    }

    untracked(() => {
      if (storeKey) {
        nav.saveState(storeKey, snapshot);
      }
      if (hasQueryDiff && typeof router?.navigate === 'function' && route?.snapshot) {
        selfWriting += 1;
        Promise.resolve(
          router.navigate([], {
            relativeTo: route,
            queryParams: patch,
            queryParamsHandling: 'merge',
            replaceUrl: true,
          }),
        ).finally(() => {
          selfWriting = Math.max(0, selfWriting - 1);
        });
      }
    });
  });

  // If external navigation (e.g., Back/Forward or deep link) updates queryParams while this
  // component instance stays mounted, re-hydrate signals to stay in sync.
  if (route?.queryParamMap?.pipe && Object.keys(queryFields).length > 0) {
    const sub = route.queryParamMap.pipe(skip(1)).subscribe((paramMap) => {
      if (selfWriting > 0) {
        return;
      }
      for (const [key, field] of Object.entries(queryFields)) {
        const raw = paramMap.get(key);
        const next = raw !== null ? (field.parse(raw) ?? field.defaultValue) : field.defaultValue;
        const current = untracked(() => field.signal());
        const same = field.equals ? field.equals(current, next) : Object.is(current, next);
        if (!same) {
          field.signal.set(next);
        }
      }
    });
    destroyRef.onDestroy(() => sub.unsubscribe());
  }

  if (options.loading) {
    restoreScrollWhenReady(options.loading);
  }
}
