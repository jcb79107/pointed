import { test, expect } from '@playwright/test';

const screens = [
  ['dashboard', 'http://127.0.0.1:3005/?screen=dashboard'],
  ['prepare', 'http://127.0.0.1:3005/'],
  ['settings', 'http://127.0.0.1:3005/?screen=settings'],
  ['room', '/demo'],
] as const;

for (const [name, url] of screens) {
  test(`${name}: every enabled control shows a pointer and copy has no em dashes`, async ({ page }) => {
    await page.goto(url);
    await expect(page.locator('main').first()).toBeVisible();
    const report = await page.evaluate(() => ({
      noPointer: [...document.querySelectorAll('a[href], button:not(:disabled), select:not(:disabled), summary')]
        .filter(element => (element as HTMLElement).offsetParent !== null && getComputedStyle(element).cursor !== 'pointer')
        .map(element => `${element.tagName.toLowerCase()} ${element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 40)}`),
      emDashes: [...document.body.querySelectorAll('*')]
        .flatMap(element => [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent ?? ''))
        .concat([...document.querySelectorAll('[aria-label], [title], [placeholder]')].flatMap(element => [element.getAttribute('aria-label') ?? '', element.getAttribute('title') ?? '', element.getAttribute('placeholder') ?? '']))
        .filter(text => text.includes('—')),
    }));
    expect(report).toEqual({ noPointer: [], emDashes: [] });
  });
}
