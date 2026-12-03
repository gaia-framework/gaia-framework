export type WebSocketResponsePayload = {
  connectionId: string;
  data: any;
};

export type WebSocketErrorPayload = {
  connectionId: string;
  error: any;
};