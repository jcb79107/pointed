import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

if (process.env.CI && process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID !== 'uitest') {
  throw new Error('CI analytics coverage requires NEXT_PUBLIC_CLARITY_PROJECT_ID=uitest for both build and tests.');
}

test('Clarity requires consent, remembers decline, and stops on withdrawal', async ({ page }, testInfo) => {
  test.skip(!process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID, 'Requires isolated Clarity configuration');
  let requests = 0;
  await page.route('https://www.clarity.ms/**', route => {
    expect(route.request().url()).toBe(`https://www.clarity.ms/tag/${process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID}`);
    requests++;
    return route.fulfill({ contentType: 'application/javascript', body: `
      window.clarityCalls = [...(window.clarity.q || [])];
      window.clarity = (...args) => window.clarityCalls.push(args);
    ` });
  });
  await page.goto('http://127.0.0.1:3005/s/fixture-invite');
  const terms = page.locator('details').filter({ hasText: 'Session terms' });
  const controls = terms.getByRole('complementary', { name: 'Session analytics' });
  const signIn = page.getByRole('link', { name: 'Sign in with Linear' });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveAttribute('href', '/api/auth/linear/start?returnTo=%2Fs%2Ffixture-invite');
  await expect(page.getByRole('complementary', { name: 'Session analytics' })).toHaveCount(0);
  await terms.getByText('Session terms', { exact: true }).click();
  await expect(controls).toBeVisible();
  expect(requests).toBe(0);
  expect((await new AxeBuilder({ page }).include('.analytics-choice').analyze()).violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('analytics-choice.png') });
  expect(await controls.evaluate(el => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await controls.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('pointed-session-analytics'))).toBe('declined');
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Session analytics' })).toHaveCount(0);
  await terms.getByText('Session terms', { exact: true }).click();
  await expect(controls.getByRole('status')).toContainText('off');
  expect(requests).toBe(0);
  await controls.getByRole('button', { name: 'Allow analytics', exact: true }).click();
  await expect(controls.getByRole('status')).toContainText('on');
  await expect.poll(() => requests).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as unknown as { clarityCalls: unknown[][] }).clarityCalls)).toContainEqual(['consentv2', { ad_Storage: 'denied', analytics_Storage: 'granted' }]);
  await terms.getByRole('link', { name: 'Privacy and how we use your data' }).click();
  await expect(page).toHaveURL('http://127.0.0.1:3005/privacy');
  const preferences = page.locator('article').getByRole('complementary', { name: 'Session analytics' });
  await expect(preferences.getByRole('status')).toContainText('on');
  await preferences.getByRole('button', { name: 'Turn off analytics' }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { clarityCalls: unknown[][] }).clarityCalls)).toContainEqual(['stop']);
  await expect(preferences.getByRole('status')).toContainText('off');
  await page.reload();
  await expect(preferences.getByRole('status')).toContainText('off');
  expect(requests).toBe(1);
});

test('analytics choice never covers room controls and preferences stay with privacy content', async ({ page }) => {
  test.skip(!process.env.NEXT_PUBLIC_CLARITY_PROJECT_ID, 'Requires isolated Clarity configuration');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/demo');
  const controls = page.getByRole('complementary', { name: 'Session analytics' });
  await expect(controls).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Retry failed webhook deliveries', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.getByRole('button', { name: 'Reveal early', exact: true }).click();
  await expect(page.locator('.final-values')).toBeVisible();
  await page.goto('/privacy');
  await expect(page.locator('article .analytics-preferences')).toBeVisible();
  await expect(controls).toHaveCount(1);
});
