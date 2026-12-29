import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { AppShellComponent, type KitNavItem } from './kit/app-shell.component';

@Component({
  selector: 'app-root',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AppShellComponent, RouterOutlet],
  template: `
    <kit-app-shell brand="English Fluency" [navItems]="navItems" [requireAuth]="true">
      <router-outlet />
    </kit-app-shell>
  `,
})
export class App {
  readonly navItems: KitNavItem[] = [
    { label: 'Today', path: '/', icon: 'today', exact: true },
    { label: 'Progress', path: '/progress', icon: 'progress' },
    { label: 'Reference', path: '/reference', icon: 'book' },
    { label: 'Settings', path: '/data', icon: 'settings' },
  ];
}
