import { expect, test } from '@playwright/test';

for (const [timezoneId, dates] of [
  ['America/Chicago', ['Oct 13', 'Oct 14']],
  ['Asia/Tokyo', ['Oct 14', 'Oct 15']],
] as const) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });

    test('session dates hydrate without errors and retain the browser calendar day', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'error' && /hydrat|Minified React error/i.test(message.text())) errors.push(message.text());
      });
      await page.goto('http://127.0.0.1:3005/?screen=dashboard');
      for (let visit = 0; visit < 2; visit++) {
        await expect(page.locator('.session-meta')).toHaveText([...dates]);
        await page.getByRole('button', { name: 'New session', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Preview agenda', exact: true })).toBeVisible();
        expect(errors).toEqual([]);
        if (visit === 0) await page.reload();
      }
    });
  });
}

test('one click prepares the previous team with its saved defaults', async ({ page }, testInfo) => {
  const defaults = { cycleOffset: 2, defaultSort: 'priority', autoReveal: false, facilitatorVotes: true };
  const calls: unknown[] = [];
  await page.route('**/api/sessions', route => {
    calls.push(route.request().postDataJSON().teamId);
    return route.fulfill({ json: { session: { id: 'fresh', defaults } } });
  });
  await page.route('**/api/sessions/fresh/intake', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.goto('http://127.0.0.1:3005/?screen=dashboard&scenario=returning');
  const prepare = page.getByRole('button', { name: 'Prepare session · Platform API' });
  await expect(prepare).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const brand = await page.locator('.app-header > a').boundingBox();
  const controls = await page.locator('.header-user').boundingBox();
  expect(brand!.x + brand!.width).toBeLessThanOrEqual(controls!.x);
  await page.screenshot({ path: testInfo.outputPath('prepare.png'), fullPage: true });
  await prepare.press('Enter');
  await expect(page).toHaveURL(/sessions\/fresh\/prepare/);
  expect(calls).toEqual(['team-a', defaults]);
});

test('failed import leaves one recoverable draft', async ({ page }) => {
  await page.route('**/api/sessions', route => route.fulfill({ json: { session: { id: 'draft', defaults: {} } } }));
  await page.route('**/api/sessions/draft/intake', route => route.fulfill({ status: 422, json: { error: 'No cycle found.' } }));
  await page.goto('http://127.0.0.1:3005/?screen=dashboard&scenario=returning');
  await page.getByRole('button', { name: /Prepare session/ }).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('No cycle found');
  await expect(page.getByRole('link', { name: /Open draft/ })).toHaveAttribute('href', '/sessions/draft/prepare');
  await page.goto('http://127.0.0.1:3005/?screen=dashboard');
  await expect(page.getByRole('link', { name: /Open draft/ })).toHaveAttribute('href', '/sessions/session-0/prepare');
});
