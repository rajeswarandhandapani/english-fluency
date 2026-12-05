import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_LESSONS, CLARITY_DRILLS, PHASES, TAMIL_US_SWAPS, TOTAL_DAYS, TRACKS, WEEKS, getTrack, lessonForDay, phaseOf, youglishUrl,
} from '../src/app/core/data/plan.ts';
import {
  STEPS, REVIEW_STEPS, addDays, compareDictation, dayKindFor, dayNumberFor, daysBetween,
  fluencyHistory, makeBackup, makeCalendar, parseBackup, planDayFor, planWeekDates,
  programRows, programTotals, programWeek, reminderDue, reminderFor, statusOf,
  stepsDone, streaks, weekSummary,
} from '../src/app/core/logic/logic.ts';
import { analyzeTranscript, buildAiCoachPrompt, matchesTargetPhrase } from '../src/app/core/logic/analyzer.ts';
import {
  SETTINGS_CHUNK_ID, buildFluencyChunks, dayChunkId, emptyFluencySyncLedger,
  mergeFluencyChunks, normalizeFluencySettings,
} from '../src/app/core/logic/sync-merge.ts';

describe('curriculum integrity (12 weeks / 84 days)', () => {
  it('has 72 unique practice lessons across 3 phases and 12 weekly review days', () => {
    assert.equal(ALL_LESSONS.length, 72);
    assert.equal(TOTAL_DAYS, 84);
    assert.equal(TAMIL_US_SWAPS.length, 25);
    assert.equal(CLARITY_DRILLS.length, 4);
    assert.equal(PHASES.length, 3);

    const swapIds = new Set(TAMIL_US_SWAPS.map(s => s.id));
    const drillIds = new Set(CLARITY_DRILLS.map(d => d.id));
    const proSet = new Set();
    const casSet = new Set();

    for (const lesson of ALL_LESSONS) {
      assert.ok(!proSet.has(lesson.pro.phrase), `duplicate pro phrase: ${lesson.pro.phrase}`);
      assert.ok(!casSet.has(lesson.casual.phrase), `duplicate casual phrase: ${lesson.casual.phrase}`);
      assert.ok(!casSet.has(lesson.pro.phrase), `overlap phrase: ${lesson.pro.phrase}`);
      proSet.add(lesson.pro.phrase);
      casSet.add(lesson.casual.phrase);

      assert.equal(lesson.pro.sentences.length, 4);
      assert.equal(lesson.casual.sentences.length, 4);
      assert.equal(lesson.dictation.length, 2);
      assert.equal(lesson.stories.length, 2);
      assert.equal(lesson.dialogue.turns.length, 6);
      assert.ok(lesson.dialogue.turns.some(t => t.speaker === 'You'), `${lesson.id} missing You turn`);
      assert.ok(swapIds.has(lesson.swapId), `${lesson.id} invalid swapId: ${lesson.swapId}`);
      assert.ok(drillIds.has(lesson.drillId), `${lesson.id} invalid drillId: ${lesson.drillId}`);
    }

    assert.equal(proSet.size, 72);
    assert.equal(casSet.size, 72);
  });

  it('maps Days 1..84 cleanly with every 7th day as a 6-lesson review', () => {
    for (let d = 1; d <= 84; d++) {
      const info = lessonForDay(d);
      if (d % 7 === 0) {
        assert.equal(info.kind, 'review');
        assert.equal(info.lessons.length, 6);
        assert.equal(info.prompts.length, 3);
      } else {
        assert.equal(info.kind, 'practice');
        assert.ok(info.lesson.pro.phrase);
      }
    }
    assert.equal(phaseOf(1).id, 1);
    assert.equal(phaseOf(5).id, 2);
    assert.equal(phaseOf(12).id, 3);
    assert.match(youglishUrl('sanity check'), /^https:\/\/youglish\.com\/pronounce\/sanity%20check\/english\/us$/);
  });
});

