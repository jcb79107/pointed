import { openRoomActions } from './helpers/room-actions';
import { test, expect } from '@playwright/test';
import type { SessionSnapshot } from '../../src/lib/domain';

const fixture = 'http://127.0.0.1:3005';

test('saved notices expire, replacements get a fresh timer, and dismissal works by keyboard', async ({ page, request }) => {
  const snapshot: SessionSnapshot = (await (await request.get(`${fixture}/api/fixture-snapshot`)).json()).snapshot;
  await page.route('**/api/**', route => route.fulfill({ json: { snapshot } }));
  await page.route('**/api/sessions/*/actions', route => {
    const { action } = route.request().postDataJSON();
    if (action === 'reveal') snapshot.round!.status = 'revealed';
    return route.fulfill({ json: { snapshot } });
  });
  await page.clock.install();
  await page.goto(`${fixture}/?screen=live`);
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Refresh ticket preview from Linear', exact: true }).click();
  await expect(page.locator('.room-toast')).toContainText('Ticket preview refreshed');
  await page.clock.runFor(2000);
  await page.getByRole('button', { name: 'Reveal' }).click();
  await page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' }).click();
  await page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ }).click();
  await expect(page.locator('.room-toast [role=status]')).toHaveText('API-342 saved to Linear.');
  await page.clock.runFor(2500);
  await expect(page.locator('.room-toast')).toBeVisible();
  await page.clock.runFor(1500);
  await expect(page.locator('.room-toast')).toHaveCount(0);
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Refresh ticket preview from Linear', exact: true }).click();
  await page.getByRole('button', { name: 'Dismiss notification' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.room-toast')).toHaveCount(0);
});

test('summary contents and revisit buttons remain inset with no horizontal overflow', async ({ page, request }, testInfo) => {
  const snapshot: SessionSnapshot = (await (await request.get(`${fixture}/api/fixture-snapshot`)).json()).snapshot;
  snapshot.status = 'ended';
  snapshot.activeItemId = null;
  snapshot.round = null;
  snapshot.queue = snapshot.queue.map((item, index) => ({ ...item, status: index ? 'skipped' : 'estimated', finalEstimate: index ? null : 2, elapsedSeconds: 368 }));
  await page.route('**/api/**', route => route.fulfill({ json: { snapshot } }));
  await page.goto(`${fixture}/?screen=live`);
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await expect(page.getByRole('heading', { name: 'Session complete' })).toBeVisible();
  for (const row of await page.locator('.summary-item').all()) {
    const bounds = await row.boundingBox();
    for (const child of await row.locator('.summary-ticket > div, em, button').all()) {
      const box = await child.boundingBox();
      expect(box!.x - bounds!.x).toBeGreaterThanOrEqual(16);
      expect(bounds!.x + bounds!.width - box!.x - box!.width).toBeGreaterThanOrEqual(15);
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('summary-spacing.png'), fullPage: true });
});

test('estimate conflicts require explicit confirmation and failed overwrites are not retried', async ({ page, request }) => {
  const snapshot: SessionSnapshot = (await (await request.get(`${fixture}/api/fixture-snapshot`)).json()).snapshot;
  const saves: unknown[] = [];
  await page.route('**/api/**', route => route.fulfill({ json: { snapshot } }));
  await page.route('**/api/sessions/*/actions', route => {
    const input = route.request().postDataJSON();
    if (input.action === 'reveal') snapshot.round!.status = 'revealed';
    if (input.action === 'finalize') {
      saves.push(input);
      return route.fulfill({ status: 409, json: { error: 'Estimate changed in Linear' } });
    }
    return route.fulfill({ json: { snapshot } });
  });
  await page.goto(`${fixture}/?screen=live`);
  await page.getByRole('button', { name: 'Reveal' }).click();
  await page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' }).click();
  await page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ }).click();
  await expect(page.getByRole('dialog', { name: 'Estimate changed in Linear' })).toBeVisible();
  expect(saves).toEqual([{ action: 'finalize', estimate: 2, expectedRoundId: snapshot.round!.id }]);
  await page.getByRole('button', { name: 'Save my estimate' }).click();
  await expect(page.locator('.room-alert')).toHaveText('Estimate changed in Linear');
  await expect(page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ })).toBeEnabled();
  expect(saves).toEqual([{ action: 'finalize', estimate: 2, expectedRoundId: snapshot.round!.id }, { action: 'finalize', estimate: 2, expectedRoundId: snapshot.round!.id, overwrite: true }]);
});

