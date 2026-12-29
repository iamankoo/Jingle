/** The owner's decisions of 2026-12-20 as the person sees them (closure audit section 11). */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { VideoTile } from './features/call/VideoTile';
import { renderApp } from '../test/render';

async function inCall() {
  const u = userEvent.setup();
  const app = renderApp();
  await u.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
  await u.click(await screen.findByRole('button', { name: 'Find People' }));
  await u.type(await screen.findByLabelText('Username'), 'Sam');
  await u.click(screen.getByRole('button', { name: 'Continue' }));
  await u.click(await screen.findByRole('button', { name: 'Start finding people' }));
  await u.click(await screen.findByRole('button', { name: 'Allow camera and microphone' }));
  await screen.findByTestId('searching-panel');
  act(() => app.services.mock.simulateMatch());
  await screen.findByRole('button', { name: 'End Call' });
  return { u, ...app };
}

describe('the call-ended screen', () => {
  it('releases camera and microphone at once, and asks again only for another search', async () => {
    const { u, services } = await inCall();
    expect(services.media.localStream.get()).not.toBeNull();
    await u.click(screen.getByRole('button', { name: 'End Call' }));
    expect(await screen.findByText('Call ended')).toBeInTheDocument();
    expect(services.media.localStream.get()).toBeNull();
    expect(services.media.permission.get()).toBe('unknown');
    await u.click(screen.getByRole('button', { name: 'Find someone new' }));
    expect(await screen.findByTestId('searching-panel')).toBeInTheDocument();
    expect(services.media.localStream.get()).not.toBeNull();
  });

  it('releases them too when the partner leaves', async () => {
    const { services } = await inCall();
    act(() => services.mock.simulatePeerLeft());
    expect(await screen.findByText(/left the call/)).toBeInTheDocument();
    expect(services.media.localStream.get()).toBeNull();
  });
});

describe('Save on Recent Users', () => {
  it('is offered for a registered partner only', async () => {
    const u = userEvent.setup();
    const { services } = renderApp({ path: '/register' });
    await u.click(await screen.findByRole('button', { name: 'I am 18 or older' }));
    await u.type(await screen.findByLabelText('Username'), 'sam');
    await u.type(screen.getByLabelText('Email'), 'sam@example.com');
    await u.type(screen.getByLabelText('Password'), 'correct horse battery');
    await u.type(screen.getByLabelText('Confirm password'), 'correct horse battery');
    await u.click(screen.getByRole('button', { name: 'Register' }));
    await screen.findByRole('button', { name: 'Log out' });
    await screen.findByRole('heading', { name: 'Connect with World...' });
    act(() => {
      services.recent.add({ ref: 'r-guest', username: 'Visitor' });
      services.recent.add({ ref: 'r-member', username: 'Member', saveable: true });
    });
    await u.click(screen.getByRole('button', { name: 'Open menu' }));
    await u.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Account' }));
    await u.click(await screen.findByRole('link', { name: 'Recent users' }));
    expect(await screen.findByRole('button', { name: 'Save Member' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save Visitor' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Block Visitor' })).toBeInTheDocument();
  });
});

describe('a paused partner video', () => {
  const tile = (paused: boolean, cameraOff = false) => (
    <VideoTile video="remote" label="Alex" stream={null} placement="half" paused={paused} cameraOff={cameraOff} />
  );

  it('says so instead of showing a frozen picture, until video resumes', () => {
    const view = render(tile(true));
    expect(screen.getByText('Video paused')).toBeInTheDocument();
    expect(screen.getByTestId('video-remote')).toHaveClass('invisible');
    view.rerender(tile(false));
    expect(screen.queryByText('Video paused')).not.toBeInTheDocument();
    expect(screen.getByTestId('video-remote')).not.toHaveClass('invisible');
  });

  it('a camera that is off says that instead', () => {
    render(tile(true, true));
    expect(screen.getByText('Camera is off')).toBeInTheDocument();
    expect(screen.queryByText('Video paused')).not.toBeInTheDocument();
  });
});
