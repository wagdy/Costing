import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners } from '@angular/core';
import { MAT_FORM_FIELD_DEFAULT_OPTIONS } from '@angular/material/form-field';
import { provideRouter, withComponentInputBinding, withInMemoryScrolling } from '@angular/router';
import { routes } from './app.routes';
import { AuthService } from './core/auth/auth.service';
import { loadCompany } from './core/settings/company';
import { TabIcon } from './core/settings/tab-icon';
import { authInterceptor, reachabilityInterceptor } from './core/http/interceptors';
import { NavigationStateService } from './core/navigation/navigation-state.service';
import { WesternDigits } from './core/ui/western-digits';
import { branchInterceptor } from './core/settings/branch-context';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withComponentInputBinding(),
      withInMemoryScrolling({ scrollPositionRestoration: 'enabled', anchorScrolling: 'enabled' }),
    ),
    provideHttpClient(withInterceptors([reachabilityInterceptor, authInterceptor, branchInterceptor])),
    // Track navigation history and scroll positions from the very first route.
    provideAppInitializer(() => void inject(NavigationStateService)),
    // Before the first route resolves: who is signed in, as GET /api/auth/me says.
    provideAppInitializer(() => inject(AuthService).restore()),
    // The company's name, logo, money and country, for every screen: the sign-in page's too.
    provideAppInitializer(() => loadCompany()),
    // The browser tab's icon: the company's logo, or the system's own; changed as the logo is.
    provideAppInitializer(() => void inject(TabIcon)),
    // Arabic digits typed into any field that takes numbers go in as Western ones.
    provideAppInitializer(() => inject(WesternDigits).install()),
    { provide: MAT_FORM_FIELD_DEFAULT_OPTIONS, useValue: { appearance: 'outline' } },
  ],
};
