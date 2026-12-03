import { injectable } from "inversify";
import { WebSocketConnectionContext } from "../base/contexts/WebSocketConnectionContext.js";

@injectable()
export class WebSocketConnectionContextStore {
  private readonly connectionContextMap = new Map<string, WebSocketConnectionContext>();

  get(connectionId: string): WebSocketConnectionContext | undefined {
    return this.connectionContextMap.get(connectionId);
  }

  set(connectionId: string, context: WebSocketConnectionContext): void {
    this.connectionContextMap.set(connectionId, context);
  }

  remove(connectionId: string): void {
    this.connectionContextMap.delete(connectionId);
  }

  values(): IterableIterator<WebSocketConnectionContext> {
    return this.connectionContextMap.values();
  }
}