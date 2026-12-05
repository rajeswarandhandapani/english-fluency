// Pure domain chunking and multi-device merge logic for English Fluency cloud sync.

import { mergeRecordMap, type ExportedChunk, type PulledChunk } from '../../kit/cloud-sync';
import { DEFAULT_TRACK } from '../data/plan';
import { DEFAULT_REMINDER, cleanSettings, isEmptyDay } from './logic';
import type { DayLog, Settings } from '../models';

export const SETTINGS_CHUNK_ID = 'settings';

const YYYY_MM_RE = /^\d{4}-\d{2}/;

export interface FluencyUiPrefs {
  theme?: string;
}

export interface FluencySyncLedger {
  days: Record<string, number>;
  deletedDays: Record<string, number>;
  settingsUpdatedAt: number;
}

export interface FluencySnapshot {
  days: DayLog[];
  settings: Settings;
  ledger: FluencySyncLedger;
  uiPrefs?: FluencyUiPrefs;
}

interface SyncRecord<T> {
  item?: T;
  _updatedAt: number;
  _deleted?: boolean;
}

interface DaysChunkPayload {
  v: 1;
  kind: 'days';
  records: Record<string, SyncRecord<DayLog>>;
}

interface SettingsChunkPayload {
  v: 1;
  kind: 'settings';
  value: Settings;
  uiPrefs?: FluencyUiPrefs;
  _updatedAt: number;
}

export function dayChunkId(date: string): string {
  const m = date?.match(YYYY_MM_RE);
  return m ? `days-${m[0]}` : 'days-other';
}

export function emptyFluencySyncLedger(): FluencySyncLedger {
  return {
    days: {},
    deletedDays: {},
    settingsUpdatedAt: 0,
  };
}

export function cleanFluencySyncLedger(raw: unknown): FluencySyncLedger {
  const base = emptyFluencySyncLedger();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<FluencySyncLedger>;

  if (r.days && typeof r.days === 'object') {
    for (const [k, v] of Object.entries(r.days)) {
      if (typeof v === 'number' && Number.isFinite(v)) base.days[k] = v;
    }
  }
  if (r.deletedDays && typeof r.deletedDays === 'object') {
    for (const [k, v] of Object.entries(r.deletedDays)) {
      if (typeof v === 'number' && Number.isFinite(v)) base.deletedDays[k] = v;
    }
  }
  if (typeof r.settingsUpdatedAt === 'number' && Number.isFinite(r.settingsUpdatedAt)) {
    base.settingsUpdatedAt = r.settingsUpdatedAt;
  }
  return base;
}

export function normalizeFluencySettings(raw: unknown): Settings {
  const cleaned = cleanSettings(raw);
  return {
    track: cleaned.track ?? DEFAULT_TRACK,
    startDate: cleaned.startDate ?? null,
    dailyGoal: cleaned.dailyGoal ?? 25,
    challengeSec: cleaned.challengeSec ?? 120,
    rate: cleaned.rate ?? 1.0,
    voiceName: cleaned.voiceName ?? null,
    beep: cleaned.beep ?? true,
    reminder: cleaned.reminder ?? { ...DEFAULT_REMINDER, days: [...DEFAULT_REMINDER.days] },
    lastBackup: null,
    lastReminder: null,
  };
}

/** Strips device-local audio flags before cloud export or comparison. */
export function stripLocalOnlyFields(day: DayLog): DayLog {
  const { hasRecording: _ignored, ...rest } = day;
  return rest;
}

export function buildFluencyChunks(
  snapshot: FluencySnapshot,
  onlyChunkIds?: string[],
): ExportedChunk[] {
  const filterSet = onlyChunkIds ? new Set(onlyChunkIds) : null;
  const { ledger } = snapshot;

  const dayChunks = new Map<string, Record<string, SyncRecord<DayLog>>>();
  const ensureDayChunk = (cid: string): Record<string, SyncRecord<DayLog>> => {
    let map = dayChunks.get(cid);
    if (!map) {
      map = {};
      dayChunks.set(cid, map);
    }
    return map;
  };

  for (const day of snapshot.days) {
    const stripped = stripLocalOnlyFields(day);
    if (isEmptyDay(stripped)) continue;
    const cid = dayChunkId(stripped.date);
    ensureDayChunk(cid)[stripped.date] = {
      item: stripped,
      _updatedAt: ledger.days[stripped.date] ?? 1,
    };
  }
  for (const [date, deletedAt] of Object.entries(ledger.deletedDays)) {
    const map = ensureDayChunk(dayChunkId(date));
    if (!map[date]) {
      map[date] = { _deleted: true, _updatedAt: deletedAt };
    }
  }

  const settingsPayload: SettingsChunkPayload = {
    v: 1,
    kind: 'settings',
    value: snapshot.settings,
    ...(snapshot.uiPrefs ? { uiPrefs: snapshot.uiPrefs } : {}),
    _updatedAt: ledger.settingsUpdatedAt || 1,
  };

  const out: ExportedChunk[] = [];
  if (filterSet) {
    for (const cid of filterSet) {
      if (cid.startsWith('days-')) {
        out.push({
          chunkId: cid,
          data: {
            v: 1,
            kind: 'days',
            records: dayChunks.get(cid) ?? {},
          } satisfies DaysChunkPayload,
        });
      } else if (cid === SETTINGS_CHUNK_ID) {
        out.push({ chunkId: SETTINGS_CHUNK_ID, data: settingsPayload });
      }
    }
    return out;
  }

  for (const [cid, records] of dayChunks.entries()) {
    out.push({
      chunkId: cid,
      data: { v: 1, kind: 'days', records } satisfies DaysChunkPayload,
    });
  }
  out.push({ chunkId: SETTINGS_CHUNK_ID, data: settingsPayload });
  return out;
}

