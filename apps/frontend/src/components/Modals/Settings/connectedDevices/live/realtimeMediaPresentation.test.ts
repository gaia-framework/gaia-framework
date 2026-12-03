import { describe, expect, it } from 'vitest';
import type { RealtimeMediaSession } from '@gaia-framework/browser-sdk';
import {
  ACTIVE_REFRESH_INTERVAL_MS,
  IDLE_REFRESH_INTERVAL_MS,
  realtimeMediaFailureMessage,
  realtimeMediaRefreshInterval,
  selectSession,
  streamStatus,
} from './realtimeMediaPresentation';

const session = (overrides: Partial<RealtimeMediaSession> = {}): RealtimeMediaSession => ({
  id: crypto.randomUUID(),
  userId: 'user-1',
  deviceId: 'device-1',
  sourceId: 'pi-camera',
  profileId: '720p15',
  transport: 'local_agent_websocket',
  state: 'failed',
  revision: 1,
  provider: 'livekit',
  leaseExpiresAt: '2026-08-30T16:33:00.000Z',
  maximumEndsAt: '2026-08-30T17:02:00.000Z',
  createdAt: '2026-08-30T16:32:00.000Z',
  updatedAt: '2026-08-30T16:32:00.000Z',
  ...overrides,
});

describe('realtime media presentation', () => {
  it('selects the newest session for one device source', () => {
    const newest = session({ id: 'new', updatedAt: '2026-08-30T16:33:00.000Z' });
    expect(selectSession([
      newest,
      session({ id: 'other-source', sourceId: 'other', updatedAt: '2026-08-30T16:34:00.000Z' }),
      session({ id: 'old', updatedAt: '2026-08-30T16:31:00.000Z' }),
    ], 'device-1', 'pi-camera')?.id).toBe('new');
  });

  it('reports terminal history as idle while active sessions retain their current state', () => {
    expect(streamStatus()).toEqual({ state: 'idle', label: 'Not streaming' });
    expect(streamStatus(undefined)).toEqual({ state: 'idle', label: 'Not streaming' });
    expect(streamStatus(session({ state: 'live' }))).toEqual({ state: 'live', label: 'Live' });
    expect(streamStatus(session({ state: 'live' }), false)).toEqual({ state: 'reconnecting', label: 'Provider unavailable' });
  });

  it('polls actively only while a workflow is nonterminal', () => {
    expect(realtimeMediaRefreshInterval([session({ state: 'starting' })])).toBe(ACTIVE_REFRESH_INTERVAL_MS);
    expect(realtimeMediaRefreshInterval([session({ state: 'failed' })])).toBe(IDLE_REFRESH_INTERVAL_MS);
  });

  it('maps safe device failure codes to useful operator text', () => {
    expect(realtimeMediaFailureMessage('realtime_media_dependency_missing')).toContain('dependencies');
    expect(realtimeMediaFailureMessage('private detail')).toBe('The device reported a bounded publisher failure.');
  });
});
