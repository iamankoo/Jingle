import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '../test/render';

const user = () => userEvent.setup();

async function passAgeGate(u = user()) {
  await u.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
  await screen.findByRole('heading', { name: 'Connect with World...' });
}

/** The header menu (hamburger): Home, Settings, Account, About. */
async function menuTo(u: ReturnType<typeof user>, name: 'Home' | 'Settings' | 'Account' | 'About') {
  await u.click(screen.getByRole('button', { name: 'Open menu' }));
  await u.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name }));
}

async function startCall(u = user()) {
  await u.click(screen.getByRole('button', { name: 'Find People' }));
  await u.type(await screen.findByLabelText('Username'), 'Sam');
  await u.click(screen.getByRole('button', { name: 'Continue' }));
  await u.click(await screen.findByRole('button', { name: 'Start finding people' }));
  await u.click(await screen.findByRole('button', { name: 'Allow camera and microphone' }));
  await screen.findByTestId('searching-panel');
}

afterEach(() => vi.restoreAllMocks());

describe('age gate (2.2)', () => {
  it('blocks all platform content until the user declares 18+, and says self-declaration', async () => {
    renderApp();
    expect(await screen.findByText(/self-declaration/i)).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByText(/(people|person) online/)).not.toBeInTheDocument();
    expect(screen.queryByText(/verified/i)).not.toBeInTheDocument();
  });

  it('under 18 shows a denial and no platform content', async () => {
    const u = user();
    renderApp();
    await u.click(await screen.findByRole('button', { name: 'I am under 18' }));
    expect(screen.getByRole('heading', { name: /cannot use Jingle Mingle/ })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Find People/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/(people|person) online/)).not.toBeInTheDocument();
  });

  it('declaring 18+ shows the homepage', async () => {
    renderApp();
    await passAgeGate();
    expect(screen.getByText('Meet Strangers. Make Connections.', { selector: 'p' })).toBeInTheDocument();
  });
});

describe('homepage and counter (2.3, AD-22)', () => {
  it('shows the placeholder 100 outside production, labelled as a placeholder', async () => {
    renderApp();
    await passAgeGate();
    expect(await screen.findByTestId('online-count')).toHaveTextContent('100');
    expect(screen.getByText(/development placeholder/)).toBeInTheDocument();
  });

  it('never shows the placeholder in a production build', async () => {
    renderApp({ mock: { production: true } });
    await passAgeGate();
    expect(screen.getByText('Online count unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('online-count')).not.toBeInTheDocument();
  });
});

describe('Find People flow (2.4)', () => {
  it('asks for a username first, rejects a very long one, then shows preferences', async () => {
    const u = user();
    renderApp();
    await passAgeGate(u);
    await u.click(screen.getByRole('button', { name: 'Find People' }));
    const input = await screen.findByLabelText('Username');
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Enter a username.')).toBeInTheDocument();
    await u.click(input);
    await u.paste('x'.repeat(5000));
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/up to 20 characters/, { selector: 'p[role=alert]' })).toBeInTheDocument();
  });

  it('asks for keywords and a gender preference only: no language and no geography section', async () => {
    const u = user();
    renderApp();
    await passAgeGate(u);
    await u.click(screen.getByRole('button', { name: 'Find People' }));
    await u.type(await screen.findByLabelText('Username'), 'Sam');
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/not guarantees/)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Keywords' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Gender preference' })).toBeInTheDocument();
    for (const gone of [
      /Languages/,
      /Geography/,
      /Choose continents/,
      /Sample language list/,
      /continent/i,
      /countr/i,
    ]) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(gone)).not.toBeInTheDocument();
    }
    expect(screen.queryByLabelText('English')).not.toBeInTheDocument();
    // No empty card is left behind: every group on the page has content.
    for (const group of screen.getAllByRole('group'))
      expect(group.querySelectorAll('input, button').length).toBeGreaterThan(0);
  });

  it('searches with no language or geography preference, even if an old one was saved', async () => {
    const u = user();
    const { services } = renderApp();
    const begin = vi.spyOn(services.call, 'beginFind');
    await passAgeGate(u);
    await u.click(screen.getByRole('button', { name: 'Find People' }));
    await u.type(await screen.findByLabelText('Username'), 'Sam');
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    await u.type(await screen.findByLabelText('Add a keyword'), 'music{Enter}');
    await u.click(screen.getByRole('button', { name: 'Start finding people' }));
    await u.click(await screen.findByRole('button', { name: 'Allow camera and microphone' }));
    await waitFor(() => expect(begin).toHaveBeenCalled());
    const [sent] = begin.mock.calls[0] ?? [];
    expect(sent?.keywords).toEqual(['music']);
    expect(sent?.languages).toEqual([]);
    expect(sent?.geography).toEqual({ mode: 'all' });
  });

  it('adds keywords, rejects duplicates and very long ones', async () => {
    const u = user();
    renderApp();
    await passAgeGate(u);
    await u.click(screen.getByRole('button', { name: 'Find People' }));
    await u.type(await screen.findByLabelText('Username'), 'Sam');
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    const box = await screen.findByLabelText('Add a keyword');
    await u.type(box, 'music{Enter}');
    await u.type(box, 'MUSIC{Enter}');
    expect(await screen.findByText(/already added/)).toBeInTheDocument();
    await u.type(box, 'k'.repeat(31));
    await u.keyboard('{Enter}');
    expect(await screen.findByText(/up to 30 characters/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Your keywords' }).children).toHaveLength(1);
  });
});

