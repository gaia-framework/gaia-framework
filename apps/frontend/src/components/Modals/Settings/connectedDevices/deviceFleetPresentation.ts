import type { ConnectedDevice } from '@gaia-framework/browser-sdk';

export const ATTENTION_COMMAND_STATUSES = ['error', 'failed', 'timeout', 'expired', 'blocked', 'canceled'];

export const attentionComponents = (device: ConnectedDevice) => device.status === 'revoked' ? []
  : (device.components ?? []).filter(component => device.status !== 'online' || component.status === 'degraded' || component.status === 'offline');

export const deviceNeedsAttention = (device: ConnectedDevice) => attentionComponents(device).length > 0;

export function fleetAutoRefreshMessage(enabled: boolean, hidden: boolean, editing: boolean, olderHistory: boolean) {
  if (!enabled) return 'Refresh to fetch the latest device state.';
  if (hidden) return 'Auto-refresh paused: browser tab is hidden.';
  if (editing) return 'Auto-refresh paused: a dialog or device action is open.';
  if (olderHistory) return 'Auto-refresh paused: you are viewing older history.';
  return 'Updates every 10 seconds while this tab is visible.';
}
