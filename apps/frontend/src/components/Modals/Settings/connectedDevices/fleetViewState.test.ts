import { describe, expect, it } from 'vitest';
import { readFleetView, writeFleetView } from './fleetViewState';

describe('fleet view URLs', () => {
  it('round-trips every maintained filter and keeps unrelated query parameters', () => {
    const view = {
      ...readFleetView(''), tab: 'commands' as const, sort: 'last-seen' as const,
      deviceSearch: 'Pi & camera #1', deviceStatus: 'offline', attentionOnly: true, showRevoked: true,
      eventDevice: 'pi-1', eventType: 'sensor.motion.detected', eventSeverity: 'warn', eventHasMedia: true,
      eventTimeRange: { from: '2026-10-01T12:00:00.000Z', to: '2026-10-02T12:00:00.000Z' },
      commandDevice: 'pi-2', commandStatus: 'attention', commandAction: 'camera.capture', commandRuntime: 'local_agent',
      commandTimeRange: { from: '2026-09-01T12:00:00.000Z', to: '2026-09-02T12:00:00.000Z' },
    };
    const search = writeFleetView('?source=notification', view);

    expect(readFleetView(search)).toEqual(view);
    expect(new URLSearchParams(search).get('source')).toBe('notification');
    expect(writeFleetView(search, readFleetView(''))).toBe('?source=notification');
  });

  it('ignores unknown enums and malformed, ambiguous or reversed dates', () => {
    const view = readFleetView('?tab=unknown&sort=unknown&status=revoked&severity=critical&runtime=invalid&commandStatus=invalid&attention=true&eventFrom=nonsense&eventTo=2026-10-01&commandFrom=2026-10-02T00:00:00Z&commandTo=2026-10-01T00:00:00Z');

    expect(view).toEqual(readFleetView(''));
    expect(readFleetView('?eventFrom=2026-10-01T12:00:00%2B02:00').eventTimeRange.from).toBe('2026-10-01T10:00:00.000Z');
  });

  it('omits defaults and only serializes view fields', () => {
    expect(writeFleetView('', readFleetView(''))).toBe('');
    const view = { ...readFleetView(''), tab: 'devices' as const, deviceKey: 'not-a-view-field' };

    expect(writeFleetView('', view)).toBe('?tab=devices');
  });

  it.each(['2026-02-30', '2026-04-31', '2026-02-29', '2100-02-29', '2026-00-12', '2026-12-00'])(
    'leaves impossible calendar bounds unset: %s', date => {
      const params = new URLSearchParams({
        eventFrom: `${date}T00:00:00Z`, commandTo: `${date}T23:00:00+02:00`,
      });
      const view = readFleetView(params.toString());

      expect(view.eventTimeRange.from).toBeUndefined();
      expect(view.commandTimeRange.to).toBeUndefined();
    },
  );

  it.each(['2024-02-29', '2000-02-29', '2026-04-30'])(
    'preserves valid calendar bounds including leap days: %s', date => {
      const params = new URLSearchParams({ eventFrom: `${date}T00:00:00Z`, commandTo: `${date}T23:00:00+02:00` });
      const view = readFleetView(params.toString());

      expect(view.eventTimeRange.from).toBe(`${date}T00:00:00.000Z`);
      expect(view.commandTimeRange.to).toBe(`${date}T21:00:00.000Z`);
    },
  );
});