describe('dates, plan days, streaks, and weekly totals', () => {
  it('calculates day numbers, wrapping, and DST-safe calendar dates', () => {
    assert.equal(addDays('2026-11-01', 1), '2026-11-02'); // DST transition weekend
    assert.equal(daysBetween('2026-11-01', '2026-11-08'), 7);
    assert.equal(dayNumberFor('2026-11-16', '2026-11-16'), 1);
    assert.equal(dayNumberFor('2026-11-22', '2026-11-16'), 7);
    assert.equal(dayKindFor('2026-11-22', '2026-11-16'), 'review');
    assert.equal(dayKindFor('2026-11-23', '2026-11-16'), 'practice');
    assert.equal(planDayFor('2027-02-08', '2026-11-16'), 1); // Day 85 wraps to Day 1
    assert.equal(programWeek('2026-11-22', '2026-11-16'), 1);
    assert.equal(programWeek('2026-11-23', '2026-11-16'), 2);
    assert.equal(planWeekDates('2026-11-16', 1).length, 7);
  });

  it('tracks statuses, totals, fluency history, and streaks', () => {
    const start = '2026-11-16';
    const days = {
      '2026-11-16': {
        date: '2026-11-16',
        steps: Object.fromEntries(STEPS.map(s => [s, true])),
        minutes: 25,
        transcript: 'We ran a sanity check to figure it out before deployment.',
        durationSec: 30,
        confidence: 'smooth',
        flags: ['have-a-doubt'],
      },
      '2026-11-17': {
        date: '2026-11-17',
        steps: { listen: true },
      },
      '2026-11-22': {
        date: '2026-11-22',
        steps: Object.fromEntries(REVIEW_STEPS.map(s => [s, true])),
        minutes: 30,
      },
    };

    assert.equal(stepsDone(days['2026-11-16'], 'practice'), 5);
    assert.equal(statusOf(days['2026-11-16'], '2026-11-16', { today: '2026-11-22', start }), 'full');
    assert.equal(statusOf(days['2026-11-17'], '2026-11-17', { today: '2026-11-22', start }), 'partial');
    assert.equal(statusOf(undefined, '2026-11-18', { today: '2026-11-22', start }), 'missed');
    assert.equal(statusOf(days['2026-11-22'], '2026-11-22', { today: '2026-11-22', start }), 'review');
    assert.equal(statusOf(undefined, '2026-11-23', { today: '2026-11-22', start }), 'future');

    const w1 = weekSummary(days, planWeekDates(start, 1), 25, start);
    assert.equal(w1.sessions, 3);
    assert.equal(w1.minutes, 60); // 25 + 5 (1/5*25) + 30

    const st = streaks(days, '2026-11-22');
    assert.equal(st.current, 1);
    assert.equal(st.best, 2);

    const rows = programRows(days, start, 25, WEEKS);
    assert.equal(rows.length, 12);
    const totals = programTotals(days, rows, start);
    assert.equal(totals.sessions, 3);
    assert.equal(totals.phrases, 2);

    const hist = fluencyHistory(days);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].words, 11);
    assert.equal(hist[0].wpm, 22);
  });
});

describe('dictation LCS diff', () => {
  it('normalizes contractions and accurately flags missed and extra words', () => {
    const exact = compareDictation("Let's double-check that before I send it.", 'let us double check that before i send it');
    assert.equal(exact.score, 100);
    assert.equal(exact.matched, exact.total);

    const expanded = compareDictation("I'm going to push back.", 'i am gonna push back');
    assert.equal(expanded.score, 100);

    const partial = compareDictation('Did you get a chance to check out that bug yet?', 'did you get chance check out that bug');
    assert.ok(partial.score > 60 && partial.score < 100);
    assert.ok(partial.tokens.some(t => t.state === 'miss' && t.word === 'a'));

    const extra = compareDictation('Hold on a second', 'hold on a quick second');
    assert.ok(extra.tokens.some(t => t.state === 'extra' && t.word === 'quick'));
  });
});

