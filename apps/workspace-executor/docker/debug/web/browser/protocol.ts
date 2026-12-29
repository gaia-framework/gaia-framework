import type { ProtocolMapping } from 'devtools-protocol/types/protocol-mapping.js';

type Commands = ProtocolMapping.Commands;
type Events = ProtocolMapping.Events;

export type Command = keyof Commands;
export type Result<M extends Command> = Commands[M]['returnType'];
export type Arguments<M extends Command> = Commands[M]['paramsType'][0];
export type Remote = <M extends Command>(
  method: M,
  params?: Arguments<M>,
  timeoutMs?: number,
) => Promise<Result<M>>;

type EventName =
  | 'Debugger.scriptParsed'
  | 'Debugger.breakpointResolved'
  | 'Debugger.paused'
  | 'Debugger.resumed'
  | 'Page.frameStartedLoading'
  | 'Page.frameStoppedLoading'
  | 'Fetch.requestPaused'
  | 'Page.javascriptDialogOpening'
  | 'Runtime.executionContextDestroyed'
  | 'Runtime.executionContextsCleared'
  | 'Runtime.exceptionThrown'
  | 'Runtime.consoleAPICalled';

export type BrowserEvent = {
  [M in EventName]: { method: M; params: Events[M][0]; sessionId: string };
}[EventName];

export type Viewport = { width: number; height: number };

export type Gesture =
  | { operation: 'key'; key: string }
  | { operation: 'text'; text: string }
  | { operation: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
  | { operation: 'reload' | 'back' | 'forward' };

export type Launch = Partial<Viewport> & { path: string; services?: string[] };
export type SetPoints = { source: { path: string }; breakpoints: { line: number; condition?: string }[] };

interface Requests {
  launch: Launch;
  setBreakpoints: SetPoints;
  scopes: { frameId: number };
  variables: { variablesReference: number };
  setExceptionBreakpoints: { filters: string[] };
  browserInput: Gesture | ({ operation: 'resize' } & Viewport);
  click: { x: number; y: number };
}

type SimpleRequest =
  | 'initialize'
  | 'configurationDone'
  | 'threads'
  | 'stackTrace'
  | 'exceptionInfo'
  | 'continue'
  | 'stepIn'
  | 'next'
  | 'stepOut'
  | 'pause'
  | 'capture'
  | 'disconnect';

export type AdapterRequest = { type: 'request'; seq: number } & (
  | { command: SimpleRequest; arguments?: undefined }
  | { [K in keyof Requests]: { command: K; arguments: Requests[K] } }[keyof Requests]
);

export type ServiceReply = { type: 'response'; request_seq: number } & (
  | { success: true; body: { json: string } }
  | { success: false }
);
