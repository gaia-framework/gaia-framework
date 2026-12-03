import type { ConnectedDevice, RealtimeMediaCapabilities, RealtimeMediaSession } from '@gaia-framework/browser-sdk';

export const ACTIVE_REALTIME_MEDIA_STATES = new Set<RealtimeMediaSession['state']>([
  'requested',
  'provisioning',
  'starting',
  'live',
  'reconnecting',
  'stopping',
]);

export const ACTIVE_REFRESH_INTERVAL_MS = 5_000;
export const IDLE_REFRESH_INTERVAL_MS = 30_000;

export function selectSession(
  sessions: readonly RealtimeMediaSession[],
  deviceId: string,
  sourceId: string,
  activeOnly = false,
): RealtimeMediaSession | undefined {
  return sessions
    .filter(session => session.deviceId === deviceId
      && session.sourceId === sourceId
      && (!activeOnly || ACTIVE_REALTIME_MEDIA_STATES.has(session.state)))
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
}

export function realtimeMediaRefreshInterval(sessions: readonly RealtimeMediaSession[]): number {
  return sessions.some(session => ACTIVE_REALTIME_MEDIA_STATES.has(session.state))
    ? ACTIVE_REFRESH_INTERVAL_MS
    : IDLE_REFRESH_INTERVAL_MS;
}

export function streamStatus(session?: RealtimeMediaSession, providerReady = true): {
  state: RealtimeMediaSession['state'] | 'idle';
  label: string;
} {
  if (session && !providerReady) return { state: 'reconnecting', label: 'Provider unavailable' };
  if (session) return { state: session.state, label: formatState(session.state) };
  return { state: 'idle', label: 'Not streaming' };
}

export function realtimeMediaFailureMessage(code?: string | null): string | undefined {
  switch (code) {
    case 'realtime_media_dependency_missing':
      return 'Publisher dependencies are unavailable on this device.';
    case 'realtime_media_camera_unavailable':
      return 'The camera could not be opened by the device.';
    case 'realtime_media_publisher_pipe_unavailable':
      return 'The camera publisher pipeline could not be created.';
    case 'realtime_media_publisher_start_timeout':
      return 'The camera publisher did not become ready in time.';
    case 'publisher_start_failed':
    case 'realtime_media_publisher_start_failed':
      return 'The device camera publisher could not start.';
    default:
      return code ? 'The device reported a bounded publisher failure.' : undefined;
  }
}

function formatState(state: RealtimeMediaSession['state']): string {
  return state.replaceAll('_', ' ').replace(/^./, value => value.toUpperCase());
}

export function realtimeMediaStartBlocker(device: ConnectedDevice, capabilities: RealtimeMediaCapabilities): string | undefined {
  if (device.status !== 'online') return 'Device is offline. Reconnect its runtime, then refresh device status.';
  if (!capabilities.ready) return 'The media service is unavailable. Ask your administrator to check the LiveKit configuration and service health.';

  if (!device.realtimeMediaSources?.length) {
    const publisher = device.components?.find(component => component.role === 'realtime_media_publisher');
    const reason = typeof publisher?.details?.reason === 'string' ? realtimeMediaFailureMessage(publisher.details.reason) : undefined;
    return `${reason || 'This device has not advertised a live camera source.'} Check its camera connection and publisher setup, then reconnect the runtime.`;
  }

  if (!device.realtimeMediaSources.some(source => source.profiles.length > 0)) {
    return 'No streaming profile is available. Check the device publisher configuration, then reconnect the runtime.';
  }

  return undefined;
}
