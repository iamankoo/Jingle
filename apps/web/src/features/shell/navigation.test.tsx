import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderApp } from '../../../test/render';

const user = () => userEvent.setup();

async function home(u = user(), path = '/') {
  const ctx = renderApp({ path });
  await u.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
  await screen.findByRole('button', { name: 'Open menu' });
  return { u, ...ctx };
}
const menuNames = () =>
  within(screen.getByRole('navigation', { name: 'Main' }))
    .getAllByRole('link')
    .map((l) => l.textContent);

describe('header navigation (UI corrections round 1)', () => {
  it('has the logo at the start of the header, linking to the home page', async () => {
    const { u } = await home(user(), '/about');
    const logo = screen.getByRole('link', { name: 'Jingle Mingle home' });
    expect(logo).toHaveAttribute('href', '/');
    expect(logo.closest('header')).not.toBeNull();
    expect(logo.compareDocumentPosition(screen.getByRole('button', { name: 'Open menu' }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    await u.click(logo);
    expect(await screen.findByRole('heading', { name: 'Connect with World...' })).toBeInTheDocument();
  });

  it('no longer lists Home, About, Find People or Settings as header links', async () => {
    await home();
    const header = within(screen.getByRole('banner'));
    for (const name of ['Home', 'About', 'Find People', 'Settings'])
      expect(header.queryByRole('link', { name })).not.toBeInTheDocument();
  });

  it('keeps Log in visible outside the menu and it leads to the login page', async () => {
    const { u } = await home();
    const login = within(screen.getByRole('banner')).getByRole('link', { name: 'Log in' });
    expect(login).toBeVisible();
    expect(login).toHaveAttribute('href', '/login');
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveAttribute('aria-expanded', 'false');
    await u.click(login);
    expect(await screen.findByRole('heading', { name: 'Log in' })).toBeInTheDocument();
  });

  it('opens and closes the hamburger menu with exactly Home, Settings, Account and About', async () => {
    const { u } = await home();
    const button = screen.getByRole('button', { name: 'Open menu' });
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    await u.click(button);
    expect(button).toHaveAccessibleName('Close menu');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(menuNames()).toEqual(['Home', 'Settings', 'Account', 'About']);
    await u.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
  });

  it('navigates to the existing pages and closes the menu after a choice', async () => {
    const { u } = await home();
    for (const [name, heading] of [
      ['About', 'About Jingle Mingle'],
      ['Settings', 'Settings'],
      ['Account', 'Account'],
      ['Home', 'Connect with World...'],
    ] as const) {
      await u.click(screen.getByRole('button', { name: 'Open menu' }));
      await u.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name }));
      expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
      expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    }
  });

  it('closes with Escape and returns focus to the button', async () => {
    const { u } = await home();
    const button = screen.getByRole('button', { name: 'Open menu' });
    await u.click(button);
    await u.keyboard('{Tab}');
    expect(screen.getByRole('link', { name: 'Home', hidden: false })).toHaveFocus();
    await u.keyboard('{Escape}');
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveFocus();
  });

  it('closes on a click outside it', async () => {
    const { u } = await home();
    await u.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await u.click(screen.getByRole('heading', { name: 'Connect with World...' }));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument());
  });

  it('supports the arrow keys, Home and End', async () => {
    const { u } = await home();
    screen.getByRole('button', { name: 'Open menu' }).focus();
    await u.keyboard('{ArrowDown}');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Home' })).toHaveFocus());
    await u.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveFocus();
    await u.keyboard('{End}');
    expect(screen.getByRole('link', { name: 'About' })).toHaveFocus();
    await u.keyboard('{ArrowDown}');
    expect(screen.getByRole('link', { name: 'Home' })).toHaveFocus();
    await u.keyboard('{ArrowUp}');
    expect(screen.getByRole('link', { name: 'About' })).toHaveFocus();
    await u.keyboard('{Home}');
    expect(screen.getByRole('link', { name: 'Home' })).toHaveFocus();
  });

  it('shows Log out instead of Log in for a registered account, and the Account page has the account pages', async () => {
    const u = user();
    renderApp({ path: '/login' });
    await u.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
    await u.type(await screen.findByLabelText('Email'), 'sam@example.com');
    await u.type(screen.getByLabelText('Password'), 'pw');
    await u.click(screen.getByRole('button', { name: 'Log in' }));
    const header = within(await screen.findByRole('banner'));
    expect(await header.findByRole('button', { name: 'Log out' })).toBeVisible();
    await screen.findByRole('heading', { name: 'Connect with World...' });
    expect(header.queryByRole('link', { name: 'Log in' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Open menu' }));
    await u.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Account' }));
    const pages = within(await screen.findByRole('navigation', { name: 'Account pages' }));
    expect(pages.getAllByRole('link').map((l) => l.textContent?.replace('›', '').trim())).toEqual([
      'Saved users',
      'Blocked users',
      'Connection requests',
      'Recent users',
      'Settings',
    ]);
  });

  it('shows a guest the way to log in or register on the Account page', async () => {
    const { u } = await home();
    await u.click(screen.getByRole('button', { name: 'Open menu' }));
    await u.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Account' }));
    expect(await screen.findByRole('heading', { name: 'Account' })).toBeInTheDocument();
    const main = within(screen.getByRole('main'));
    expect(main.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
    expect(main.getByRole('link', { name: 'Register' })).toHaveAttribute('href', '/register');
    expect(main.queryByRole('link', { name: /Saved/ })).not.toBeInTheDocument();
  });
});

describe('theme toggle (UI corrections round 1)', () => {
  it('is one compact floating button at the bottom-right, not in the header, and still switches the theme', async () => {
    document.documentElement.setAttribute('data-theme', 'dark'); // what the early script in index.html does
    const { u } = await home();
    expect(screen.getAllByTestId('theme-toggle')).toHaveLength(1);
    const toggle = screen.getByTestId('theme-toggle');
    expect(toggle.closest('header')).toBeNull();
    expect(toggle.className).toMatch(/\bfixed\b/);
    expect(toggle.className).toMatch(/bottom-\[/);
    expect(toggle.className).toMatch(/right-\[/);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    await u.click(toggle);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(toggle).toHaveAccessibleName('Switch to dark theme');
    await u.click(toggle);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    window.localStorage.clear();
  });
});
