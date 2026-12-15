import { z } from 'zod';
import type { ConnectedDeviceAppService } from '../../../../devices/application/services/ConnectedDeviceAppService.js';
import { iso, personal, type Candidate } from '../../../domain/Insight.js';
import { consentSince, key, type Binding, type Connector, type ReadContext } from '../Binding.js';
import { SourceError } from '../SourceChecks.js';

type Devices = Pick<ConnectedDeviceAppService, 'listDevices' | 'getDevice' | 'listEvents'>;
type Device = Awaited<ReturnType<Devices['getDevice']>>;
type Event = Awaited<ReturnType<Devices['listEvents']>>[number];
const minute = 60_000;
const recoveryThreshold = 0.8;
const maxSampleGap = 7 * minute;

// Accept only a named, explicitly advertised capacity stream. No screenshots, device
// actions, freeform log text or inferred units are used.
const sample = z
  .object({
    metric: z.string().regex(/^[\w.-]{1,64}$/),
    unit: z.string().regex(/^[\w-]{1,20}$/),
    value: z.number().nonnegative(),
    capacity: z.number().positive(),
  })
  .refine((record) => record.value <= record.capacity);
const metricTypes = new Set(['metric.sample', 'telemetry.metric', 'resource.usage']);
// Only explicit activity streams count. An online device, an error, or CPU usage alone
// says nothing about whether its owner is available.
const activityTypes = new Set([
  'device.activity',
  'user.activity',
  'telemetry.activity',
  'device.busy',
  'device.focus',
  'focus.changed',
  'focus.mode',
  'device.availability',
  'availability.changed',
  'presence.changed',
]);
const activity = z.object({
  busy: z.boolean().optional(),
  active: z.boolean().optional(),
  inCall: z.boolean().optional(),
  focus: z.boolean().optional(),
  doNotDisturb: z.boolean().optional(),
  state: z.enum(['active', 'busy', 'focused', 'in_call', 'do_not_disturb', 'idle', 'available']).optional(),
});

function busyNow(events: Event[]) {
  const latest = events.at(-1);
  if (!latest || latest.occurredAt.getTime() === events.at(-2)?.occurredAt.getTime())
    throw new SourceError('incomplete');
  const { state, ...values } = activity.parse(latest.payload);
  if (Object.values(values).includes(true)) return true;
  if (state) return state !== 'idle' && state !== 'available';
  if (!Object.values(values).includes(false)) throw new SourceError('incomplete');
  return false;
}

function eligible(device: Device, owner: string): boolean {
  return device.userId === owner && device.trusted && !device.revokedAt && device.status !== 'revoked';
}

function eventTypes(device: Device) {
  const declared = device.eventDescriptors?.map((descriptor) => descriptor.event) ?? [];
  const types = new Set([...(device.supportedEvents ?? []), ...declared]);
  return [...types].filter((type) => /^[\w.-]{1,100}$/.test(type));
}

function visible(event: Event, device: Device, type: string, since: number, now: number) {
  return (
    event.userId === device.userId &&
    event.deviceId === device.id &&
    event.eventType === type &&
    event.occurredAt.getTime() >= since &&
    event.occurredAt <= event.receivedAt &&
    event.receivedAt.getTime() <= now &&
    (!event.expiresAt || event.expiresAt.getTime() > now)
  );
}

function series(events: Event[], now: number) {
  const last = events.at(-1);
  if (!last || now - last.occurredAt.getTime() > maxSampleGap) return;
  const current = z.array(sample).safeParse(events.map((event) => event.payload));
  if (!current.success) return;
  const { metric, unit, capacity } = current.data[0];
  if (
    current.data.some(
      (point) => point.metric !== metric || point.unit !== unit || point.capacity !== capacity,
    )
  )
    return;
  return { metric, unit, capacity, points: current.data };
}

function sustained(events: Event[], now: number) {
  const readings = series(events, now);
  if (!readings) return;
  const { points, metric, unit, capacity } = readings;
  let window: Window | undefined;
  let baseline: Event | undefined;
  let previous = 0;
  for (const [index, event] of events.entries()) {
    const time = event.occurredAt.getTime();
    if (time <= previous) return;
    // A rolling window or a telemetry gap must never manufacture a new threshold crossing.
    if (time - previous > maxSampleGap) baseline = undefined;
    const ratio = points[index].value / capacity;
    if (ratio < recoveryThreshold) baseline = event;
    window = baseline ? advance(window, event.occurredAt, ratio) : undefined;
    previous = time;
  }
  if (baseline && window?.confirmed)
    return { baseline, since: window.since, confirmed: window.confirmed, metric, unit, capacity };
}

interface Window {
  since: Date;
  count: number;
  confirmed?: number;
}

