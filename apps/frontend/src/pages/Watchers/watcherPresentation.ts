import type { Watcher, WatcherSchedule } from '@gaia-framework/browser-sdk';

export function statusLabel(value: string): string {
  const words = value.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function checkLabel(value: string): string {
  switch (value) {
    case 'notify': return 'Match found';
    case 'quiet': return 'Quiet check';
    case 'insufficient_evidence': return 'Not enough information';
    default: return statusLabel(value);
  }
}

export function deliveryLabel(value: string): string {
  if (value === 'delivered') return 'Delivered';
  if (value === 'dispatching') return 'Delivery in progress';
  return `Delivery ${value.replaceAll('_', ' ')}`;
}

export function describeSource(watcher: Watcher): string {
  const source = watcher.observe;
  if (source.kind === 'tool') return source.function;

  if (source.kind === 'device_rule') return source.eventType;

  return [source.eventType, source.streamKey].filter(Boolean).join(' · ');
}

export function describeSchedule(schedule?: WatcherSchedule): string {
  if (!schedule) return 'On each device event';

  if ('intervalSeconds' in schedule) {
    const seconds = schedule.intervalSeconds;
    if (seconds % 3600 === 0) return intervalLabel(seconds / 3600, 'hour');
    if (seconds % 60 === 0) return intervalLabel(seconds / 60, 'minute');
    return intervalLabel(seconds, 'second');
  }

  const daily = /^0 (\d{1,2}) (\d{1,2}) \* \* \*$/.exec(schedule.recurrenceRule);
  if (daily) {
    const time = [daily[2], daily[1]].map(part => part.padStart(2, '0')).join(':');
    return `Daily at ${time} · ${schedule.timezone}`;
  }

  return `${schedule.recurrenceRule} · ${schedule.timezone}`;
}

function intervalLabel(amount: number, unit: string): string {
  return amount === 1 ? `Every ${unit}` : `Every ${amount} ${unit}s`;
}

export function displayTime(value: string): string {
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function ruleEditorUrl(id: string): string {
  return '/connected-devices?tab=rules&editRule=' + encodeURIComponent(id);
}
