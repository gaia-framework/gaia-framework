import { injectable } from 'inversify';
import { SocketWrapper } from '../../../shared/types/SocketWrapper.js';

@injectable()
export class UserSessionSocketStore {
  private readonly sockets = new Map<string, SocketWrapper>();

  get(connectionId: string): SocketWrapper | undefined {
    return this.sockets.get(connectionId);
  }

  set(socket: SocketWrapper): void {
    this.sockets.set(socket.connectionId, socket);
  }

  remove(connectionId: string): void {
    this.sockets.delete(connectionId);
  }

  values(): IterableIterator<SocketWrapper> {
    return this.sockets.values();
  }
}