// End-to-end Playwright browser test against production Angular dist/ output. Usage: npm run test:browser
const { chromium } = require('playwright');
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { DIST_ROOT, start } = require('../scripts/serve-dist.cjs');

const PORT = 4184;
const URL = `http://localhost:${PORT}/`;
const SYNC_URL = 'https://sync.rajeswarandhandapani.com';
const OUT = path.join(__dirname, '..', 'test-output');
const MONDAY = new Date('2026-11-16T09:00:00');
const SUNDAY_DAY7 = new Date('2026-11-22T09:00:00');

/** Opens a main tab the way a person does: scroll back up to the top bar, and on phones open its menu. */
async function openTab(page, label) {
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('.nav-collapsed').waitFor({ state: 'detached' });
  const menu = page.locator('[data-testid="nav-menu-btn"]');
  if (await menu.isVisible()) await menu.click();
  await page.locator('header nav button', { hasText: label }).click();
}

const nav = openTab;
const testId = (page, id) => page.locator(`[data-testid="${id}"]`);

async function waitText(loc, expected) {
  await loc.filter({ hasText: expected }).waitFor();
  assert.equal((await loc.textContent()).trim(), expected);
}

async function noOverflow(page, label) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(wide <= 0, `${label} overflows sideways by ${wide}px`);
}

async function setupMockCloudSync(ctx) {
  const mockChunks = new Map();
  const putLog = [];
  let deleteCalls = 0;
  let serverSeq = 1000;

  await ctx.route(`${SYNC_URL}/**`, async route => {
    const req = route.request();
    const url = req.url();
    const method = req.method();

    if (url.endsWith('/auth/login') && method === 'POST') {
      const body = req.postDataJSON();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          token: 'mock-jwt',
          userId: body.userId,
          expiresAt: Math.max(Date.now(), MONDAY.getTime()) + 90 * 86400_000,
        }),
      });
    }

    if (url.includes('/sync/english-fluency/chunks') && method === 'GET') {
      const parsed = new globalThis.URL(url);
      const since = Number(parsed.searchParams.get('since') || '0');
      const rows = [];
      for (const c of mockChunks.values()) {
        if (c.updatedAt > since) rows.push(c);
      }
      rows.sort((a, b) => a.updatedAt - b.updatedAt);
      const cursor = rows.length ? rows[rows.length - 1].updatedAt : since;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          appId: 'english-fluency',
          serverTime: ++serverSeq,
          cursor,
          chunks: rows,
        }),
      });
    }

    if (url.endsWith('/sync/english-fluency/chunks') && method === 'PUT') {
      const body = req.postDataJSON();
      const seq = ++serverSeq;
      for (const item of body.chunks) {
        mockChunks.set(item.chunkId, {
          chunkId: item.chunkId,
          payload: item.payload,
          encrypted: Boolean(item.encrypted),
          updatedAt: seq,
          deleted: Boolean(item.deleted),
        });
      }
      putLog.push(body.chunks);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          appId: 'english-fluency',
          serverTime: seq,
          saved: body.chunks.length,
        }),
      });
    }

    if (url.endsWith('/sync/english-fluency') && method === 'DELETE') {
      deleteCalls += 1;
      mockChunks.clear();
      return route.fulfill({ status: 200, body: '{"appId":"english-fluency","deleted":true}' });
    }

    return route.fulfill({ status: 404, body: '{"error":"Not found"}' });
  });

  return { mockChunks, putLog, getDeleteCalls: () => deleteCalls };
}

async function signIn(pg, userId = 'alex', password = 'test-pass') {
  const gate = pg.locator('[data-testid="auth-gate"]');
  await gate.waitFor();
  await gate.getByLabel('User ID').fill(userId);
  await gate.getByLabel('Password').fill(password);
  await gate.locator('kit-cloud-sync-card button[type="submit"]').click();
  await gate.waitFor({ state: 'detached', timeout: 10000 });
}

