export interface ConnectionContextService {
  getConversationId(connectionId: string): string | undefined;
  getUserId(connectionId: string): string;
}
