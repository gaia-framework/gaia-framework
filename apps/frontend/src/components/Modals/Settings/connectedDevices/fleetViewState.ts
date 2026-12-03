import type { FleetHistoryTimeRange } from './FleetHistoryRange';

export type ConnectedDevicesFleetTab = 'overview' | 'devices' | 'live' | 'rules' | 'events' | 'commands';
export type DeviceSort = 'status' | 'name' | 'last-seen' | 'attention';

export interface FleetViewState {
  tab: ConnectedDevicesFleetTab;
  deviceSearch: string;
  deviceStatus: string;
  attentionOnly: boolean;
  showRevoked: boolean;
  sort: DeviceSort;
  eventDevice: string;
  eventType: string;
  eventSeverity: string;
  eventHasMedia: boolean;
  eventTimeRange: FleetHistoryTimeRange;
  commandDevice: string;
  commandStatus: string;
  commandAction: string;
  commandRuntime: string;
  commandTimeRange: FleetHistoryTimeRange;
}

const stringFields = {
  deviceSearch: 'search', eventDevice: 'eventDevice', eventType: 'eventType',
  commandDevice: 'commandDevice', commandAction: 'action',
} as const;
const booleanFields = { attentionOnly: 'attention', showRevoked: 'revoked', eventHasMedia: 'media' } as const;
const enumFields = {
  tab: { key: 'tab', values: ['overview', 'devices', 'live', 'rules', 'events', 'commands'], fallback: 'overview' },
  sort: { key: 'sort', values: ['status', 'name', 'last-seen', 'attention'], fallback: 'status' },
  deviceStatus: { key: 'status', values: ['', 'online', 'offline'], fallback: '' },
  eventSeverity: { key: 'severity', values: ['', 'info', 'warn', 'error'], fallback: '' },
  commandStatus: {
    key: 'commandStatus',
    values: ['', 'attention', 'success', 'error', 'blocked', 'timeout', 'pending', 'leased', 'succeeded', 'failed', 'expired', 'canceled'],
    fallback: '',
  },
  commandRuntime: { key: 'runtime', values: ['', 'local_agent', 'embedded_http'], fallback: '' },
} as const;

function validCalendarDay(value: string) {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth[month - 1];
}

const dateValue = (value: string | null) => {
  if (!value || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return undefined;
  if (!validCalendarDay(value)) return undefined;

  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
};

function readRange(params: URLSearchParams, prefix: string): FleetHistoryTimeRange {
  const from = dateValue(params.get(`${prefix}From`));
  const to = dateValue(params.get(`${prefix}To`));
  return from && to && from >= to ? {} : { from, to };
}

export function readFleetView(search: string): FleetViewState {
  const params = new URLSearchParams(search);
  const strings = Object.fromEntries(Object.entries(stringFields).map(([field, key]) => [field, params.get(key) ?? '']));
  const booleans = Object.fromEntries(Object.entries(booleanFields).map(([field, key]) => [field, params.get(key) === '1']));
  const enums = Object.fromEntries(Object.entries(enumFields).map(([field, { key, values, fallback }]) => {
    const value = params.get(key) ?? fallback;
    return [field, (values as readonly string[]).includes(value) ? value : fallback];
  }));

  return {
    ...strings, ...booleans, ...enums,
    eventTimeRange: readRange(params, 'event'),
    commandTimeRange: readRange(params, 'command'),
  } as FleetViewState;
}

export function writeFleetView(search: string, view: FleetViewState): string {
  const params = new URLSearchParams(search);
  const set = (key: string, value: string) => value ? params.set(key, value) : params.delete(key);

  for (const [field, key] of Object.entries(stringFields)) set(key, view[field as keyof typeof stringFields]);
  for (const [field, key] of Object.entries(booleanFields)) set(key, view[field as keyof typeof booleanFields] ? '1' : '');
  for (const [field, { key, fallback }] of Object.entries(enumFields)) {
    const value = view[field as keyof typeof enumFields];
    set(key, value === fallback ? '' : value);
  }
  for (const [prefix, range] of [['event', view.eventTimeRange], ['command', view.commandTimeRange]] as const) {
    set(`${prefix}From`, range.from ?? '');
    set(`${prefix}To`, range.to ?? '');
  }

  const query = params.toString();
  return query ? `?${query}` : '';
}
