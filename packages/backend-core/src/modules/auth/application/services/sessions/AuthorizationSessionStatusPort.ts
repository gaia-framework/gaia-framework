export interface AuthorizationSessionStatusPort {
  isActive(sessionId: string, userId: string, authSessionVersion: number): Promise<boolean>;
  markRevoked(sessionIds: readonly string[]): Promise<void>;
}
