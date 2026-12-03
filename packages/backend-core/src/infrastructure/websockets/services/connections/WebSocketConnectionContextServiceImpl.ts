import { injectable, inject } from "inversify";
import { ConnectionContextService } from "../../../../core/domain/ports/services/realtime/ConnectionContextService.js";
import { RootTypes } from "../../../di/types.js";
import { WebSocketConnectionContextStore } from "../../store/WebSocketConnectionContextStore.js";

@injectable()
export class WebSocketConnectionContextServiceImpl implements ConnectionContextService {
  constructor(
    @inject(RootTypes.WebSocketConnectionContextStore) private readonly store: WebSocketConnectionContextStore
  ) { }

  getConversationId(connectionId: string): string | undefined {
    const context = this.store.get(connectionId);
    return context?.socket.conversationId;
  }

  getUserId(connectionId: string): string {
    const context = this.store.get(connectionId);
    if (!context || !context.socket.userId) {
      throw new Error(`No userId found for connectionId: ${connectionId}`);
    }
    return context.socket.userId;
  }
}