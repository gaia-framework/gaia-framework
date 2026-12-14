/**
 * Represents a logger service that provides methods for logging different types of messages.
 */
export interface LoggerService {
  /** Lets expensive trace producers use the sink's effective level, including configuration overrides. */
  isDebugEnabled?(): boolean;

  /**
   * Logs an informational message.
   * @param message - The message to be logged.
   * @param meta - Additional metadata or context to include with the log entry.
   */
  info(message: string, ...meta: any[]): void;

  /**
   * Logs a warning message.
   * @param message - The message to be logged.
   * @param meta - Additional metadata or context to include with the log entry.
   */
  warn(message: string, ...meta: any[]): void;

  /**
   * Logs an error message.
   * @param message - The message to be logged.
   * @param meta - Additional metadata or context to include with the log entry.
   */
  error(message: string, ...meta: any[]): void;

  /**
   * Logs a debug message.
   * @param message - The message to be logged.
   * @param meta - Additional metadata or context to include with the log entry.
   */
  debug(message: string, ...meta: any[]): void;

  /** Releases process-owned logger transports for one-shot runtime commands. */
  shutdown?(): Promise<void>;
}
