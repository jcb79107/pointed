import { openRoomActions } from './helpers/room-actions';
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => route.abort('blockedbyclient'));
});

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 667 }, { width: 677, height: 800 }, { width: 844, height: 390 }]) {
  test(`ticket and revealed controls remain usable at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/demo');
    await page.getByRole('button', { name: 'Reveal', exact: true }).click();
    await expect(page.getByRole('figure', { name: 'Revealed votes' })).toBeVisible();
    // Scroll the ticket to its end: the last line must clear the voting dock.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const geometry = await page.evaluate(() => {
      const ticket = document.querySelector('.ticket')!;
      const last = ticket.lastElementChild!.getBoundingClientRect();
      const dock = document.querySelector('.room-dock')!.getBoundingClientRect();
      const bar = document.querySelector('.room-bar')!.getBoundingClientRect();
      return { lastBottom: last.bottom, dockTop: dock.top, dockBottom: dock.bottom, dockHeight: dock.height, barBottom: bar.bottom, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(geometry.lastBottom).toBeLessThanOrEqual(geometry.dockTop + 1);
    expect(geometry.dockBottom).toBeLessThanOrEqual(viewport.height + 1);
    expect(geometry.dockTop).toBeGreaterThanOrEqual(geometry.barBottom);
    expect(geometry.overflow).toBeLessThanOrEqual(1);
    // Short landscape windows put the dock in the page flow, so it is reached by scrolling.
    await page.getByRole('button', { name: 'Save 2 & next' }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('button', { name: 'Save 2 & next' })).toBeInViewport();
    await page.locator('.vote-line').getByRole('button', { name: 'Choose 2 points' }).click();
    await page.getByRole('button', { name: /^Save \S+ (to Linear|& next)$/ }).click();
    await expect(page.getByRole('heading', { name: 'Add workspace usage limits', exact: true })).toBeInViewport();
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Audit log CSV export', exact: true })).toBeInViewport();
    // Resize without reloading; desktop must recover its three-pane layout.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('.room-rail')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reveal', exact: true })).toBeInViewport();
  });
}

test('participant can read the full ticket and vote on a short phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/demo?role=voter');
  const ticket = page.locator('.ticket');
  expect(await ticket.evaluate(e => e.clientHeight >= e.scrollHeight - 1)).toBe(true);
  await page.getByRole('button', { name: '3 points, shortcut 3', exact: true }).click();
  await expect(page.getByRole('button', { name: '3 points, shortcut 3', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('header controls fit on one line across tablet and desktop breakpoints', async ({ page }) => {
  await page.goto('/demo');
  for (const width of [700, 701, 900, 904, 1024, 1099, 1100, 1180, 1281, 1440]) {
    await page.setViewportSize({ width, height: 954 });
    const layout = await page.locator('.room-bar').evaluate(bar => {
      const bounds = bar.getBoundingClientRect();
      const controls = [...bar.querySelectorAll('a, button')].filter(e => e.getBoundingClientRect().width > 0 && !e.closest('.room-popover'));
      return {
        controlsFit: controls.every(e => { const r = e.getBoundingClientRect(); return r.top >= bounds.top && r.bottom <= bounds.bottom && r.right <= bounds.right + 0.5 && e.scrollHeight <= e.clientHeight + 1; }),
        noOverlap: controls.every((e, i) => controls.slice(i + 1).every(o => { const a = e.getBoundingClientRect(); const b = o.getBoundingClientRect(); return a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || e.contains(o) || o.contains(e); })),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
    expect(layout, `Header at ${width}px`).toEqual({ controlsFit: true, noOverlap: true, overflow: 0 });
  }
  await page.setViewportSize({ width: 904, height: 954 });
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now' }).click();
  await expect(page.getByRole('button', { name: 'Resume 3 remaining' })).toBeVisible();
});

test('team popover shows waiting voters and role controls on phones, then hides after finishing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/demo');
  const team = page.getByRole('button', { name: /^Team · 4/ });
  await expect(team).toHaveAttribute('aria-expanded', 'false');
  await team.click();
  await expect(team).toHaveAttribute('aria-expanded', 'true');
  const popover = page.getByRole('region', { name: 'Team' });
  await expect(popover.getByRole('img', { name: 'Richard Hendricks: waiting for vote', exact: true })).toBeVisible();
  await popover.getByRole('button', { name: 'Roles' }).click();
  await expect(popover.getByRole('combobox', { name: 'Role for Jared Dunn' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(team).toBeFocused();
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Finish for now', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Role for Jared Dunn' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Team · / })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Resume 3 remaining' })).toBeVisible();
});
