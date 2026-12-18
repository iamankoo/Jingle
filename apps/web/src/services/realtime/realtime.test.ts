/* eslint-disable @typescript-eslint/no-non-null-assertion -- fake sockets the test just created */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createObservable } from '../observable';
import type { AppNotification } from '../types';
import { createRealtimeManager } from './index';

class FakeSocket {
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 1;
  sent: string[] = [];
  onmessage: ((e: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  emit(event: string, data?: unknown) {
    this.onmessage?.({ data: JSON.stringify({ event, data }) });
  }
}

function make(fetchCount: () => Promise<number | null> = async () => 7) {
  const items = createObservable<readonly AppNotification[]>([]);
  const notifications = { push: (n: AppNotification) => items.update((a) => [...a, n]) };
  const manager = createRealtimeManager({
    notifications,
    url: () => 'ws://test/ws?ps=page-1234',
    fetchCount,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    heartbeatMs: 1000,
    backoffMs: { base: 100, cap: 400 },
  });
  return { manager, items };
}

describe('real-time connection manager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
  });
  afterEach(() => vi.useRealTimers());

  it('connects once, reports the count from the server, and never opens a second socket', async () => {
    const { manager } = make();
    const counts: (number | null)[] = [];
    manager.onlineCount.subscribe((c) => counts.push(c));
    manager.connect();
    manager.connect();
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.instances[0]!.emit('session.ready', { resumed: false });
    FakeSocket.instances[0]!.emit('presence.count', { count: 12 });
    expect(manager.status.get()).toBe('connected');
    expect(counts.at(-1)).toBe(12);
  });

  it('falls back to the HTTP count and reports unavailable (null) when nothing is known', async () => {
    const { manager } = make(async () => null);
    const counts: (number | null)[] = [];
    manager.onlineCount.subscribe((c) => counts.push(c));
    manager.connect();
    await vi.advanceTimersByTimeAsync(10);
    expect(counts).toEqual([null]);
  });

  it('heartbeats on the interval', () => {
    const { manager } = make();
    manager.connect();
    const ws = FakeSocket.instances[0]!;
    ws.onopen?.();
    vi.advanceTimersByTime(3100);
    expect(ws.sent.filter((s) => s.includes('heartbeat'))).toHaveLength(3);
  });

  it('shows a saved-user notification once and acknowledges it; ignores malformed events', () => {
    const { manager, items } = make();
    manager.connect();
    const ws = FakeSocket.instances[0]!;
    ws.emit('notification.saved_user_online', { id: 'n1', ref: 'r1', username: 'Maya' });
    ws.emit('notification.saved_user_online', { nope: true });
    ws.onmessage?.({ data: 'not json' });
    expect(items.get()).toEqual([{ id: 'n1', kind: 'saved-user-online', text: 'Maya is online.', ref: 'r1' }]);
    expect(ws.sent).toContain(JSON.stringify({ event: 'notification.ack', data: { id: 'n1' } }));
  });

  it('reconnects with a backoff after the server closes it (for example after a revoked session)', async () => {
    const { manager } = make();
    manager.connect();
    FakeSocket.instances[0]!.close();
    expect(manager.status.get()).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(150);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('reconnect after a session change replaces the socket at once (no wait for the 30 s re-validation)', () => {
    const { manager } = make();
    manager.reconnect(); // nothing wanted yet: no socket
    expect(FakeSocket.instances).toHaveLength(0);
    manager.connect();
    const first = FakeSocket.instances[0]!;
    first.emit('session.ready', { kind: 'anonymous' });
    manager.reconnect();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(first.readyState).toBe(3);
    vi.advanceTimersByTime(5000);
    expect(FakeSocket.instances).toHaveLength(2); // the old socket's close did not schedule a second retry
  });

  it('disconnect stops reconnecting, clears the count and closes the socket', async () => {
    const { manager } = make();
    const counts: (number | null)[] = [];
    manager.onlineCount.subscribe((c) => counts.push(c));
    manager.connect();
    FakeSocket.instances[0]!.emit('presence.count', { count: 3 });
    manager.disconnect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(manager.status.get()).toBe('disconnected');
    expect(counts.at(-1)).toBeNull();
  });
});
