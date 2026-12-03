/** A socket authority check failed before this owner attempted a command send. */
export class SocketAuthorizationError extends Error {
  readonly code: string;

  constructor(readonly reason: 'unavailable' | 'rejected', options?: ErrorOptions) {
    super(reason === 'unavailable' ? 'Socket authorization is temporarily unavailable' : 'Socket authorization was rejected', options);
    this.name = 'SocketAuthorizationError';
    this.code = `socket_authorization_${reason}`;
  }
}
