import { expect, type Page } from '@playwright/test';

export async function openRoomActions(page: Page) {
  // Next can finish navigation while the streamed room is still loading.
  await expect(page.locator('.room-bar')).toBeVisible();
  const toggle = page.getByRole('button', { name: 'Session menu', exact: true });
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') {
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }
}

/** Opens a ticket from the agenda rail (wide facilitator) or the agenda popover. */
export async function browseAgenda(page: Page, title: string) {
  const rail = page.getByRole('navigation', { name: 'Agenda' });
  if (!(await rail.isVisible())) await page.getByRole('button', { name: 'Agenda', exact: true }).click();
  await page.locator('.agenda-item').filter({ hasText: title }).filter({ visible: true }).first().click();
}
