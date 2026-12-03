import type { ConnectedDevice } from '@gaia-framework/browser-sdk';
import { deviceNeedsAttention } from './deviceFleetPresentation';
import type { DeviceSort } from './fleetViewState';

const displayName = (device: ConnectedDevice) => device.label || device.deviceName || 'Connected device';
const needsAttention = (device: ConnectedDevice) => device.status !== 'revoked'
  && (device.status !== 'online' || deviceNeedsAttention(device));

function statusRank(device: ConnectedDevice) {
  const status = device.status?.toLowerCase();
  if (status === 'online') return 0;

  return status === 'revoked' ? 2 : 1;
}

function activityTime(device: ConnectedDevice, sort: DeviceSort) {
  const value = sort === 'last-seen'
    ? device.lastSeenAt || device.latestConnection?.lastHeartbeatAt || device.latestConnection?.connectedAt
    : device.lastSeenAt || device.latestConnection?.lastHeartbeatAt || device.latestConnection?.connectedAt || device.updatedAt || device.createdAt;
  const timestamp = value ? Date.parse(value) : 0;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function sortFleetDevices(devices: readonly ConnectedDevice[], sort: DeviceSort) {
  return [...devices].sort((a, b) => {
    if (sort === 'status') {
      const status = statusRank(a) - statusRank(b);
      if (status) return status;
    }
    if (sort === 'attention') {
      const attention = Number(needsAttention(b)) - Number(needsAttention(a));
      if (attention) return attention;
    }
    if (sort === 'status' || sort === 'last-seen') {
      const activity = activityTime(b, sort) - activityTime(a, sort);
      if (activity) return activity;
    }

    return displayName(a).localeCompare(displayName(b)) || a.id.localeCompare(b.id);
  });
}
