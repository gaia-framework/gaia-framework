import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";

export class EventDispatcher<
  EM extends { [K in keyof EM]: (event: any, connectionId: string) => Promise<void> },
  E // Event type
> {
  private readonly handlers: Partial<EM> = {};
  private fallbackHandler?: (event: E, connectionId: string) => Promise<void>;

  constructor(
    private readonly loggerService: LoggerService,
    private readonly getEventType: (event: E) => string
  ) { }

  /**
   * Registers a handler for a specific event type.
   * @param eventType The type of the event to handle.
   * @param handler The handler function.
   */
  on<K extends keyof EM>(eventType: K, handler: EM[K]): void {
    this.handlers[eventType] = handler;
  }

  onUnhandled(handler: (event: E, connectionId: string) => Promise<void>): void {
    this.fallbackHandler = handler;
  }

  /**
   * Dispatches an event to the appropriate handler based on its type.
   * @param event The event to dispatch.
   */
  async dispatch(event: E, connectionId: string): Promise<void> {
    const eventType = this.getEventType(event);
    if (!eventType) {
      this.loggerService.warn('Received an empty event with no keys.');
      return;
    }

    const handler = this.handlers[eventType as keyof EM];

    if (handler) {
      await handler(event, connectionId);
    } else if (this.fallbackHandler) {
      await this.fallbackHandler(event, connectionId);
    } else {
      this.loggerService.warn(`No handler registered for realtime event type: ${eventType}`);
    }
  }
}