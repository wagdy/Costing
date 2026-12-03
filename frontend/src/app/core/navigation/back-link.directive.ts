import { Location } from '@angular/common';
import { Directive, computed, inject, input } from '@angular/core';
import { Router } from '@angular/router';
import { NavigationStateService } from './navigation-state.service';

// Smart back button/link for detail and edit pages: navigates back in browser history when prior
// in-app history exists (restoring previous route filters and scroll position), and falls back to
// the given parent list route when the page was opened directly.
@Directive({
  selector: 'a[appBackLink], button[appBackLink]',
  host: {
    '[attr.href]': 'href()',
    '(click)': 'onClick($event)',
  },
})
export class BackLinkDirective {
  readonly appBackLink = input.required<string | readonly unknown[]>();

  private readonly nav = inject(NavigationStateService);
  private readonly router = inject(Router, { optional: true });
  private readonly location = inject(Location, { optional: true });

  protected readonly href = computed(() => {
    const target = this.appBackLink();
    if (!this.router) {
      return typeof target === 'string' ? target : null;
    }
    const url = typeof target === 'string' ? target : this.router.serializeUrl(this.router.createUrlTree([...target]));
    return this.location ? this.location.prepareExternalUrl(url) : url;
  });

  protected onClick(event: Event): void {
    // Allow Cmd/Ctrl/Shift/Alt/middle-click on links to open the fallback URL in a new tab.
    if (event instanceof MouseEvent && (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
      return;
    }
    event.preventDefault();
    this.nav.back(this.appBackLink());
  }
}
