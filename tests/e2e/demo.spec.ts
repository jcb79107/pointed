import { browseAgenda, openRoomActions } from './helpers/room-actions';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Demo interactions are local simulations; never submit to authenticated APIs.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => route.abort('blockedbyclient'));
});

test('skip the whole queue and show accurate results', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/demo');
  await expect(page.getByRole('button', { name: /^(Needs details|Split|Park)$/ })).toHaveCount(0);
  for (const title of ['Retry failed webhook deliveries', 'Add workspace usage limits', 'Audit log CSV export']) {
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
  }
  await expect(page.locator('.session-summary')).toContainText('0 estimated');
  await expect(page.locator('.summary-list em.skipped')).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Skip', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('reveal, revise a round, and save an explicit estimate', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(page.locator('.vote-line')).toBeVisible();
  await page.getByRole('button', { name: 'Vote again' }).click();
  await expect(page.getByRole('button', { name: 'Reveal' })).toBeVisible();
  await expect(page.locator('.vote-line')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reveal' }).click();
  await page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' }).click();
  await expect(page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Add workspace usage limits', exact: true })).toBeVisible();
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await expect(page.locator('.summary-list .summary-ticket').first()).toContainText('2');
  await expect(page.locator('.session-summary')).toContainText('1 estimated');
});

test('finish and resume without losing the remaining tickets', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await page.getByRole('button', { name: 'Resume 2 remaining' }).click();
  await expect(page.getByRole('heading', { name: 'Add workspace usage limits', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(page.locator('.summary-list em.skipped')).toHaveCount(3);
});

test('voter can change a private vote but cannot facilitate', async ({ page }) => {
  await page.goto('/demo?role=voter');
  await expect(page.getByRole('button', { name: /^(Reveal|Skip|Finish for now)$/ })).toHaveCount(0);
  const first = page.getByRole('button', { name: '1 points, shortcut 1', exact: true });
  const second = page.getByRole('button', { name: '3 points, shortcut 3', exact: true });
  await first.click();
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await second.click();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(first).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.vote-chip.is-revealed')).toHaveCount(0);
});

test('clipboard failure gives a selectable summary', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) },
  }));
  await page.goto('/demo');
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await page.getByRole('button', { name: 'Copy summary' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not copy' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Session summary to copy' })).toHaveValue(/API-342/);
});

