/**
 * Interface representing a factory for creating loggers.
 */
export interface LoggerFactory<T> {
  createLogger(): T;
}