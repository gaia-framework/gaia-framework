import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { insightNotificationPath } from './insightNotificationPath';

describe('private insight notifications', () => {
  it('uses only opaque targets, with a private inbox fallback', () => {
    expect(insightNotificationPath({ type: 'open_insight', targetId: 'item-1' })).toBe('/insights/item-1');
    expect(insightNotificationPath({ type: 'open_insight', targetId: '..', href: 'https://other.test' })).toBe('/insights');
    expect(insightNotificationPath({ type: 'open_insight' })).toBe('/insights');
    expect(insightNotificationPath({ type: 'open_conversation' })).toBeUndefined();
  });

  it.each([
    ['/insights/ir-41?extra=secret', '/insights/ir-41'],
    ['https://other.test/insights/other', '/insights'],
    ['/insights/../conversations/secret', '/insights'],
  ])('redacts push data and navigates locally for %s', async (url, path) => {
    const registration = { showNotification: vi.fn() };
    const clients = { matchAll: vi.fn(async () => []), openWindow: vi.fn() };
    const listeners = new Map<string, (event: unknown) => void>();
    const self = { location: { origin: 'https://gaia.test' }, registration, clients,
      addEventListener: (name: string, handler: (event: unknown) => void) => listeners.set(name, handler) };
    runInNewContext(readFileSync('public/push-sw.js', 'utf8'), { self, URL });
    const payload = { title: 'secret title', body: 'secret body',
      data: { notificationType: 'insight.available', notificationId: 'n1', url, text: 'secret' } };
    const waitUntil = vi.fn();
    listeners.get('push')!({ data: { json: () => payload }, waitUntil });
    const [title, options] = registration.showNotification.mock.calls[0];
    expect(title).toBe('GAIA Insights');
    expect(JSON.stringify(options)).not.toContain('secret');
    listeners.get('notificationclick')!({ notification: { ...options, close: vi.fn() }, waitUntil });
    await waitUntil.mock.calls.at(-1)?.[0];
    expect(clients.openWindow).toHaveBeenCalledWith(path + '?notificationId=n1');
  });
});
