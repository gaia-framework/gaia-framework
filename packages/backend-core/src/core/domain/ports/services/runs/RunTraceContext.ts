/** Server-derived trace identity only. Never carries prompts, credentials or baggage. */
export interface RunTraceIdentity {
  traceId: string;
  spanId: string;
  traceFlags: number;
}

export interface RunTraceContext {
  capture(): RunTraceIdentity | undefined;
}