(async () => {
  assert.ok(fs.existsSync(path.join(DIST_ROOT, 'index.html')), 'dist index.html missing — run npm run build first');
  assert.ok(fs.existsSync(path.join(DIST_ROOT, 'ngsw-worker.js')), 'ngsw-worker.js missing from dist');
  assert.ok(fs.existsSync(path.join(DIST_ROOT, 'ngsw.json')), 'ngsw.json missing from dist');

  fs.mkdirSync(OUT, { recursive: true });
  const server = await start(PORT);
  const browser = await chromium.launch()
    .catch(() => chromium.launch({ channel: 'chrome' }))
    .catch(() => chromium.launch({ channel: 'msedge' }));
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const cloud = await setupMockCloudSync(context);
  const page = await context.newPage();

  const errors = [];
  const external = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) {
      errors.push(m.text());
    }
  });
  context.on('request', r => {
    if (
      !r.url().startsWith(URL) &&
      !r.url().startsWith(SYNC_URL) &&
      !r.url().startsWith('blob:') &&
      !r.url().startsWith('data:')
    ) {
      external.push(r.url());
    }
  });

  await page.clock.install({ time: MONDAY });

  // 0. Auth gate hides nav until signed in; signing in reveals workspace.
  await page.goto(URL);
  await page.locator('[data-testid="auth-gate"]').waitFor();
  assert.equal(await page.locator('header nav').count(), 0, 'nav hidden before sign in');
  await signIn(page);

  // 1. First-run setup screen
  await page.getByRole('heading', { name: 'Start your 12 weeks' }).waitFor();
  assert.equal(await page.locator('input[type=date]').inputValue(), '2026-11-16');
  await page.getByRole('combobox', { name: 'Daily practice goal' }).selectOption('25');
  await page.getByRole('button', { name: 'Start the plan' }).click();

  // 2. Day 1 loads cleanly with 5 steps
  await page.getByRole('heading', { name: 'Today, Nov 16' }).waitFor();
  assert.ok(await page.getByText('Day 1 of 84 · Week 1: Ear & Habit Reset').isVisible());
  await waitText(testId(page, 'step-count'), '0 of 5 steps');
  assert.ok(await page.getByRole('button', { name: 'Next day' }).isDisabled(), 'future days cannot be logged');
  await noOverflow(page, 'Today initial');

  // 3. Step 1: Dictation check + YouGlish external links
  await page.getByRole('textbox', { name: 'Type what you hear clip 1' }).fill('Did you get a chance to check out that bug yet?');
  await testId(page, 'check-clip-0').click();
  await testId(page, 'diff-clip-0').getByText('Match: 100%').waitFor();

  await page.getByRole('textbox', { name: 'Type what you hear clip 2' }).fill('What are we gonna do tonight?');
  await testId(page, 'check-clip-1').click();
  await waitText(testId(page, 'step-count'), '1 of 5 steps');

  const ygLink = page.getByRole('link', { name: /Hear "sanity check"/ });
  assert.equal(await ygLink.getAttribute('target'), '_blank');
  assert.equal(await ygLink.getAttribute('rel'), 'noopener noreferrer');
  assert.match(await ygLink.getAttribute('href'), /^https:\/\/youglish\.com\/pronounce\//);

  // 4. Step 2: Phrase reps, Tamil->US swap, clarity drill
  await page.locator('[data-step="shadow"] summary').click();
  const rep0 = testId(page, 'rep-pro-0');
  await rep0.click();
  await rep0.click();
  await rep0.click();
  await waitText(rep0, '3/3');
  assert.ok(await rep0.evaluate(e => e.classList.contains('hit')));
  assert.ok(await page.getByText('Daily Swap · Work').isVisible());
  assert.ok(await page.getByText('60-Second Clarity Drill').isVisible());
  await testId(page, 'done-shadow').click();

  // 5. Step 3: Stories + Dialogue Role-Play mode
  await page.locator('[data-step="story"] summary').click();
  assert.ok(await page.locator('mark.conn').count() >= 3);
  await testId(page, 'roleplay-toggle').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="roleplay-toggle"]')?.getAttribute('aria-pressed') === 'true');
  await page.getByRole('button', { name: '▶ Play Dialogue' }).click();
  await page.clock.runFor(600);
  await page.getByText('Your turn — speak your line aloud, then tap Next.').waitFor();
  await page.getByRole('button', { name: 'Next line →' }).click();
  await page.getByRole('button', { name: '⏹ Stop' }).click();
  await testId(page, 'done-story').click();

  // 6. Step 4: Speaking timer + transcript + XSS safety
  await page.locator('[data-step="speak"] summary').click();
  await testId(page, 'start-speaking-timer').click();
  await page.locator('#timer-bar').waitFor();
  await waitText(page.locator('#timer-time'), '2:00');
  await page.getByRole('button', { name: '30 seconds more' }).click();
  await waitText(page.locator('#timer-time'), '2:30');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await page.locator('#timer-bar').waitFor({ state: 'hidden' });

  const sampleTranscript = 'Yesterday only I was having a doubt, so do one thing, let us figure it out and do a sanity check. <img src=x onerror="window.__xss=1">';
  await page.getByRole('textbox', { name: 'Spoken transcript or key points' }).fill(sampleTranscript);
  await waitText(testId(page, 'transcript-status'), 'Saved');
  await waitText(page.locator('[data-target-chip="sanity check"]'), '✓ Used: sanity check');
  await waitText(page.locator('[data-target-chip="figure out"]'), '✓ Used: figure out');
  await testId(page, 'done-speak').click();

  // 7. Step 5: Offline habit analyzer, confidence, win, finish day
  await page.locator('[data-step="review"] summary').click();
  const analyzerBox = testId(page, 'analyzer-output');
  await analyzerBox.getByText(/Emphasis "only" transfer/).waitFor();
  assert.ok(await analyzerBox.getByText(/"Have a doubt" phrasing/).isVisible());
  assert.ok(await analyzerBox.getByText(/"Do one thing" command/).isVisible());

  await page.locator('[data-confidence="steady"]').click();
  await page.waitForFunction(() => document.querySelector('[data-confidence="steady"]')?.getAttribute('aria-pressed') === 'true');
  await page.getByRole('textbox', { name: 'Win of the day' }).fill('Used BLUF cleanly in standup');
  await testId(page, 'finish-day').click();
  await waitText(testId(page, 'step-count'), '5 of 5 steps');
  await waitText(testId(page, 'week-minutes'), '25 of 150 min');
  await page.screenshot({ path: path.join(OUT, 'today.png'), fullPage: true });

  // 8. Reload persistence & XSS check
  await page.reload();
  await page.getByRole('heading', { name: 'Today, Nov 16' }).waitFor();
  await waitText(testId(page, 'step-count'), '5 of 5 steps');
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  await page.locator('[data-step="speak"] summary').click();
  assert.equal(await page.getByRole('textbox', { name: 'Spoken transcript or key points' }).inputValue(), sampleTranscript);

  // 9. Progress view
  await nav(page, 'Progress');
  await waitText(testId(page, 'total-sessions'), '1 of 84');
  await waitText(testId(page, 'total-minutes'), '25');
  await waitText(testId(page, 'current-streak'), '1 day');
  await waitText(testId(page, 'phrases-practiced'), '2 of 144');
  assert.equal(await page.locator('.calendar .cell').count(), 84);
  assert.equal(await page.locator('.calendar [data-date="2026-11-16"]').getAttribute('data-s'), 'full');
  await page.locator('.bar-min').first().waitFor();
  await page.locator('.dot-fluency').first().waitFor();
  assert.ok(await page.getByText('Top Caught Habits').isVisible());
  await noOverflow(page, 'Progress');
  await page.screenshot({ path: path.join(OUT, 'progress.png'), fullPage: true });

  // 10. Reference view
  await nav(page, 'Reference');
  await page.getByRole('heading', { name: 'Reference' }).waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[data-swap]').length === 25);
  await page.getByRole('searchbox', { name: 'Search upgrades, idioms, or drills' }).fill('prepone');
  await page.waitForFunction(() => document.querySelectorAll('[data-swap]').length === 1);
  await page.getByRole('searchbox', { name: 'Search upgrades, idioms, or drills' }).fill('');
  await page.waitForFunction(() => document.querySelectorAll('[data-swap]').length === 25);
  assert.ok(await page.getByText('4 Physical Clarity Drills').isVisible());
  assert.ok(await page.getByText('12-Week Curriculum Index').isVisible());
  await noOverflow(page, 'Reference');

  // 11. Data view: theme switcher, settings, reminder, .ics, backup, erase, bad file rejection, restore
  await nav(page, 'Settings');
  await noOverflow(page, 'Data');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  await page.clock.runFor(1500);
  const uploadedIds = cloud.putLog.flat().map(c => c.chunkId);
  assert.ok(uploadedIds.includes('settings'), 'settings + theme auto-synced to cloud');
  assert.ok(uploadedIds.includes('days-2026-11'), 'practice days auto-synced to cloud');
  const novCloudPayload = JSON.parse(cloud.mockChunks.get('days-2026-11').payload);
  assert.equal(novCloudPayload.records['2026-11-16'].item.hasRecording, undefined, 'hasRecording omitted from cloud payload');

  const countLocalDays = () => page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('english-fluency', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const c = db.transaction('days', 'readonly').objectStore('days').count();
      c.onsuccess = () => { db.close(); resolve(c.result); };
      c.onerror = () => reject(c.error);
    };
  }));

  // Phones keep Sign out in Settings, so use the wider top bar here.
  const before = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('[data-testid="nav-logout-btn"]').isVisible(), false, 'no Sign out in the phone bar');
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('[data-testid="nav-logout-btn"]').click();
  await page.setViewportSize(before);
  await page.locator('[data-testid="auth-gate"]').waitFor();
  assert.equal(await countLocalDays(), 0, 'local practice days wiped on logout');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), null, 'theme reset on logout');
  assert.equal(cloud.getDeleteCalls(), 0, 'cloud backup preserved on logout');

  await signIn(page, 'alex', 'test-pass');
  await page.getByRole('heading', { name: 'Today, Nov 16' }).waitFor();
  await waitText(testId(page, 'step-count'), '5 of 5 steps');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark', 'theme restored from cloud');
  await nav(page, 'Settings');
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('system');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), null);
  await page.clock.runFor(1200);

  assert.equal(await page.getByLabel('Reminder time').inputValue(), '19:00');
  await page.getByRole('checkbox', { name: 'Daily practice reminder' }).check();
  await page.getByLabel('Reminder time').fill('18:30');
  await page.getByRole('button', { name: 'Remind on Sunday' }).click();
  await page.getByRole('button', { name: 'Test reminder' }).click();
  await page.locator('#toast', { hasText: 'Day 1: sanity check' }).waitFor();

  const [icsDl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Add to calendar (.ics)' }).click()]);
  assert.equal(icsDl.suggestedFilename(), 'english-fluency-reminders.ics');
  const icsPath = path.join(OUT, icsDl.suggestedFilename());
  await icsDl.saveAs(icsPath);
  const icsText = fs.readFileSync(icsPath, 'utf8');
  assert.match(icsText, /DTSTART:20261116T183000/);
  assert.match(icsText, /SUMMARY:English Fluency/);

  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download backup' }).click()]);
  assert.equal(dl.suggestedFilename(), 'english-fluency-2026-11-16.json');
  const backupPath = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(backupPath);

  await page.getByRole('button', { name: 'Erase all data' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Erase' }).click();
  await page.getByRole('heading', { name: 'Start your 12 weeks' }).waitFor();

  await nav(page, 'Settings');
  await page.locator('input[type=file]').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"app":"wrong"}') });
  await page.locator('#toast', { hasText: 'not an English Fluency backup' }).waitFor();

  await page.locator('input[type=file]').setInputFiles(backupPath);
  await page.locator('dialog').getByRole('button', { name: 'Replace' }).click();
  await page.getByRole('heading', { name: 'Today, Nov 16' }).waitFor();
  await waitText(testId(page, 'step-count'), '5 of 5 steps');
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  await page.clock.runFor(1200);

  // 12. Day 7 Weekly Story Review screen verification (advance clock to Sunday Nov 22)
  await page.clock.setFixedTime(SUNDAY_DAY7);
  await page.reload();
  await page.getByRole('heading', { name: 'Today, Nov 22' }).waitFor();
  assert.ok(await page.getByText('Weekly Story Review · Week 1').isVisible());
  assert.equal(await page.getByRole('checkbox', { name: /^Feels natural:/ }).count(), 12);

  // 12b. Switch to Everyday Foundations (Homemaker / Home & Family) track and verify UI + swaps
  await nav(page, 'Settings');
  await page.getByRole('combobox', { name: 'Learning track' }).selectOption('everyday-home');
  await page.locator('#toast', { hasText: 'Switched to Everyday Foundations track.' }).waitFor();

  await nav(page, 'Reference');
  await page.waitForFunction(() => document.querySelectorAll('[data-swap]').length === 28);
  await page.getByRole('searchbox', { name: 'Search upgrades, idioms, or drills' }).fill('before year');
  await page.waitForFunction(() => document.querySelectorAll('[data-swap]').length === 1);
  await page.getByRole('searchbox', { name: 'Search upgrades, idioms, or drills' }).fill('');
  await page.waitForFunction(() => document.querySelectorAll('[data-swap]').length === 28);
  await noOverflow(page, 'Reference Everyday Foundations');

  await nav(page, 'Today');
  await page.getByRole('heading', { name: 'Today, Nov 22' }).waitFor();
  assert.ok(await page.getByText('last year', { exact: true }).isVisible());
  assert.ok(await page.getByText('a couple of days ago', { exact: true }).isVisible());

  // 13. Narrow phone viewport check (320px)
  await page.setViewportSize({ width: 320, height: 640 });
  await noOverflow(page, 'Today at 320px');
  await page.setViewportSize({ width: 390, height: 844 });

  // 14. Angular Service Worker offline reload + Dark Mode + Manifest icon verification
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.getByRole('heading', { name: 'Today, Nov 22' }).waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading', { name: 'Today, Nov 22' }).waitFor();
  await context.setOffline(false);

  // 14b. A theme saved before kit 1.1 keeps its light or dark side.
  for (const [saved, expected] of [['corporate', 'light'], ['sunset', 'dark']]) {
    await page.evaluate(id => localStorage.setItem('pwa-kit-theme', id), saved);
    await page.reload();
    await page.getByRole('heading', { name: 'Today, Nov 22' }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), expected, `${saved} becomes ${expected}`);
  }
  await page.evaluate(() => localStorage.removeItem('pwa-kit-theme'));
  await page.reload();
  await page.getByRole('heading', { name: 'Today, Nov 22' }).waitFor();

  // 14c. Navigation: a menu button on phones, links across the top on anything wider.
  for (const [width, height] of [[390, 844], [820, 1180], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(300);
    const bar = await page.locator('.app-header').boundingBox();
    assert.ok(bar.x === 0 && bar.y === 0 && bar.width === width && bar.height < 72, `the bar runs across the top at ${width}px`);
    assert.equal(await page.locator('[data-testid="nav-menu-btn"]').isVisible(), width < 640, `menu button at ${width}px`);
    assert.equal(await page.locator('nav.app-nav').isVisible(), width >= 640, `links at ${width}px`);
    await noOverflow(page, `Today at ${width}px`);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: path.join(OUT, 'today-dark.png'), fullPage: true });

  const manifest = JSON.parse(fs.readFileSync(path.join(DIST_ROOT, 'manifest.webmanifest'), 'utf8'));
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(DIST_ROOT, icon.src)), `${icon.src} is missing from dist`);
  }

  assert.deepEqual(errors, [], 'page errors');
  assert.deepEqual(external, [], 'requests to other sites');
  await browser.close();
  server.close();
  console.log('Browser test passed.');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
