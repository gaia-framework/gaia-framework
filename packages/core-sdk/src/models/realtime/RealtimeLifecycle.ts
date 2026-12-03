/** Additive provider-relay notifications. Resumption handles never leave the backend. */
export type RealtimeLifecycleEvent =
  | { type: 'realtime.reconnecting'; provider: string }
  | { type: 'realtime.model' | 'realtime.resumed'; provider: string; model: string; voice: string };
