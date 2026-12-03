import WebSocket, { type RawData } from 'ws';
import { z } from 'zod';
import type { HumanAuthorizationSession } from '../../../../../shared/application/services/authorization/HumanAuthorizationSessionLookup.js';
import { WorkspaceGuiHumanService, type ContinueDesktopPointer } from '../../../application/services/gui/WorkspaceGuiHumanService.js';
import { workspaceGuiInputRequestSchema, workspaceGuiInputActionSchema, workspaceGuiDragSampleSchema, workspaceGuiViewSchema } from '../requests/WorkspaceGuiRequestSchemas.js';

export const DesktopInputServiceFactory = Symbol('DesktopInputServiceFactory');
const bindingSchema = z.strictObject({ type: z.literal('bind'), workspaceId: z.uuid(), view: workspaceGuiViewSchema, epoch: z.number().int().positive() });
const messageSchema = z.strictObject({ type: z.enum(['input', 'drag', 'afterWheel']), id: z.uuid(), body: z.record(z.string(), z.unknown()) });

// The socket capability is optional and leaves legacy HTTP and WebSocket messages intact.
const afterWheelSchema = z.strictObject({
  afterOperationId: z.uuid(), operationId: z.uuid(), input: workspaceGuiInputActionSchema,
});
type SocketBinding = z.infer<typeof bindingSchema>;
type InputMessage = z.infer<typeof messageSchema>;

interface SocketWheel {
  operationId: string;
  releaseRevision: Promise<number | undefined>;
  hasSuccessor: boolean;
}

