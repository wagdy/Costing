import { DestroyRef, Signal, effect, inject, signal, untracked } from '@angular/core';

// A signal that follows another a moment after it settles: what a search box asks the server for,
// once the typing stops, not at every key. Cleared (''), it follows at once.
export function debounced<T>(source: Signal<T>, ms = 300): Signal<T> {
  const settled = signal(untracked(source));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let first = true;
  inject(DestroyRef).onDestroy(() => timer && clearTimeout(timer));
  effect(() => {
    const value = source();
    if (timer) clearTimeout(timer);
    if (first) {
      first = false;
      settled.set(value);
      return;
    }
    if (value === '' || value === null || value === undefined) {
      settled.set(value);
      return;
    }
    timer = setTimeout(() => settled.set(value), ms);
  });
  return settled.asReadonly();
}
