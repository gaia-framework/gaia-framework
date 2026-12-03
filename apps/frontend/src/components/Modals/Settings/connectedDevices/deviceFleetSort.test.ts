import type { ConnectedDevice } from '@gaia-framework/browser-sdk';
import { describe, expect, it } from 'vitest';
import { sortFleetDevices } from './deviceFleetSort';

const device = (id: string, overrides: Partial<ConnectedDevice> = {}) => ({
  id, label: id, status: 'online', ...overrides,
}) as ConnectedDevice;

describe('device sorting', () => {
  it('preserves status/activity ordering by default without mutating the fleet', () => {
    const devices = [
      device('offline', { status: 'offline', lastSeenAt: '2026-10-16T12:00:00Z' }),
      device('older', { lastSeenAt: '2026-10-15T12:00:00Z' }),
      device('newer', { lastSeenAt: '2026-10-16T12:00:00Z' }),
      device('revoked', { status: 'revoked' }),
    ];

    expect(sortFleetDevices(devices, 'status').map(item => item.id)).toEqual(['newer', 'older', 'offline', 'revoked']);
    expect(devices[0].id).toBe('offline');
  });

  it('sorts names with a stable ID tie-breaker and puts missing/invalid last-seen times last', () => {
    const devices = [
      device('b', { label: 'Same', lastSeenAt: 'invalid' }),
      device('a', { label: 'Same' }),
      device('z', { label: 'Alpha', lastSeenAt: '2026-10-16T12:00:00Z', status: 'offline' }),
    ];

    expect(sortFleetDevices(devices, 'name').map(item => item.id)).toEqual(['z', 'a', 'b']);
    expect(sortFleetDevices(devices, 'last-seen').map(item => item.id)).toEqual(['z', 'a', 'b']);
  });

  it('puts offline devices and component problems first and retains every device', () => {
    const devices = [device('Alpha'), device('Camera', {
      components: [{ id: 'camera', type: 'camera', label: 'Camera', status: 'degraded' }],
    }), device('Offline', { status: 'offline' }), device('Retired', { status: 'revoked' })];

    expect(sortFleetDevices(devices, 'attention').map(item => item.id)).toEqual(['Camera', 'Offline', 'Alpha', 'Retired']);
  });
});