describe('offline transcript habit analyzer', () => {
  it('flags common Tamil-to-US habits and detects target phrase inflections', () => {
    const sample = 'Yesterday only I was having a doubt, so do one thing, let us figure it out and do a sanity check. Actually I will revert back today morning and prepone the call so we discuss about it.';
    const res = analyzeTranscript(sample, {
      durationSec: 20,
      targets: ['sanity check', 'figure out'],
    });
    const ids = new Set(res.flags.map(f => f.id));
    assert.ok(ids.has('trailing-only'));
    assert.ok(ids.has('have-a-doubt'));
    assert.ok(ids.has('do-one-thing'));
    assert.ok(ids.has('stative-ing'));
    assert.ok(ids.has('revert-back'));
    assert.ok(ids.has('today-morning'));
    assert.ok(ids.has('prepone'));
    assert.ok(ids.has('discuss-about'));
    assert.ok(res.wpm > 80);
    assert.deepEqual(res.targetHits, [
      { phrase: 'sanity check', used: true },
      { phrase: 'figure out', used: true },
    ]);

    assert.equal(matchesTargetPhrase('We sorted that weird bug out in ten minutes.', 'sort out'), true);
    assert.equal(matchesTargetPhrase('She pushed back gently on the deadline.', 'push back'), true);
    assert.equal(matchesTargetPhrase('Nothing matches here.', 'push back'), false);

    const prompt = buildAiCoachPrompt({
      dayNumber: 1,
      topic: 'Standup Clarity',
      proPhrase: 'sanity check',
      casualPhrase: 'figure out',
      challengeTitle: '2-Minute Update',
      transcript: sample,
      flags: res.flags,
    });
    assert.match(prompt, /sanity check/);
    assert.match(prompt, /Yesterday only/);
  });

  it('catches remaining habits (myself, kindly, explain me, cope up, order for, passed out, return back, fillers)', () => {
    const sample = 'Myself Raj, kindly explain me how to cope up with load because I passed out in 2015. Let us order for pizza and I will return back soon. Um, like, you know, uh, basically actually actually basically.';
    const res = analyzeTranscript(sample, { durationSec: 30, targets: [] });
    const ids = new Set(res.flags.map(f => f.id));
    assert.ok(ids.has('myself-intro'));
    assert.ok(ids.has('kindly'));
    assert.ok(ids.has('explain-me'));
    assert.ok(ids.has('cope-up'));
    assert.ok(ids.has('passed-out'));
    assert.ok(ids.has('order-for'));
    assert.ok(ids.has('return-back'));
    assert.ok(ids.has('repeat-actually-basically'));
    assert.ok(ids.has('filler-density'));
  });
});

describe('reminders, calendar export, and backups', () => {
  it('checks reminder schedule and builds valid ics calendar', () => {
    const rem = { enabled: true, time: '19:00', days: [1, 3, 5] };
    assert.equal(reminderDue({ reminder: rem, date: '2026-11-16', nowTime: '18:59', day: {}, lastSent: null }), false);
    assert.equal(reminderDue({ reminder: rem, date: '2026-11-16', nowTime: '19:05', day: {}, lastSent: null }), true);
    assert.equal(reminderDue({ reminder: rem, date: '2026-11-16', nowTime: '19:05', day: { steps: { listen: true } }, lastSent: null }), false);

    const info = reminderFor('2026-11-16', '2026-11-16');
    assert.match(info.title, /Day 1: sanity check \+ figure out/);

    const ics = makeCalendar({ startDate: '2026-11-16', reminder: rem, today: '2026-11-16' });
    assert.match(ics, /BEGIN:VCALENDAR/);
    assert.match(ics, /UID:english-fluency-1@local/);
    assert.match(ics, /DTSTART:20261116T190000/);
  });

  it('round-trips valid backups cleanly and rejects invalid JSON', () => {
    const json = makeBackup([
      {
        date: '2026-11-16',
        steps: { listen: true, speak: true, bogus: true },
        dictation: { 0: { text: 'hello', score: 90 } },
        reps: { 'pro-0': 3, bogus: 99 },
        transcript: 'Ran a sanity check.',
        hasRecording: true, // should be stripped so broken audio won't appear after restore
        confidence: 'smooth',
        minutes: 25,
      },
    ], { startDate: '2026-11-16', dailyGoal: 25, challengeSec: 120, rate: 1.0, beep: true }, '2026-11-16T12:00:00Z');

    const parsed = parseBackup(json);
    assert.equal(parsed.days.length, 1);
    assert.deepEqual(parsed.days[0].steps, { listen: true, speak: true });
    assert.deepEqual(parsed.days[0].reps, { 'pro-0': 3 });
    assert.equal(parsed.days[0].hasRecording, undefined);
    assert.equal(parsed.settings.dailyGoal, 25);

    assert.throws(() => parseBackup('{"app":"other"}'), /not an English Fluency backup/);
    assert.throws(() => parseBackup('not json'), /not an English Fluency backup/);
  });
});

