export interface IncomingSocketMessage {
  data: any;
}

export interface OutgoingSocketMessage {
  type: string;
  data: any;
}

export type WebSocketMessage = string | Buffer | Record<string, unknown>;