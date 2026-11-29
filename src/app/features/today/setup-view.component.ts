import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ToastService } from '../../kit/toast.service';
import { DAILY_GOAL_OPTIONS, DEFAULT_TRACK, TRACK_LIST, getTrack } from '../../core/data/plan';
import type { TrackId } from '../../core/models';
import { FluencyStoreService } from '../../core/services/fluency-store.service';

@Component({
  selector: 'ef-setup-view',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 class="text-2xl font-bold tracking-tight">Start your 12 weeks</h1>

    <section class="card bg-base-100 border border-base-300 shadow-xs">
      <div class="card-body p-4 gap-3">
        <p class="text-sm">{{ selectedTrack().tagline }}</p>

        <div class="flex flex-col gap-1.5">
          <span class="text-sm opacity-75">Choose your learning track</span>
          <div class="grid grid-cols-1 gap-2" role="group" aria-label="Learning track">
            @for (t of tracks; track t.id) {
              <button
                type="button"
                class="rounded-box border p-3 text-left transition-colors flex flex-col gap-1 cursor-pointer"
                [class.border-primary]="trackId() === t.id"
                [class.bg-primary/10]="trackId() === t.id"
                [class.border-base-300]="trackId() !== t.id"
                [class.bg-base-200]="trackId() !== t.id"
                [attr.data-track]="t.id"
                [attr.aria-pressed]="trackId() === t.id ? 'true' : 'false'"
                (click)="selectTrack(t.id)"
              >
                <div class="flex items-center justify-between gap-2">
                  <strong class="text-sm">{{ t.name }}</strong>
                  @if (trackId() === t.id) {
                    <span class="badge badge-primary badge-soft badge-xs font-semibold">Selected</span>
                  }
                </div>
                <span class="text-xs opacity-75">{{ t.tagline }}</span>
              </button>
            }
          </div>
        </div>

        <label class="flex flex-col gap-1">
          <span class="text-sm opacity-75">Day 1 starts on</span>
          <input
            type="date"
            class="input input-bordered w-full"
            aria-label="Plan start date"
            [value]="startDate()"
            (change)="onDateChange($event)"
          />
        </label>

        <label class="flex flex-col gap-1">
          <span class="text-sm opacity-75">Daily routine target</span>
          <select
            class="select select-bordered w-full"
            aria-label="Daily practice goal"
            [value]="dailyGoal()"
            (change)="onGoalChange($event)"
          >
            @for (m of goalOptions; track m) {
              <option [value]="m">{{ m }} minutes / day</option>
            }
          </select>
        </label>

        <p class="text-sm opacity-75">
          Practice transcripts, recordings, and logs stay privately on this device. You can switch tracks anytime in Data &amp; Settings.
        </p>

        <button type="button" class="btn btn-primary" (click)="startPlan()">
          Start the plan
        </button>
      </div>
    </section>

    <section class="card bg-base-100 border border-base-300 shadow-xs">
      <div class="card-body p-4 gap-2 text-sm">
        <h2 class="text-base font-bold">Your 5-step daily loop (~25 min)</h2>
        <p class="opacity-75">1. Listen &amp; Decode (5m): Blind micro-dictation of fast American speech reductions.</p>
        <p class="opacity-75">{{ selectedTrack().setupStep2 }}</p>
        <p class="opacity-75">3. Story &amp; Role-Play (5m): Connected mini-stories and spoken dialogue.</p>
        <p class="opacity-75">{{ selectedTrack().setupStep4 }}</p>
        <p class="opacity-75">5. Habit Check (3m): Offline check for common Tamil-to-US habits + confidence.</p>
      </div>
    </section>
  `,
})
export class SetupViewComponent {
  private readonly store = inject(FluencyStoreService);
  private readonly toast = inject(ToastService);

  readonly tracks = TRACK_LIST;
  readonly goalOptions = DAILY_GOAL_OPTIONS;
  readonly trackId = signal<TrackId>(this.store.settings().track || DEFAULT_TRACK);
  readonly selectedTrack = computed(() => getTrack(this.trackId()));
  readonly startDate = signal(this.store.today());
  readonly dailyGoal = signal(this.store.settings().dailyGoal);

  selectTrack(id: TrackId): void {
    this.trackId.set(id);
  }

  onDateChange(event: Event): void {
    this.startDate.set((event.target as HTMLInputElement).value);
  }

  onGoalChange(event: Event): void {
    this.dailyGoal.set(Number((event.target as HTMLSelectElement).value));
  }

  async startPlan(): Promise<void> {
    const start = this.startDate();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) {
      this.toast.show('Choose a start date first.');
      return;
    }
    const cfg = this.selectedTrack();
    await this.store.updateSettings({
      track: cfg.id,
      startDate: start,
      dailyGoal: this.dailyGoal(),
      rate: cfg.defaultRate,
      challengeSec: cfg.defaultChallengeSec,
    });
    const today = this.store.today();
    this.store.selectedDate.set(start <= today ? today : start);
  }
}