describe('Everyday Foundations (Homemaker / Home & Family) track', () => {
  it('has 72 unique practice lessons, 144 unique phrases, 28 foundational swaps, 4 drills, and 12 review days', () => {
    const home = getTrack('everyday-home');
    assert.equal(home.id, 'everyday-home');
    assert.equal(home.lessons.length, 72);
    assert.equal(home.swaps.length, 28);
    assert.equal(home.drills.length, 4);
    assert.equal(home.frameworks.length, 4);
    assert.equal(home.phases.length, 3);
    assert.equal(home.defaultRate, 0.85);
    assert.equal(home.defaultChallengeSec, 60);

    const swapIds = new Set(home.swaps.map(s => s.id));
    const drillIds = new Set(home.drills.map(d => d.id));
    const proSet = new Set();
    const casSet = new Set();

    for (const lesson of home.lessons) {
      assert.ok(!proSet.has(lesson.pro.phrase), `duplicate home pro phrase: ${lesson.pro.phrase}`);
      assert.ok(!casSet.has(lesson.casual.phrase), `duplicate home casual phrase: ${lesson.casual.phrase}`);
      assert.ok(!casSet.has(lesson.pro.phrase), `overlap home phrase: ${lesson.pro.phrase}`);
      proSet.add(lesson.pro.phrase);
      casSet.add(lesson.casual.phrase);

      assert.equal(lesson.pro.sentences.length, 4, `${lesson.id} pro sentences`);
      assert.equal(lesson.casual.sentences.length, 4, `${lesson.id} casual sentences`);
      assert.equal(lesson.dictation.length, 2, `${lesson.id} dictation`);
      assert.equal(lesson.stories.length, 2, `${lesson.id} stories`);
      assert.equal(lesson.dialogue.turns.length, 6, `${lesson.id} dialogue turns`);
      assert.ok(lesson.dialogue.turns.some(t => t.speaker === 'You'), `${lesson.id} missing You turn`);
      assert.ok(swapIds.has(lesson.swapId), `${lesson.id} invalid swapId: ${lesson.swapId}`);
      assert.ok(drillIds.has(lesson.drillId), `${lesson.id} invalid drillId: ${lesson.drillId}`);
    }

    assert.equal(proSet.size, 72);
    assert.equal(casSet.size, 72);

    const day1 = lessonForDay(1, 'everyday-home');
    assert.equal(day1.kind, 'practice');
    assert.equal(day1.lesson.pro.phrase, 'last year');
    assert.equal(day1.lesson.swapId, 'before-year');

    const day7 = lessonForDay(7, 'everyday-home');
    assert.equal(day7.kind, 'review');
    assert.equal(day7.lessons.length, 6);
    assert.equal(day7.prompts.length, 3);
    assert.equal(TRACKS['everyday-home'].lessons.length, 72);
  });

  it('catches foundational Tamil-to-US grammar/time habits like "before year" and generates homemaker AI coach prompt', () => {
    const sample = 'Before year we shifted to a new house, and before two days I did not went to the store because I am having fever. Next to next week my cousin brother is visiting. I am living here since 3 years. After going to home, I told to him to keep the milk in the fridge and off the light, which is more better. I took head bath and took lunch, my son is giving a test, we are out of station, what is your good name?';
    const res = analyzeTranscript(sample, {
      durationSec: 40,
      targets: ['last year', 'a couple of days ago'],
    });
    const ids = new Set(res.flags.map(f => f.id));
    assert.ok(ids.has('before-year'));
    assert.ok(ids.has('next-to-next'));
    assert.ok(ids.has('didnt-past'));
    assert.ok(ids.has('since-duration'));
    assert.ok(ids.has('going-to-home'));
    assert.ok(ids.has('tell-to'));
    assert.ok(ids.has('more-better'));
    assert.ok(ids.has('keep-put'));
    assert.ok(ids.has('off-on-light'));
    assert.ok(ids.has('head-bath-take-food'));
    assert.ok(ids.has('stative-ing'));
    assert.ok(ids.has('out-of-station'));
    assert.ok(ids.has('shift-house'));
    assert.ok(ids.has('give-an-exam'));
    assert.ok(ids.has('cousin-brother'));
    assert.ok(ids.has('good-name'));

    const prompt = buildAiCoachPrompt({
      dayNumber: 1,
      topic: 'Talking About Past Time Clearly',
      proPhrase: 'last year',
      casualPhrase: 'a couple of days ago',
      challengeTitle: '1-Minute Past-Time Story',
      transcript: sample,
      flags: res.flags,
      track: 'everyday-home',
    });
    assert.match(prompt, /homemaker living in the US/i);
    assert.match(prompt, /before year/);
    assert.doesNotMatch(prompt, /senior IT engineer/i);
  });

  it('supports track-aware reminders, calendar export, totals, and backup round-trip', () => {
    const remInfo = reminderFor('2026-11-16', '2026-11-16', 'everyday-home');
    assert.match(remInfo.title, /Day 1: last year \+ a couple of days ago/);

    const ics = makeCalendar({
      startDate: '2026-11-16',
      reminder: { enabled: true, time: '10:00', days: [1, 3, 5] },
      today: '2026-11-16',
      track: 'everyday-home',
    });
    assert.match(ics, /last year/);

    const json = makeBackup(
      [{ date: '2026-11-16', mastered: ['last year', 'turn off'], minutes: 20 }],
      { track: 'everyday-home', startDate: '2026-11-16', dailyGoal: 20, challengeSec: 60, rate: 0.85, beep: true },
      '2026-11-16T12:00:00Z',
    );
    const parsed = parseBackup(json);
    assert.equal(parsed.settings.track, 'everyday-home');
    assert.equal(parsed.settings.challengeSec, 60);
    assert.deepEqual(parsed.days[0].mastered, ['last year', 'turn off']);
  });
});

