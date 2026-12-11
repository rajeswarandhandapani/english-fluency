import {
  type ApplicationConfig,
  inject,
  isDevMode,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter, withHashLocation, withInMemoryScrolling } from '@angular/router';
import { provideServiceWorker } from '@angular/service-worker';
import { routes } from './app.routes';
import { FluencyStoreService } from './core/services/fluency-store.service';
import { FluencySyncService } from './core/services/fluency-sync.service';
import { ReminderService } from './core/services/reminder.service';
import { ThemeService } from './kit/theme.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(
      routes,
      withHashLocation(),
      withInMemoryScrolling({ scrollPositionRestoration: 'top' }),
    ),
    provideServiceWorker('ngsw-worker.js', {
      enabled: !isDevMode(),
      registrationStrategy: 'registerImmediately',
    }),
    provideAppInitializer(async () => {
      inject(ThemeService);
      const store = inject(FluencyStoreService);
      const sync = inject(FluencySyncService);
      const reminder = inject(ReminderService);
      await sync.start();
      await store.init();
      reminder.start();
    }),
  ],
};
