import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

/** An optional transport owns matched upgrades and their shutdown, including rejected requests. */
export interface WebSocketUpgradeEndpoint {
  tryUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean;
  close(): Promise<void>;
}
