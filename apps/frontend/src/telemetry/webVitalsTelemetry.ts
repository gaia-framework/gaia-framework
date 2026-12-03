import type { Metric } from 'web-vitals';
import logger from '../utils/logger';

export const WEB_VITAL_EVENT_NAME = 'gaia:web-vital';

export interface WebVitalTelemetryDetail {
  readonly name: Metric['name'];
  readonly value: number;
  readonly delta: number;
  readonly rating: Metric['rating'];
  readonly navigationType: Metric['navigationType'];
  readonly id: string;
}

declare global {
  interface WindowEventMap {
    [WEB_VITAL_EVENT_NAME]: CustomEvent<WebVitalTelemetryDetail>;
  }
}

export const recordWebVital = (metric: Metric): void => {
  const detail: WebVitalTelemetryDetail = Object.freeze({
    name: metric.name,
    value: metric.value,
    delta: metric.delta,
    rating: metric.rating,
    navigationType: metric.navigationType,
    id: metric.id,
  });

  if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
    performance.mark(`gaia:web-vital:${metric.name.toLowerCase()}`, { detail });
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<WebVitalTelemetryDetail>(WEB_VITAL_EVENT_NAME, { detail }));
  }

  logger.debug('Web vital', detail);
};