export function mergeFluencyChunks(
  local: FluencySnapshot,
  remoteChunks: PulledChunk[],
): {
  days: DayLog[];
  settings: Settings;
  uiPrefs?: FluencyUiPrefs;
  ledger: FluencySyncLedger;
  changed: boolean;
  localWinsChunks: string[];
} {
  const ledger = cleanFluencySyncLedger(local.ledger);
  const localHasRecording = new Set(local.days.filter(d => d.hasRecording).map(d => d.date));
  const dayMap = new Map<string, DayLog>(local.days.map(d => [d.date, { ...d }]));
  let settings = local.settings;
  let uiPrefs: FluencyUiPrefs | undefined;
  let changed = false;
  const localWinsChunks = new Set<string>();

  for (const chunk of remoteChunks) {
    if (chunk.deleted || !chunk.data || typeof chunk.data !== 'object') continue;
    const payload = chunk.data as Partial<DaysChunkPayload | SettingsChunkPayload>;

    if (payload.kind === 'days' && payload.records && typeof payload.records === 'object') {
      const localRecs: Record<string, SyncRecord<DayLog>> = {};
      for (const d of dayMap.values()) {
        if (dayChunkId(d.date) === chunk.chunkId) {
          const stripped = stripLocalOnlyFields(d);
          if (!isEmptyDay(stripped)) {
            localRecs[d.date] = {
              item: stripped,
              _updatedAt: ledger.days[d.date] ?? 1,
            };
          }
        }
      }
      for (const [date, deletedAt] of Object.entries(ledger.deletedDays)) {
        if (dayChunkId(date) === chunk.chunkId && !localRecs[date]) {
          localRecs[date] = { _deleted: true, _updatedAt: deletedAt };
        }
      }

      const res = mergeRecordMap(
        localRecs,
        payload.records as Record<string, SyncRecord<DayLog>>,
      );
      if (res.changed) changed = true;
      if (res.localWins.length > 0) localWinsChunks.add(chunk.chunkId);

      for (const [date, rec] of Object.entries(res.merged)) {
        if (rec._deleted) {
          dayMap.delete(date);
          delete ledger.days[date];
          ledger.deletedDays[date] = rec._updatedAt || Date.now();
        } else if (rec.item) {
          const nextItem = stripLocalOnlyFields(rec.item);
          if (localHasRecording.has(date)) {
            nextItem.hasRecording = true;
          }
          dayMap.set(date, nextItem);
          ledger.days[date] = rec._updatedAt || 1;
          delete ledger.deletedDays[date];
        }
      }
    } else if (payload.kind === 'settings') {
      const remotePayload = payload as Partial<SettingsChunkPayload>;
      const remoteTs = typeof remotePayload._updatedAt === 'number' ? remotePayload._updatedAt : 0;
      const localTs = ledger.settingsUpdatedAt || 0;
      if (remoteTs > localTs && remotePayload.value) {
        settings = normalizeFluencySettings(remotePayload.value);
        if (remotePayload.uiPrefs && typeof remotePayload.uiPrefs === 'object') {
          const p = remotePayload.uiPrefs as Record<string, unknown>;
          if (typeof p['theme'] === 'string') {
            uiPrefs = { theme: p['theme'] };
          }
        }
        ledger.settingsUpdatedAt = remoteTs;
        changed = true;
      } else if (localTs > remoteTs) {
        localWinsChunks.add(SETTINGS_CHUNK_ID);
      }
    }
  }

  return {
    days: Array.from(dayMap.values()),
    settings,
    ...(uiPrefs ? { uiPrefs } : {}),
    ledger,
    changed,
    localWinsChunks: Array.from(localWinsChunks),
  };
}
