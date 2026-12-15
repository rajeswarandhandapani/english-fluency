import { Injectable, inject } from '@angular/core';
import type { ExportedChunk, PulledChunk } from '../../kit/cloud-sync';
import { CloudSyncService } from '../../kit/cloud-sync.service';
import { ThemeService } from '../../kit/theme.service';
import {
  SETTINGS_CHUNK_ID,
  buildFluencyChunks,
  cleanFluencySyncLedger,
  dayChunkId,
  mergeFluencyChunks,
  normalizeFluencySettings,
  type FluencySnapshot,
  type FluencySyncLedger,
} from '../logic/sync-merge';
import type { Settings } from '../models';
import { FluencyStoreService, type FluencyStoreMutation } from './fluency-store.service';

@Injectable({ providedIn: 'root' })
export class FluencySyncService {
  private readonly cloudSync = inject(CloudSyncService);
  private readonly store = inject(FluencyStoreService);
  private readonly themeSvc = inject(ThemeService);

  private ledgerQueue: Promise<void> = Promise.resolve();
  private started = false;

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    this.store.setMutationListener(mutation => {
      this.queueMutation(mutation);
    });
    this.themeSvc.setChangeListener(() => {
      this.queueMutation({ kind: 'settings' });
    });

    await this.cloudSync.configure({
      appId: 'english-fluency',
      exportChunks: chunkIds => this.exportChunks(chunkIds),
      mergeChunks: chunks => this.mergeChunks(chunks),
      clearLocalData: async () => {
        this.themeSvc.setTheme('system', { silent: true });
        await this.store.clearLocalOnSignOut();
      },
    });
  }

  private collectDirtyChunks(mutation: FluencyStoreMutation): string[] {
    const dirty = new Set<string>();
    if (mutation.kind === 'days') {
      for (const date of mutation.upserted) dirty.add(dayChunkId(date));
      for (const date of mutation.deleted) dirty.add(dayChunkId(date));
    } else if (mutation.kind === 'settings') {
      dirty.add(SETTINGS_CHUNK_ID);
    } else if (mutation.kind === 'replaceAll') {
      for (const date of mutation.prevDates) dirty.add(dayChunkId(date));
      for (const date of mutation.nextDates) dirty.add(dayChunkId(date));
      dirty.add(SETTINGS_CHUNK_ID);
    }
    return Array.from(dirty);
  }

  private queueMutation(mutation: FluencyStoreMutation): void {
    const now = Date.now();
    const dirtyChunks = this.collectDirtyChunks(mutation);

    this.ledgerQueue = this.ledgerQueue
      .then(async () => {
        const rawLedger = await this.store.getKv<unknown>('syncLedger');
        const ledger = cleanFluencySyncLedger(rawLedger);

        if (mutation.kind === 'days') {
          for (const date of mutation.upserted) {
            ledger.days[date] = now;
            delete ledger.deletedDays[date];
          }
          for (const date of mutation.deleted) {
            delete ledger.days[date];
            ledger.deletedDays[date] = now;
          }
        } else if (mutation.kind === 'settings') {
          ledger.settingsUpdatedAt = now;
        } else if (mutation.kind === 'replaceAll') {
          const nextSet = new Set(mutation.nextDates);
          for (const date of mutation.prevDates) {
            if (!nextSet.has(date)) {
              delete ledger.days[date];
              ledger.deletedDays[date] = now;
            }
          }
          for (const date of mutation.nextDates) {
            ledger.days[date] = now;
            delete ledger.deletedDays[date];
          }
          ledger.settingsUpdatedAt = now;
        }

        await this.store.setKv('syncLedger', ledger);
      })
      .catch(() => {});

    if (dirtyChunks.length > 0) {
      this.cloudSync.markDirty(dirtyChunks);
    }
  }

  private runSerialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.ledgerQueue.then(work, work);
    this.ledgerQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async readSnapshot(): Promise<FluencySnapshot> {
    const [days, rawSettings, rawLedger] = await Promise.all([
      this.store.allDays(),
      this.store.getKv<Settings>('settings'),
      this.store.getKv<FluencySyncLedger>('syncLedger'),
    ]);
    return {
      days,
      settings: normalizeFluencySettings(rawSettings),
      ledger: cleanFluencySyncLedger(rawLedger),
      uiPrefs: {
        theme: this.themeSvc.theme(),
      },
    };
  }

  private async exportChunks(chunkIds?: string[]): Promise<ExportedChunk[]> {
    const snapshot = await this.runSerialized(() => this.readSnapshot());
    return buildFluencyChunks(snapshot, chunkIds);
  }

  private async mergeChunks(remoteChunks: PulledChunk[]): Promise<string[]> {
    if (remoteChunks.length === 0) return [];
    const res = await this.runSerialized(async () => {
      const snapshot = await this.readSnapshot();
      const merged = mergeFluencyChunks(snapshot, remoteChunks);
      if (merged.changed) {
        await this.store.applySyncMerge(merged.days, merged.settings, merged.ledger);
      }
      return merged;
    });
    if (res.changed) {
      if (res.uiPrefs?.theme) {
        this.themeSvc.setTheme(res.uiPrefs.theme, { silent: true });
      }
      await this.store.reloadFromStore();
    }
    return res.localWinsChunks;
  }
}