function advance(window: Window | undefined, at: Date, ratio: number): Window | undefined {
  if (ratio < (window?.confirmed ? recoveryThreshold : 0.9)) return;
  const next = window ?? { since: at, count: 0 };
  next.count++;
  if (next.count >= 4 && at.getTime() - next.since.getTime() >= 15 * minute) {
    next.confirmed ??= at.getTime();
  }
  return next;
}

function trend(source: string, label: string, events: Event[], now: number): Candidate[] {
  const measured = sustained(events, now);
  if (!measured) return [];
  const { baseline, since, confirmed, metric, unit, capacity } = measured;
  const interval = events.filter(
    (event) => event.occurredAt >= since && event.occurredAt.getTime() <= confirmed,
  );
  const evidence = [baseline, interval[0], interval[1], interval[2], interval.at(-1)!].map((event) => ({
    source,
    label,
    observedAt: event.occurredAt.toISOString(),
    excerpt: metric + ': ' + sample.parse(event.payload).value + ' / ' + capacity + ' ' + unit,
  }));
  return [
    {
      ...personal,
      key: key(source, metric, since.toISOString()),
      kind: 'trend',
      title: label + ' · High usage',
      summary: metric + ' reached at least 90% of capacity for 15 minutes.',
      why: 'The stream has not recovered below 80%. Review the readings before acting.',
      classification: 'supported',
      urgent: false,
      evidence,
      actions: [],
      verifiedAt: iso(now),
      expiresAt: iso(since.getTime() + 60 * minute),
    },
  ];
}

function deviceError(source: string, label: string, events: Event[], now: number): Candidate[] {
  const last = events.at(-1);
  if (!last || last.severity !== 'error') return [];
  const expires = Math.min(last.occurredAt.getTime() + 30 * minute, last.expiresAt?.getTime() ?? Infinity);
  if (expires <= now) return [];
  return [
    {
      ...personal,
      key: key(source, last.id),
      kind: 'device',
      title: label + ' reported an error',
      summary: 'The latest event on the selected stream was marked as an error.',
      why: 'Check the device for its current condition. No command was issued.',
      classification: 'verified',
      urgent: false,
      verifiedAt: iso(now),
      expiresAt: iso(expires),
      evidence: [
        { label, source, excerpt: last.eventType + ' · error', observedAt: last.occurredAt.toISOString() },
      ],
      actions: [],
    },
  ];
}

export class DeviceInsights implements Connector {
  constructor(private readonly devices: Devices) {}

  async bindings(userId: string): Promise<Binding[]> {
    const devices = await this.devices.listDevices(userId);
    return devices
      .filter((device) => eligible(device, userId))
      .flatMap((device) => eventTypes(device).map((type) => this.binding(device, type)));
  }

  private binding(device: Device, type: string): Binding {
    const metric = metricTypes.has(type);
    const availability = activityTypes.has(type);
    const id = 'device:' + key(device.userId, device.id, type);
    const label = (device.label || device.deviceName || device.id) + ' · ' + type;
    const description = metric
      ? 'Check for 15 minutes at or above 90% capacity after a reading below 80%.'
      : availability
        ? 'Check errors and, with availability enabled, recent busy or focus signals. No commands or media access.'
        : 'Check recent errors on this stream. No commands or media access.';
    return {
      source: { id, kind: 'device', label, description },
      busy: availability
        ? async (ctx, signal) => busyNow(await this.events(ctx, device.id, type, signal, 5 * minute))
        : undefined,
      read: async (context, signal) => {
        if (!context.account.settings.categories.includes(metric ? 'trend' : 'device')) return [];
        const events = await this.events(context, device.id, type, signal);
        return metric ? trend(id, label, events, context.now) : deviceError(id, label, events, context.now);
      },
    };
  }

  private async events(
    { account, now }: ReadContext,
    id: string,
    type: string,
    signal: AbortSignal,
    window = 60 * minute,
  ) {
    const owner = account.userId;
    const from = Math.max(consentSince(account, 'device:' + key(owner, id, type)), now - window);
    const result: Event[] = [];
    for (let page = 0; page < 3; page++) {
      signal.throwIfAborted();
      const batch = await this.devices.listEvents(owner, id, {
        limit: 100,
        offset: result.length,
        eventType: type,
        from: new Date(from),
        to: new Date(now),
      });
      result.push(...batch);
      if (batch.length < 100) break;
      if (page === 2) return [];
    }
    signal.throwIfAborted();
    const device = await this.devices.getDevice(owner, id);
    if (device.id !== id || !eligible(device, owner) || !eventTypes(device).includes(type)) return [];
    if (result.some((event) => !visible(event, device, type, from, now))) return [];
    // Multiple streams, reconnects or pagination races cannot support a single continuous history.
    if (new Set(result.map((e) => JSON.stringify([e.streamKey, e.sessionId]))).size > 1) return [];
    if (new Set(result.map((e) => e.id)).size !== result.length) return [];
    return result.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  }
}
