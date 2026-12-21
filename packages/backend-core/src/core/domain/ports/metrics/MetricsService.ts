export type MetricAttributes = Record<string, string | number | boolean>;

export interface MetricsService {
  /** Allows expensive collectors to stay dormant when telemetry is disabled. */
  isEnabled?(): boolean;
  incrementRouteRequest(route: string, method: string): void;
  incrementModelRequest(model: string): void;
  recordRequestDuration(durationSeconds: number, route: string, method: string, statusCode: number): void;
  incrementError(route: string, method: string, statusCode: number): void;
  incrementActiveRequests(route: string, method: string): void;
  decrementActiveRequests(route: string, method: string): void;
  recordRequestSize(route: string, method: string, size: number): void;
  recordResponseSize(route: string, method: string, size: number): void;
  incrementCounter(name: string, value?: number, attributes?: MetricAttributes): void;
  recordHistogram(name: string, value: number, attributes?: MetricAttributes): void;
  addUpDownCounter(name: string, value: number, attributes?: MetricAttributes): void;
  setGauge(name: string, value: number, attributes?: MetricAttributes): void;
}