import { openRoomActions } from './helpers/room-actions';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('dashboard feedback actions fit their labels and share a row', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('http://127.0.0.1:3005/?screen=dashboard');
  await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Send feedback' });
  await expect(dialog.getByRole('link', { name: 'Privacy' })).toBeVisible();
  await expect(dialog).not.toContainText('Sentry');

  const actions = dialog.locator('.feedback-actions');
  for (const width of [1024, 320]) {
    await page.setViewportSize({ width, height: 568 });
    expect(await actions.evaluate(footer => {
      const buttons = Array.from(footer.querySelectorAll('button'));
      const bounds = buttons.map(button => button.getBoundingClientRect());
      return {
        aligned: bounds[0].top === bounds[1].top,
        fits: buttons.every(button => {
          const text = document.createRange();
          text.selectNodeContents(button);
          const label = text.getBoundingClientRect();
          const buttonBounds = button.getBoundingClientRect();
          return label.left >= buttonBounds.left && label.right <= buttonBounds.right;
        }),
        visible: bounds.every(rect => rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight),
      };
    })).toEqual({ aligned: true, fits: true, visible: true });
  }
});

test('feedback explains attachments, preserves drafts, and sends nothing on cancel', async ({ page }, testInfo) => {
  let reports = 0;
  await page.route(/https:\/\/(?:[^/]+\.ingest\.us\.sentry\.io|sentry\.invalid)\//, route => { reports++; return route.fulfill({ status: 200, json: {} }); });
  await page.goto('/demo');
  const trigger = page.getByRole('button', { name: 'Send feedback', exact: true });
  await openRoomActions(page);
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Add details (optional)', { exact: true }).click();
  await expect(dialog).toContainText('up to the last minute');
  await expect(dialog).toContainText('Replay is off by default');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).focus();
  await page.keyboard.press('r');
  await expect(page.locator('.final-values')).toHaveCount(0);
  await dialog.getByLabel('What happened, or what would you change?').fill('The queue jumps when I move a ticket.');
  await dialog.getByLabel('Screenshot').setInputFiles({ name: 'bad.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
  await expect(dialog.getByRole('alert')).toContainText('Choose a PNG');
  await dialog.getByLabel('Screenshot').setInputFiles({ name: 'screenshot.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1cAAAAASUVORK5CYII=', 'base64') });
  await expect(dialog.getByRole('button', { name: 'Remove screenshot' })).toBeVisible();
  expect((await new AxeBuilder({ page }).include('.feedback-dialog').analyze()).violations).toEqual([]);
  await page.screenshot({path:testInfo.outputPath('feedback-consent.png')});
  expect(await dialog.evaluate(el => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  expect(reports).toBe(0);
  await openRoomActions(page);
  await trigger.click();
  await expect(dialog.getByLabel('What happened, or what would you change?')).toHaveValue('The queue jumps when I move a ticket.');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});


test('recording requires opt-in and can be excluded from a feedback submission', async ({ page }) => {
  test.skip(!process.env.FEEDBACK_RECORDING_TEST, 'Requires the isolated test Sentry DSN');
  const envelopes: string[] = [];
  await page.route('https://sentry.invalid/**', async route => {
    envelopes.push(route.request().postDataBuffer()?.toString() ?? '');
    await route.fulfill({ status: 200, json: { id: 'test-feedback' } });
  });
  await page.goto('/demo');
  const trigger = page.getByRole('button', { name: 'Send feedback', exact: true });
  await openRoomActions(page);
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Add details (optional)', { exact: true }).click();
  await expect(dialog.getByLabel('Attach my recording')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Start recording to reproduce a problem' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('Recording locally')).toBeVisible();
  await page.getByRole('button', { name: 'Reveal early' }).click();
  expect(envelopes).toHaveLength(0);
  await openRoomActions(page);
  await trigger.click();
  await dialog.getByLabel('Attach my recording').uncheck();
  await dialog.getByLabel('What happened, or what would you change?').fill('Synthetic text-only feedback');
  await dialog.getByRole('button', { name: 'Send feedback', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Thanks');
  expect(envelopes.some(body => body.includes('replay_recording'))).toBe(false);
  await openRoomActions(page);
  await trigger.click();
  await dialog.getByRole('button', { name: 'Start recording to reproduce a problem' }).click();
  await page.getByRole('button', { name: 'Start another round' }).click();
  await openRoomActions(page);
  await trigger.click();
  await expect(dialog.getByLabel('Attach my recording')).toBeChecked();
  await dialog.getByLabel('What happened, or what would you change?').fill('Synthetic replay feedback');
  await dialog.getByRole('button', { name: 'Send feedback', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Thanks');
  expect(envelopes.some(body => body.includes('replay_recording'))).toBe(true);
  await expect(page.getByText('Recording locally')).toHaveCount(0);
});

test('canceling a delayed recorder load never starts recording', async ({ page }) => {
  test.skip(!process.env.FEEDBACK_RECORDING_TEST, 'Requires the isolated test Sentry DSN');
  await page.goto('/demo');
  const trigger = page.getByRole('button', { name: 'Send feedback', exact: true });
  await openRoomActions(page);
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Add details (optional)', { exact: true }).click();
  // Hold only scripts requested after the initial page has hydrated.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/_next/static/chunks/*.js', async route => {
    await gate;
    await route.continue();
  });
  const loaded = page.waitForResponse(response => response.url().includes('/_next/static/chunks/') && response.url().endsWith('.js'));
  await dialog.getByRole('button', { name: 'Start recording to reproduce a problem' }).click();
  await expect(dialog.getByRole('button', { name: 'Loading recorder…' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  release();
  await loaded;
  await expect(dialog).not.toBeVisible();
  await openRoomActions(page);
  await trigger.click();
  await expect(dialog.getByRole('button', { name: 'Start recording to reproduce a problem' })).toBeEnabled();
  await expect(page.getByText('Recording locally')).toHaveCount(0);
  // A subsequent explicit opt-in still works after the canceled load.
  await dialog.getByRole('button', { name: 'Start recording to reproduce a problem' }).click();
  await expect(page.getByText('Recording locally')).toBeVisible();
  await page.getByRole('button', { name: 'Discard recording' }).click();
});

 test('invalid optional email remains recoverable when details are collapsed', async ({ page }) => {
  await page.goto('/demo');
  await openRoomActions(page);
  await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('What happened, or what would you change?').fill('Synthetic feedback');
  await dialog.getByText('Add details (optional)', { exact: true }).click();
  await dialog.getByLabel('Email (optional, for a reply)').fill('invalid');
  await dialog.getByText('Add details (optional)', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Send feedback', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Enter a valid email');
  await expect(dialog.getByLabel('What happened, or what would you change?')).toHaveValue('Synthetic feedback');
});