describe('call screen (2.5) and stream stability', () => {
  it('never touches getUserMedia and starts only after an explicit permission click', async () => {
    const gum = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: gum }, configurable: true });
    const u = user();
    renderApp();
    await passAgeGate(u);
    await u.click(screen.getByRole('button', { name: 'Find People' }));
    await u.type(await screen.findByLabelText('Username'), 'Sam');
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    await u.click(await screen.findByRole('button', { name: 'Start finding people' }));
    expect(await screen.findByRole('button', { name: 'Allow camera and microphone' })).toBeInTheDocument();
    expect(screen.queryByTestId('video-local')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Allow camera and microphone' }));
    await screen.findByTestId('searching-panel');
    expect(gum).not.toHaveBeenCalled();
  });

  it('shows a permission-denied state with retry', async () => {
    const u = user();
    renderApp({ mock: { scenario: { media: 'deny' } } });
    await passAgeGate(u);
    await u.click(screen.getByRole('button', { name: 'Find People' }));
    await u.type(await screen.findByLabelText('Username'), 'Sam');
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    await u.click(await screen.findByRole('button', { name: 'Start finding people' }));
    await u.click(await screen.findByRole('button', { name: 'Allow camera and microphone' }));
    expect(await screen.findByText('Camera and microphone access is blocked')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('matching is 50/50 with the local camera; a match starts in 50/50, opening the chat gives picture-in-picture', async () => {
    const u = user();
    const { services } = renderApp();
    await passAgeGate(u);
    await startCall(u);
    expect(screen.getByTestId('stage')).toHaveAttribute('data-layout', 'matching');
    expect(screen.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
    act(() => services.mock.simulateMatch());
    // A call starts in 50/50: both videos are equal halves and the chat is closed.
    await waitFor(() => expect(screen.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half'));
    expect(screen.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
    expect(screen.getByTestId('stage')).toHaveAttribute('data-layout', 'split');
    expect(screen.queryByRole('log', { name: 'Messages' })).not.toBeInTheDocument();
    // Opening the chat: picture-in-picture, their video main, mine a small preview.
    await u.click(screen.getByRole('button', { name: 'Show chat' }));
    expect(await screen.findByRole('log', { name: 'Messages' })).toBeInTheDocument();
    expect(screen.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full');
    expect(screen.getByTestId('tile-local')).toHaveAttribute('data-placement', 'pip');
    expect(screen.getByTestId('stage')).toHaveAttribute('data-layout', 'pip');
    // Closing it returns to 50/50.
    await u.click(screen.getByRole('button', { name: 'Hide chat' }));
    expect(screen.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half');
    expect(screen.getByTestId('tile-local')).toHaveAttribute('data-placement', 'half');
  });

  it('has no manual layout controls and no Switch camera button', async () => {
    const u = user();
    const { services } = renderApp();
    await passAgeGate(u);
    await startCall(u);
    act(() => services.mock.simulateMatch());
    await screen.findByRole('button', { name: 'Show chat' });
    for (const name of [
      '50/50',
      /Picture-in-picture/,
      /Expand their video/,
      /Expand my video/,
      /Swap videos/,
      'Switch camera',
    ]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('group', { name: 'Video layout' })).not.toBeInTheDocument();
    // The camera, microphone, fullscreen, filters, chat, report, Next and End controls stay.
    for (const name of [
      /camera off/,
      /Mute microphone/,
      'Toggle fullscreen',
      'Filters',
      'Show chat',
      'Report user',
      'Next',
      'End Call',
    ])
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });

  it('layout switching keeps the same <video> elements and the same stream objects bound', async () => {
    const u = user();
    const { services } = renderApp();
    await passAgeGate(u);
    await startCall(u);
    act(() => services.mock.simulateMatch());
    await waitFor(() => expect(screen.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'half'));

    const localEl = screen.getByTestId('video-local') as HTMLVideoElement;
    const remoteEl = screen.getByTestId('video-remote') as HTMLVideoElement;
    const localStream = localEl.srcObject;
    const remoteStream = remoteEl.srcObject;
    expect(localStream).not.toBeNull();
    expect(remoteStream).not.toBeNull();

    // 50/50 -> picture-in-picture -> 50/50 -> picture-in-picture: the same elements, the same streams.
    for (const name of ['Show chat', 'Hide chat', 'Show chat']) {
      await u.click(screen.getByRole('button', { name }));
      expect(screen.getByTestId('video-local')).toBe(localEl);
      expect(screen.getByTestId('video-remote')).toBe(remoteEl);
      expect(localEl.srcObject).toBe(localStream);
      expect(remoteEl.srcObject).toBe(remoteStream);
    }
    expect(screen.getByTestId('tile-local')).toHaveAttribute('data-placement', 'pip');
    expect(screen.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full');
    expect(services.mock.localStreamsCreated()).toBe(1);
  });

  it('shows every control in the bar', async () => {
    const u = user();
    renderApp();
    await passAgeGate(u);
    await startCall(u);
    const bar = within(screen.getByRole('toolbar', { name: 'Call controls' }));
    for (const name of [/camera off/, /Mute microphone/, 'Toggle fullscreen', 'Filters', /chat/i, 'Next']) {
      expect(bar.getAllByRole('button', { name }).length).toBeGreaterThan(0);
    }
    expect(bar.getByText(/Network: good/)).toBeInTheDocument();
    expect(bar.queryByRole('button', { name: 'Switch camera' })).not.toBeInTheDocument();
  });

  it('in-memory state survives route changes (preferences, recent users)', async () => {
    const u = user();
    const { services } = renderApp();
    await passAgeGate(u);
    await startCall(u);
    act(() => services.mock.simulateMatch());
    await u.click(await screen.findByRole('button', { name: 'End Call' }));
    expect(await screen.findByText('Call ended')).toBeInTheDocument();
    await menuTo(u, 'Account');
    await u.click(await screen.findByRole('link', { name: 'Recent users' }));
    expect(await screen.findByRole('heading', { name: 'Recent users' })).toBeInTheDocument();
    expect(screen.getByText('Alex')).toBeInTheDocument();
    await menuTo(u, 'Home');
    await menuTo(u, 'Account');
    await u.click(await screen.findByRole('link', { name: 'Recent users' }));
    expect(screen.getByText('Alex')).toBeInTheDocument();
  });
});

describe('chat panel (2.6)', () => {
  async function inCall() {
    const u = user();
    const ctx = renderApp();
    await passAgeGate(u);
    await startCall(u);
    act(() => ctx.services.mock.simulateMatch());
    await u.click(await screen.findByRole('button', { name: 'Show chat' }));
    await screen.findByRole('log', { name: 'Messages' });
    return { u, ...ctx };
  }

  it('sends (sending→sent), shows timestamps, and handles failure with retry', async () => {
    const { u, services } = await inCall();
    await u.type(screen.getByLabelText('Message'), 'hi there');
    await u.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('hi there')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Sent')).toBeInTheDocument());
    expect(document.querySelector('time')).not.toBeNull();

    services.mock.failNextMessage();
    await u.type(screen.getByLabelText('Message'), 'second');
    await u.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Failed to send')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('Failed to send')).not.toBeInTheDocument());
  });

  it('renders markup as inert text and keeps RTL and emoji text', async () => {
    const { services } = await inCall();
    const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
    act(() => {
      services.mock.simulatePeerMessage(evil);
      services.mock.simulatePeerMessage('مرحبا 😀');
    });
    expect(await screen.findByText(evil)).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(document.querySelector('log script, [role=log] script')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    const rtl = screen.getByText('مرحبا 😀');
    expect(rtl).toHaveAttribute('dir', 'auto');
  });

  it('shows the typing indicator and report/block entry points; no attachment control', async () => {
    const { u, services } = await inCall();
    act(() => services.mock.simulatePeerTyping());
    expect(await screen.findByText(/is typing/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Report' }));
    expect(await screen.findByRole('dialog', { name: 'Report this user' })).toBeInTheDocument();
    expect(screen.getByText(/not sent anywhere yet/)).toBeInTheDocument();
    expect(document.querySelector('input[type=file]')).toBeNull();
  });

  it('offers a "new messages" jump when scrolled away from the bottom', async () => {
    const { services } = await inCall();
    const log = screen.getByRole('log', { name: 'Messages' });
    Object.defineProperty(log, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(log, 'clientHeight', { value: 100, configurable: true });
    log.scrollTop = 0;
    act(() => {
      log.dispatchEvent(new Event('scroll'));
      services.mock.simulatePeerMessage('new one');
    });
    expect(await screen.findByRole('button', { name: /1 new message/ })).toBeInTheDocument();
  });
});

describe('account, social, settings (2.7)', () => {
  it('hides registered-only screens from guests with a permission-denied state', async () => {
    const u = user();
    renderApp({ path: '/saved' });
    await passAgeGate(u).catch(() => undefined);
    expect(await screen.findByText('Sign in to use this')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Saved/ })).not.toBeInTheDocument();
  });

  it('validates registration (email format, password confirmation) before calling the service', async () => {
    const u = user();
    const { services } = renderApp({ path: '/register' });
    const spy = vi.spyOn(services.api, 'register');
    await u.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
    await u.type(await screen.findByLabelText('Username'), 'sam');
    await u.type(screen.getByLabelText('Email'), 'not-an-email');
    await u.type(screen.getByLabelText('Password'), 'secret');
    await u.type(screen.getByLabelText('Confirm password'), 'different');
    await u.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByText(/name@example.com/)).toBeInTheDocument();
    expect(screen.getByText('The passwords do not match.')).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it('login says recovery is unavailable and offers no reset form', async () => {
    renderApp({ path: '/login' });
    await userEvent.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
    const notice = await screen.findByTestId('forgot-notice');
    expect(notice).toHaveTextContent(/not available in the initial release/);
    expect(screen.queryByRole('button', { name: /reset/i })).not.toBeInTheDocument();
  });

  async function loginAs(u: ReturnType<typeof user>) {
    await u.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
    await u.type(await screen.findByLabelText('Email'), 'sam@example.com');
    await u.type(screen.getByLabelText('Password'), 'pw');
    await u.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findByRole('button', { name: 'Log out' });
    await screen.findByRole('heading', { name: 'Connect with World...' });
  }

  it('registered users get loading → list, empty and error states', async () => {
    const u = user();
    const { services } = renderApp({ path: '/login' });
    await loginAs(u);
    await menuTo(u, 'Account');
    await u.click(await screen.findByRole('link', { name: 'Saved users' }));
    expect(await screen.findByText('Maya')).toBeInTheDocument();
    services.mock.scenario.update((s) => ({ ...s, list: 'empty' }));
    await menuTo(u, 'Account');
    await u.click(await screen.findByRole('link', { name: 'Blocked users' }));
    expect(await screen.findByText('You have not blocked anyone')).toBeInTheDocument();
    services.mock.scenario.update((s) => ({ ...s, list: 'error' }));
    await menuTo(u, 'Account');
    await u.click(await screen.findByRole('link', { name: 'Connection requests' }));
    expect(await screen.findByText('We could not load this list')).toBeInTheDocument();
  });

  it('saved and blocked lists change through the service: remove, per-entry notification, unblock', async () => {
    const u = user();
    renderApp({ path: '/login' });
    await loginAs(u);
    await menuTo(u, 'Account');
    await u.click(await screen.findByRole('link', { name: 'Saved users' }));
    await screen.findByText('Maya');
    await u.click(screen.getByRole('button', { name: 'Notify me when Maya is online' }));
    expect(await screen.findAllByText('Notifications on')).toHaveLength(1);
    await u.click(screen.getByRole('button', { name: 'Remove Maya from saved' }));
    await waitFor(() => expect(screen.queryByText('Maya')).not.toBeInTheDocument());
    await menuTo(u, 'Account');
    await u.click(await screen.findByRole('link', { name: 'Blocked users' }));
    await u.click(await screen.findByRole('button', { name: 'Unblock Spammer42' }));
    expect(await screen.findByText('You have not blocked anyone')).toBeInTheDocument();
  });

  it('settings: a new account is Invisible and notifications are off until chosen (OD-14, OD-15)', async () => {
    const u = user();
    renderApp({ path: '/login' });
    await loginAs(u);
    await menuTo(u, 'Settings');
    expect(await screen.findByRole('switch', { name: /Appear online/ })).not.toBeChecked();
    expect(screen.getByRole('switch', { name: /Saved user comes online/ })).not.toBeChecked();
    await u.click(screen.getByRole('switch', { name: /Appear online/ }));
    expect(screen.getByRole('switch', { name: /Appear online/ })).toBeChecked();
  });

  it('account deletion then restoration needs the current password', async () => {
    const u = user();
    renderApp({ path: '/login' });
    await loginAs(u);
    await menuTo(u, 'Settings');
    await u.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(await screen.findByText('Enter your current password.')).toBeInTheDocument();
    await u.type(screen.getByLabelText('Current password'), 'pw');
    await u.click(screen.getByRole('button', { name: 'Delete account' }));
    expect(await screen.findByText('Deletion is pending')).toBeInTheDocument();
    await menuTo(u, 'Home');
    await u.click(await screen.findByRole('button', { name: 'Find People' }));
    expect(await screen.findByText('Your account is pending deletion')).toBeInTheDocument();
    await u.click(screen.getByRole('link', { name: /Go to settings/ }));
    await u.type(screen.getByLabelText('Current password'), 'pw');
    await u.click(screen.getByRole('button', { name: 'Restore account' }));
    expect(await screen.findByRole('heading', { name: 'Delete your account' })).toBeInTheDocument();
  });
});

describe('security and storage (AD-15)', () => {
  it('writes nothing to localStorage, sessionStorage or cookies across a full flow', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const u = user();
    const { services } = renderApp();
    await passAgeGate(u);
    await startCall(u);
    act(() => services.mock.simulateMatch());
    await u.click(await screen.findByRole('button', { name: 'Show chat' }));
    await u.type(await screen.findByLabelText('Message'), 'secret chat');
    await u.click(screen.getByRole('button', { name: 'Send' }));
    await u.click(screen.getByRole('button', { name: 'End Call' }));
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
  });

  it('routes never contain ARIL or call ids', async () => {
    const u = user();
    renderApp();
    await passAgeGate(u);
    await startCall(u);
    expect(window.location.pathname).toBe('/');
  });
});

describe('accessibility baseline (axe)', () => {
  async function violations() {
    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
  }

  it('age gate, home, find, call, chat and settings have no axe violations', async () => {
    const u = user();
    const { services } = renderApp();
    expect(await screen.findByText(/self-declaration/i)).toBeInTheDocument();
    expect(await violations()).toEqual([]);
    await passAgeGate(u);
    expect(await violations()).toEqual([]);
    await u.click(screen.getByRole('button', { name: 'Find People' }));
    await u.type(await screen.findByLabelText('Username'), 'Sam');
    expect(await violations()).toEqual([]);
    await u.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: 'Start finding people' });
    expect(await violations()).toEqual([]);
    await u.click(screen.getByRole('button', { name: 'Start finding people' }));
    await u.click(await screen.findByRole('button', { name: 'Allow camera and microphone' }));
    await screen.findByTestId('searching-panel');
    expect(await violations()).toEqual([]);
    act(() => services.mock.simulateMatch());
    expect(await violations()).toEqual([]);
    await u.click(await screen.findByRole('button', { name: 'Show chat' }));
    await screen.findByRole('log', { name: 'Messages' });
    expect(await violations()).toEqual([]);
    await u.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(await violations()).toEqual([]);
    await u.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Settings' }));
    expect(await violations()).toEqual([]);
    await menuTo(u, 'Account');
    expect(await violations()).toEqual([]);
  });
});