test('landing CTA reaches demo and browser back works', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /try.*demo/i }).click();
  await expect(page).toHaveURL(/\/demo/);
  await expect(page.getByRole('heading', { name: 'Retry failed webhook deliveries', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});

for (const theme of ['light', 'dark'] as const) {
  test(`demo accessibility and reflow in ${theme} theme`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.goto('/demo');
    await expect(page.getByRole('button', { name: 'Skip', exact: true })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    expect(overflow, 'page must not scroll horizontally').toBe(false);
    await page.screenshot({ path: testInfo.outputPath(`demo-${theme}.png`), fullPage: true });
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    await testInfo.attach('accessibility', { body: JSON.stringify(results.violations, null, 2), contentType: 'application/json' });
    expect(results.violations).toEqual([]);
  });
}

function luminance(rgb: string) {
  const [r, g, b] = rgb.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

for (const theme of ['light', 'dark'] as const) {
  test(`a chosen card stays clearly selected while the pointer rests on it in ${theme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.goto('/demo?role=voter');
    const card = page.getByRole('button', { name: '3 points, shortcut 3', exact: true });
    const other = page.getByRole('button', { name: '1 points, shortcut 1', exact: true });
    await card.click();
    await card.hover();
    await expect(card).toHaveAttribute('aria-pressed', 'true');
    await expect(card).toBeEnabled();
    const style = (el: Element) => { const cs = getComputedStyle(el); return { bg: cs.backgroundColor, fg: cs.color }; };
    await expect.poll(async () => {
      const chosen = await card.evaluate(style);
      return contrast(chosen.fg, chosen.bg);
    }, { message: 'selected label contrast' }).toBeGreaterThanOrEqual(4.5);
    const chosen = await card.evaluate(style);
    const unchosen = await other.evaluate(style);
    expect(contrast(chosen.bg, unchosen.bg), 'selected card must stand apart from the others').toBeGreaterThanOrEqual(3);
  });
}

test('facilitators get three panes on wide screens; voters always get the focused layout', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/demo');
  await expect(page.getByRole('navigation', { name: 'Agenda' })).toBeVisible();
  await expect(page.locator('.dock-team')).toBeVisible();
  const panes = await page.evaluate(() => ['.room-rail', '.room-paper', '.room-dock'].map(s => document.querySelector(s)!.getBoundingClientRect()).map(r => ({ left: r.left, right: r.right })));
  expect(panes[0].right).toBeLessThanOrEqual(panes[1].left + 1);
  expect(panes[1].right).toBeLessThanOrEqual(panes[2].left + 1);
  await page.getByRole('link', { name: 'Participant', exact: true }).click();
  await expect(page.getByRole('button', { name: '1 points, shortcut 1', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Agenda' })).toHaveCount(0);
  await expect(page.locator('.dock-team')).toHaveCount(0);
  await page.setViewportSize({ width: 900, height: 900 });
  await page.getByRole('link', { name: 'Facilitator', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Agenda' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Agenda', exact: true })).toBeVisible();
});

test('keyboard voting and shortcut help', async ({ page }) => {
  await page.goto('/demo?role=voter');
  const card = page.getByRole('button', { name: '2 points, shortcut 2', exact: true });
  await card.focus();
  await page.keyboard.press('Enter');
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveCount(0);
});

for (const theme of ['light', 'dark'] as const) {
  test(`other journey states are accessible in ${theme} theme`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: theme });
    for (const state of ['landing', 'voter', 'revealed', 'summary']) {
      await page.goto(state === 'landing' ? '/' : state === 'voter' ? '/demo?role=voter' : '/demo');
      if (state === 'revealed') await page.getByRole('button', { name: 'Reveal' }).click();
      if (state === 'summary') {
        await page.getByRole('button', { name: 'Reveal' }).click();
        await page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' }).click();
        await page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ }).click();
        await page.getByRole('button', { name: 'Skip', exact: true }).click();
        await openRoomActions(page);
        await page.getByRole('button', { name: 'Finish for now' }).click();
      }
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      await testInfo.attach(`${state}-${theme}`, { body: JSON.stringify(result.violations, null, 2), contentType: 'application/json' });
      expect.soft(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })) })), state).toEqual([]);
    }
  });
}

test('phone header actions remain recognizable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/demo');
  await openRoomActions(page);
  const finish = page.getByRole('button', { name: 'Finish for now' });
  await expect(finish).toBeVisible();
  const icon = await finish.locator('svg').boundingBox();
  expect(icon?.width).toBeGreaterThanOrEqual(14);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('revealed votes show every voter on a number line with a median suggestion', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Reveal', exact: true }).click();
  const line = page.getByRole('figure', { name: 'Revealed votes' });
  await expect(line).toBeVisible();
  for (const name of ['Richard Hendricks', 'Dinesh Chugtai', 'Gilfoyle']) await expect(line.locator(`[title="${name}"]`)).toBeVisible();
  await expect(line.getByRole('list', { name: '1: Richard Hendricks' })).toBeVisible();
  await expect(line.getByRole('list', { name: '4: Gilfoyle' })).toBeVisible();
  // Votes 1, 2, 4: the median (2) is suggested, not the rounded-up average (3).
  await expect(line.locator('.vote-line-caption')).toContainText('Suggested 2');
  await expect(line.getByRole('button', { name: 'Choose 2 points' })).toHaveAttribute('aria-pressed', 'true');
  await expect(line.locator('.vote-line-tick')).toHaveText(['1', '2', '3', '4']);
  await expect(page.getByRole('button', { name: 'Save 2 & next' })).toBeEnabled();
});

test('participant browses ahead without moving the room or voting on the wrong ticket', async ({ page }) => {
  await page.goto('/demo?role=voter');
  await browseAgenda(page, 'Add workspace usage limits');
  await expect(page.getByRole('heading', { name: 'Add workspace usage limits', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '1 points, shortcut 1', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Return to current ticket' }).click();
  await expect(page.getByRole('heading', { name: 'Retry failed webhook deliveries', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '1 points, shortcut 1', exact: true })).toBeEnabled();
});

test('skipped tickets can be revisited from the summary', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await expect(page.locator('.session-summary-heading')).toContainText('1 skipped');
  await page.getByRole('button', { name: 'Revisit API-342' }).click();
  await expect(page.getByRole('heading', { name: 'Retry failed webhook deliveries', exact: true })).toBeVisible();
});

test('visible role switch opens a complete participant demo', async ({ page }) => {
  await page.goto('/demo');
  await page.getByRole('navigation', { name: 'Demo role' }).getByRole('link', { name: 'Participant', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reveal' })).toHaveCount(0);
  await page.getByRole('button', { name: '1 points, shortcut 1', exact: true }).click();
  await page.getByRole('button', { name: 'Show team votes' }).click();
  await expect(page.getByRole('figure', { name: 'Revealed votes' })).toBeVisible();
});

test('demo timer starts fresh on every visit and on the next ticket', async ({ page }) => {
  await page.goto('/demo');
  const timer = page.locator('.room-dock .dock-timer');
  await expect(timer).toHaveText(/^Ticket elapsed 0:0[0-2]$/);
  await expect(timer).toHaveText(/^Ticket elapsed 0:0[3-9]$/, { timeout: 10000 });
  await page.reload();
  await expect(timer).toHaveText(/^Ticket elapsed 0:0[0-2]$/);
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(timer).toHaveText(/^Ticket elapsed 0:0[0-2]$/);
  await expect(page.locator('.queue-footer')).toHaveCount(0);
  await expect(page.getByText('You facilitate; the team points.')).toHaveCount(0);
});

 test('demo does not offer fake Linear actions', async ({ page }) => {
  await page.goto('/demo');
  await expect(page.getByRole('button', { name: 'Refresh ticket preview from Linear' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open in Linear' })).toHaveCount(0);
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await expect(page.locator('.summary-list')).toBeVisible();
  await expect(page.locator('.summary-list a')).toHaveCount(0);
});

test('demo role switching preserves votes, progress, and results through browser history', async ({ page }) => {
  await page.goto('/demo?role=voter');
  const vote = page.getByRole('button', { name: '2 points, shortcut 2', exact: true });
  await vote.click();
  await page.getByRole('link', { name: 'Facilitator', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reveal' })).toBeVisible();
  await page.goBack();
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'Facilitator', exact: true }).click();
  await page.getByRole('button', { name: 'Reveal' }).click();
  await page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' }).click();
  await page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ }).click();
  await page.getByRole('link', { name: 'Participant', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Add workspace usage limits', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Facilitator', exact: true }).click();
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await page.getByRole('link', { name: 'Participant', exact: true }).click();
  await expect(page.locator('.session-summary')).toContainText('1 estimated');
  await expect(page.locator('.summary-ticket').first()).toContainText('2');
  await expect(page.getByRole('link', { name: 'Create your first session' })).toHaveAttribute('href', '/sessions');
});

test('participant can finish the simulated queue and start a real session', async ({ page }, testInfo) => {
  const apiRequests: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/')) apiRequests.push(request.url()); });
  await page.goto('/demo?role=voter');
  for (const title of ['Retry failed webhook deliveries', 'Add workspace usage limits', 'Audit log CSV export']) {
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await page.getByRole('button', { name: '2 points, shortcut 2', exact: true }).click();
    await page.getByRole('button', { name: 'Show team votes', exact: true }).click();
    await expect(page.getByText('In a real session, your facilitator saves', { exact: false })).toBeVisible();
    const next = page.getByRole('button', { name: 'Simulate save & next' });
    await next.focus();
    await page.keyboard.press('Enter');
  }
  await expect(page.locator('.session-summary')).toContainText('3 estimated');
  await expect(page.locator('.session-summary')).toContainText('0 remaining');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('demo-completed.png'), fullPage: true });
  expect(apiRequests).toEqual([]);
  await page.getByRole('link', { name: 'Create your first session' }).click();
  // The first /sessions request compiles the route on a fresh dev server (about 6s).
  await expect(page).toHaveURL(/\/sessions$/, { timeout: 20_000 });
  await expect(page.getByRole('link', { name: 'Continue with Linear' })).toBeVisible();
});

test('session title, ticket text and people are blocked from feedback recordings', async ({ page }) => {
  await page.goto('/demo');
  await expect(page.getByRole('heading', { name: 'Retry failed webhook deliveries', exact: true })).toBeVisible();
  if (!(await page.locator('.team-member').first().isVisible())) await page.locator('.room-presence').click();
  await expect(page.locator('.team-member').first()).toBeVisible();
  // Mirrors the block list in src/lib/feedback-replay.ts; a class rename must not drop coverage.
  const blocked = await page.evaluate(() => {
    const selector = '[data-sensitive], [data-sentry-block]';
    const covered = (element: Element | null) => Boolean(element?.closest(selector));
    return {
      sessionTitle: covered(document.querySelector('.room-name')),
      ticketMeta: covered(document.querySelector('.ticket-meta')),
      ticketBody: covered(document.querySelector('.ticket-body')),
      team: document.querySelectorAll('.team-member').length > 0 && [...document.querySelectorAll('.team-member')].every(covered),
    };
  });
  expect(blocked).toEqual({ sessionTitle: true, ticketMeta: true, ticketBody: true, team: true });
});
