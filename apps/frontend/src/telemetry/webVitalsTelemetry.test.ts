import type { Metric } from 'web-vitals';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordWebVital, WEB_VITAL_EVENT_NAME } from './webVitalsTelemetry';

const loggerDebug = vi.hoisted(() => vi.fn());

vi.mock('../utils/logger', () => ({
  default: {
    debug: loggerDebug,
  },
}));

describe('webVitalsTelemetry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('records a performance mark and emits a sanitized telemetry event', () => {
    const mark = vi.fn();
    vi.stubGlobal('performance', { mark });
    const listener = vi.fn();
    window.addEventListener(WEB_VITAL_EVENT_NAME, listener);
    const metric = {
      name: 'LCP',
      value: 842,
      delta: 842,
      rating: 'good',
      navigationType: 'navigate',
      navigationId: 1,
      id: 'vital-1',
      entries: [],
    } as Metric;

    recordWebVital(metric);

    const expectedDetail = {
      name: 'LCP',
      value: 842,
      delta: 842,
      rating: 'good',
      navigationType: 'navigate',
      id: 'vital-1',
    };
    expect(mark).toHaveBeenCalledWith('gaia:web-vital:lcp', { detail: expectedDetail });
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual(expectedDetail);
    expect(loggerDebug).toHaveBeenCalledWith('Web vital', expectedDetail);
    window.removeEventListener(WEB_VITAL_EVENT_NAME, listener);
  });
});