describe('cloud sync chunking and merge', () => {
  it('builds monthly days-YYYY-MM + settings chunks, strips hasRecording, and skips recording-only days', () => {
    const ledger = emptyFluencySyncLedger();
    ledger.days['2026-11-16'] = 100;
    ledger.days['2026-11-17'] = 150;
    ledger.settingsUpdatedAt = 200;

    const chunks = buildFluencyChunks({
      days: [
        { date: '2026-11-16', steps: { listen: true }, hasRecording: true, transcript: 'ran a sanity check' },
        { date: '2026-11-17', hasRecording: true },
      ],
      settings: normalizeFluencySettings({ startDate: '2026-11-16', track: 'it-pro', dailyGoal: 25 }),
      ledger,
      uiPrefs: { theme: 'corporate' },
    });

    assert.equal(dayChunkId('2026-11-16'), 'days-2026-11');
    assert.equal(dayChunkId('bad-date'), 'days-other');

    const novChunk = chunks.find(c => c.chunkId === 'days-2026-11');
    assert.ok(novChunk);
    assert.equal(novChunk.data.records['2026-11-16'].item.hasRecording, undefined);
    assert.equal(novChunk.data.records['2026-11-16'].item.transcript, 'ran a sanity check');
    assert.equal(novChunk.data.records['2026-11-17'], undefined, 'recording-only day skipped from cloud');

    const settingsChunk = chunks.find(c => c.chunkId === SETTINGS_CHUNK_ID);
    assert.ok(settingsChunk);
    assert.equal(settingsChunk.data.uiPrefs.theme, 'corporate');
  });

  it('merges days via LWW, preserves local hasRecording, reports local wins, and applies tombstones', () => {
    const ledger = emptyFluencySyncLedger();
    ledger.days['2026-11-16'] = 100;
    ledger.days['2026-11-17'] = 500;
    ledger.days['2026-11-18'] = 200;

    const merged = mergeFluencyChunks(
      {
        days: [
          { date: '2026-11-16', steps: { listen: true }, hasRecording: true, win: 'local' },
          { date: '2026-11-17', steps: { listen: true, shadow: true }, win: 'newer-local' },
          { date: '2026-11-18', steps: { listen: true } },
        ],
        settings: normalizeFluencySettings({ startDate: '2026-11-16' }),
        ledger,
      },
      [
        {
          chunkId: 'days-2026-11',
          updatedAt: 999,
          deleted: false,
          data: {
            v: 1,
            kind: 'days',
            records: {
              '2026-11-16': {
                _updatedAt: 300,
                item: { date: '2026-11-16', steps: { listen: true, shadow: true }, win: 'remote', hasRecording: true },
              },
              '2026-11-17': {
                _updatedAt: 200,
                item: { date: '2026-11-17', steps: { listen: true }, win: 'older-remote' },
              },
              '2026-11-18': {
                _updatedAt: 400,
                _deleted: true,
              },
            },
          },
        },
      ],
    );

    assert.equal(merged.changed, true);
    assert.deepEqual(merged.localWinsChunks, ['days-2026-11']);

    const byDate = Object.fromEntries(merged.days.map(d => [d.date, d]));
    assert.equal(byDate['2026-11-16'].win, 'remote');
    assert.equal(byDate['2026-11-16'].hasRecording, true, 'local hasRecording preserved when remote day wins');
    assert.equal(byDate['2026-11-17'].win, 'newer-local');
    assert.equal(byDate['2026-11-17'].hasRecording, undefined);
    assert.equal(byDate['2026-11-18'], undefined);
    assert.equal(merged.ledger.deletedDays['2026-11-18'], 400);
  });

  it('merges settings and uiPrefs.theme via LWW', () => {
    const ledger = emptyFluencySyncLedger();
    ledger.settingsUpdatedAt = 100;

    const res = mergeFluencyChunks(
      {
        days: [],
        settings: normalizeFluencySettings({ track: 'it-pro', dailyGoal: 25 }),
        ledger,
      },
      [
        {
          chunkId: SETTINGS_CHUNK_ID,
          updatedAt: 500,
          deleted: false,
          data: {
            v: 1,
            kind: 'settings',
            _updatedAt: 300,
            value: { track: 'everyday-home', dailyGoal: 30, challengeSec: 60 },
            uiPrefs: { theme: 'corporate' },
          },
        },
      ],
    );

    assert.equal(res.changed, true);
    assert.equal(res.settings.track, 'everyday-home');
    assert.equal(res.settings.dailyGoal, 30);
    assert.equal(res.settings.challengeSec, 60);
    assert.equal(res.uiPrefs?.theme, 'corporate');
    assert.equal(res.ledger.settingsUpdatedAt, 300);
  });
});
