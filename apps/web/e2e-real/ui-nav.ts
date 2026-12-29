import { expect, type Page } from '@playwright/test';

/**
 * The header navigation moved into a menu (UI corrections round 1): Home, Settings, Account and About are in the three-line
 * menu, and Saved, Blocked, Requests and Recent users are reached from the Account page.
 */
export async function menuTo(page: Page, name: 'Home' | 'Settings' | 'Account' | 'About') {
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name }).click();
}

export async function viaAccount(
  page: Page,
  name: 'Saved users' | 'Blocked users' | 'Connection requests' | 'Recent users',
) {
  await menuTo(page, 'Account');
  await page.getByRole('main').getByRole('link', { name }).click();
}

/** A call starts in 50/50 with the chat closed: open it (picture-in-picture) before typing a message. */
export async function openChat(page: Page) {
  await page.getByRole('button', { name: 'Show chat' }).click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
}