test('conflict confirmation keeps its original round after polling and stale saves refresh without overwrite prompts', async ({ page, request }) => {
  const snapshot: SessionSnapshot = (await (await request.get(`${fixture}/api/fixture-snapshot`)).json()).snapshot;
  const originalRoundId = snapshot.round!.id;
  const saves: Record<string, unknown>[] = [];
  let refreshes = 0;
  await page.route('**/api/**', route => {
    if (route.request().url().endsWith('/snapshot')) refreshes++;
    return route.fulfill({ json: { snapshot } });
  });
  await page.route('**/api/sessions/*/actions', route => {
    const input = route.request().postDataJSON();
    if (input.action === 'reveal') snapshot.round!.status = 'revealed';
    if (input.action === 'finalize') {
      saves.push(input);
      return route.fulfill({ status: 409, json: saves.length === 1
        ? { error: 'Estimate changed in Linear' }
        : { code: 'STALE_ROUND', error: 'The voting round changed. Review the current ticket and estimate before saving again.' } });
    }
    return route.fulfill({ json: { snapshot } });
  });
  await page.goto(`${fixture}/?screen=live`);
  await page.getByRole('button', { name: 'Reveal' }).click();
  await page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' }).click();
  await page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ }).click();
  await expect(page.getByRole('dialog', { name: 'Estimate changed in Linear' })).toBeVisible();
  snapshot.round!.id = 'new-round';
  snapshot.round!.number += 1;
  const before = refreshes;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => refreshes).toBeGreaterThan(before);
  await expect(page.getByText(`Round ${snapshot.round!.number} ·`, { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Save my estimate' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.room-alert')).toContainText('The voting round changed');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(saves).toEqual([
    { action: 'finalize', estimate: 2, expectedRoundId: originalRoundId },
    { action: 'finalize', estimate: 2, expectedRoundId: originalRoundId, overwrite: true },
  ]);
  await expect.poll(() => refreshes).toBeGreaterThan(before + 1);
});

test('skip targets the displayed round and refreshes without retrying a stale action', async ({ page, request }) => {
  const snapshot: SessionSnapshot = (await (await request.get(`${fixture}/api/fixture-snapshot`)).json()).snapshot;
  const expectedRoundId = snapshot.round!.id;
  const commands: unknown[] = [];
  await page.route('**/api/**', route => route.fulfill({ json: { snapshot } }));
  await page.route('**/api/sessions/*/actions', route => {
    commands.push(route.request().postDataJSON());
    snapshot.round!.id = 'replacement';
    snapshot.round!.number++;
    return route.fulfill({ status: 409, json: { code: 'STALE_ROUND', error: 'The voting round changed.' } });
  });
  await page.goto(`${fixture}/?screen=live`);
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(page.locator('.room-alert')).toContainText('The voting round changed');
  await expect(page.getByText(`Round ${snapshot.round!.number} ·`, { exact: false })).toBeVisible();
  expect(commands).toEqual([{ action: 'skip', expectedRoundId }]);
});

test('changing a vote while the first is still sending keeps cards usable and sends the latest choice', async ({ page, request }) => {
  const snapshot: SessionSnapshot = (await (await request.get(`${fixture}/api/fixture-snapshot`)).json()).snapshot;
  const me = snapshot.participants.find(p => p.id === snapshot.currentUserId)!;
  me.votingEnabled = true;
  snapshot.round!.eligibleVoterIds = [...new Set([...snapshot.round!.eligibleVoterIds, me.id])];
  const sent: { value: unknown; expectedRoundId: unknown }[] = [];
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
  await page.route('**/api/**', route => route.fulfill({ json: { snapshot } }));
  await page.route('**/api/sessions/*/vote', async route => {
    const body = route.request().postDataJSON();
    sent.push(body);
    if (sent.length === 1) await firstHeld;
    me.hasVoted = true;
    me.vote = body.value;
    return route.fulfill({ json: { snapshot: structuredClone(snapshot) } });
  });
  await page.goto(`${fixture}/?screen=live`);
  const one = page.getByRole('button', { name: '1 points, shortcut 1', exact: true });
  const three = page.getByRole('button', { name: '3 points, shortcut 3', exact: true });
  await one.click();
  await expect(one).toHaveAttribute('aria-pressed', 'true');
  // The first request is still pending: no card may be disabled or look faded.
  await expect(three).toBeEnabled();
  await three.click();
  await expect(three).toHaveAttribute('aria-pressed', 'true');
  await expect(one).toHaveAttribute('aria-pressed', 'false');
  expect(sent).toHaveLength(1);
  releaseFirst();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent).toEqual([
    { value: 1, expectedRoundId: snapshot.round!.id },
    { value: 3, expectedRoundId: snapshot.round!.id },
  ]);
  await expect(three).toHaveAttribute('aria-pressed', 'true');
  await expect(one).toHaveAttribute('aria-pressed', 'false');
});