/** The upgrade supplies the verified login. Only an existing human takeover can bind this connection. */
export function serveDesktopInput(ws: WebSocket, gui: WorkspaceGuiHumanService, session: HumanAuthorizationSession): void {
  const lifetime = new AbortController();
  // Socket-local scheduling only. The input service and the actual runner socket
  // independently check the session, epoch, pending command and view on delivery.
  const starting = new Map<string, Promise<ContinueDesktopPointer | null>>();
  let binding: SocketBinding | undefined;
  // A connection may hold one keyboard event behind its own wheel. Only the
  // predecessor's confirmed journal release supplies a revision for admission.
  let wheel: SocketWheel | undefined;
  let successorRunning = false;
  let bindingStarted = false, pending = 0, windowStart = 0, frameCount = 0;
  const close = () => {
    lifetime.abort();
    ws.close(1008, 'Desktop input unavailable');
  };
  const bindDeadline = setTimeout(close, 8000);
  const expiry = setTimeout(close, Math.max(1, Math.min(2_147_483_647, session.accessExpiresAt - Date.now())));
  ws.once('close', () => {
    lifetime.abort();
    clearTimeout(bindDeadline);
    clearTimeout(expiry);
  });
  ws.on('message', (data, binary) => {
    if (binary || lifetime.signal.aborted || ws.readyState !== WebSocket.OPEN) return close();
    const receivedAt = Date.now();
    if (receivedAt - windowStart >= 1000) {
      frameCount = 0;
      windowStart = receivedAt;
    }
    if (++frameCount > 80 || pending >= 5 || receivedAt >= session.accessExpiresAt) return close();
    const successorSlot = pending === 4;
    pending++;
    void handle(data, receivedAt, successorSlot).catch(close).finally(() => { pending--; });
  });
  function send(value: object) {
    if (!lifetime.signal.aborted && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value));
  }

  function sendInputResult(id: string, receivedAt: number, result: Awaited<ReturnType<WorkspaceGuiHumanService['input']>>) {
    send({
      type: 'desktop.result', id, receivedAt, result: {
        commandId: result.id, action: result.action, success: result.success, controlRevision: result.controlRevision,
      }
    });
  }
  async function handle(data: RawData, receivedAt: number, successorSlot: boolean) {
    const message: unknown = JSON.parse(data.toString());
    if (!binding) return bind(message, successorSlot);
    const request = messageSchema.parse(message);
    if (successorSlot && request.type !== 'afterWheel') return close();
    try {
      if (request.type === 'afterWheel') await afterWheel(binding, request, receivedAt);
      else if (request.type === 'drag') await dragSample(binding, request, receivedAt);
      else await input(binding, request, receivedAt);
    } catch {
      // A failed or disconnected request may already have a durable receipt. Never redispatch it.
      send({ type: 'desktop.result', id: request.id, receivedAt, error: 'desktop_input_unconfirmed' });
    }
  }

  async function bind(message: unknown, successorSlot: boolean) {
    if (bindingStarted || successorSlot) return close();
    bindingStarted = true;
    const request = bindingSchema.parse(message);
    const state = await gui.inspect(request.workspaceId, session, request.view, lifetime.signal);
    if (state.control?.controller.kind !== 'human' || state.control.controller.sessionId !== state.controllerId ||
      state.control.epoch !== request.epoch) return close();
    binding = request;
    clearTimeout(bindDeadline);
    send({ type: 'desktop.ready', wheelSuccessor: true });
  }

  async function afterWheel({ workspaceId, view, epoch }: SocketBinding, { id, body }: InputMessage, receivedAt: number) {
    const request = afterWheelSchema.parse(body);
    const preceding = wheel;
    if (!preceding || preceding.hasSuccessor || preceding.operationId !== request.afterOperationId ||
      request.operationId === preceding.operationId || (request.input.action !== 'gui_type' && request.input.action !== 'gui_keypress')) {
      throw new Error('Unmatched wheel successor');
    }
    preceding.hasSuccessor = true;
    successorRunning = true;
    try {
      const revision = await preceding.releaseRevision;
      lifetime.signal.throwIfAborted();
      if (revision === undefined || Date.now() >= Math.min(receivedAt + 15_000, session.accessExpiresAt)) {
        send({ type: 'desktop.result', id, receivedAt, skipped: true });
        return;
      }
      const result = await gui.input(workspaceId, session, view, revision,
        { ...request.input, operationId: request.operationId }, lifetime.signal, epoch);
      sendInputResult(id, receivedAt, result);
    } finally {
      successorRunning = false;
    }
  }

  async function dragSample({ workspaceId, view, epoch }: SocketBinding, { id, body }: InputMessage, receivedAt: number) {
    const request = workspaceGuiDragSampleSchema.parse({ ...body, ...view, epoch });
    const continuation = starting.get(request.operationId);
    let result: { accepted: boolean };
    if (continuation) {
      const forward = await continuation;
      lifetime.signal.throwIfAborted();
      result = forward ? await forward(request) : { accepted: false };
    } else {
      result = await gui.dragSample(workspaceId, session, view, request, lifetime.signal);
    }
    send({ type: 'desktop.result', id, receivedAt, result });
  }

  async function input({ workspaceId, view, epoch }: SocketBinding, { id, body }: InputMessage, receivedAt: number) {
    const request = workspaceGuiInputRequestSchema.parse({ ...body, ...view });
    if (successorRunning) throw new Error('Desktop input already follows an active wheel');
    let releasedRevision: number | undefined;
    let releaseWheel: ((revision: number | undefined) => void) | undefined;
    wheel = request.input.action === 'gui_scroll'
      ? {
        operationId: request.operationId, hasSuccessor: false,
        releaseRevision: new Promise(resolve => { releaseWheel = resolve; })
      }
      : undefined;
    const orderedDrag = request.input.action === 'gui_drag' && 'buttonEdges' in request.input.payload;
    let signalStarted: ((forward: ContinueDesktopPointer | null) => void) | undefined;
    if (orderedDrag) {
      if (starting.has(request.operationId)) return close();
      starting.set(request.operationId, new Promise(resolve => { signalStarted = resolve; }));
    }
    try {
      const result = await gui.input(workspaceId, session, view, request.expectedRevision,
        { ...request.input, operationId: request.operationId }, lifetime.signal, epoch,
        orderedDrag ? signalStarted : undefined);
      if (result.success && result.action === 'gui_scroll' && result.controlRevision !== undefined &&
        result.controlRevision > request.expectedRevision) releasedRevision = result.controlRevision;
      sendInputResult(id, receivedAt, result);
    } finally {
      releaseWheel?.(releasedRevision);
      signalStarted?.(null);
      if (orderedDrag) starting.delete(request.operationId);
    }
  }
}
