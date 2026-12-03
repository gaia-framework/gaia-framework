import { z } from 'zod';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import { HttpErrorSchema, jsonBody, jsonResponse, pathParameter, queryParameter } from '../../../../../shared/http/openapi/contractHelpers.js';
import { workspaceGuiDragSampleSchema, workspaceGuiControlRequestSchema, workspaceGuiInputRequestSchema, workspaceGuiResultContractSchema,
  workspaceGuiScreenshotRequestSchema, workspaceGuiViewSchema, workspaceGuiViewQuerySchema } from '../requests/WorkspaceGuiRequestSchemas.js';
import { workspaceGuiCommandSchema, workspaceGuiScreenshotSchema, workspaceGuiStateSchema } from './WorkspaceGuiSchemas.openapi.js';

const humanRead: Array<Record<string, string[]>> = [{ bearerAuth: [] }, { browserSession: [] }, { browserSessionDevelopment: [] }];
const humanWrite: Array<Record<string, string[]>> = [{ bearerAuth: [] }, { browserSession: [], csrfToken: [] }, { browserSessionDevelopment: [], csrfToken: [] }];
const invalidRequest = jsonResponse(z.object({ code: z.enum(['workspace_gui_request_invalid', 'workspace_gui_invalid_control']) }),
  'Malformed or unsupported request; unknown fields are rejected. Invalid JSON is rejected by the existing global Express parser as text/html before authentication/controller dispatch.');
const errors = {
  400: { ...invalidRequest, content: { ...invalidRequest.content, 'text/html': { schema: z.string() } } },
  401: jsonResponse(z.union([z.object({ code: z.literal('workspace_gui_session_inactive') }), HttpErrorSchema]), 'Missing/invalid/expired human authentication, or workspace_gui_session_inactive after revalidation'),
  403: jsonResponse(HttpErrorSchema, 'API key, delegated/service session, unavailable account or invalid cookie Origin/fetch-site/CSRF'),
  404: jsonResponse(z.object({ code: z.literal('workspace_not_found') }), 'Absent/non-durable workspace or a different owner'),
  409: jsonResponse(z.object({ code: z.enum(['workspace_gui_binding_stale', 'workspace_gui_control_conflict',
    'workspace_gui_input_unresolved', 'workspace_gui_authority_unavailable', 'workspace_gui_activity_unresolved',
    'workspace_gui_uncontained_activity', 'workspace_gui_activity_history_unavailable']) }), 'Unknown input or executor activity stays held; inspect/recover its original receipt before handoff. Uncontained effects and unavailable activity history refuse takeover.'),
  413: { description: 'The existing global 25 MiB JSON parser limit rejected the request before this controller.',
    content: { 'text/html': { schema: z.string() } } },
  503: jsonResponse(z.object({ code: z.enum(['workspace_gui_unavailable', 'workspace_gui_receipt_unavailable']) }), 'No replacement input is dispatched'),
};
const prerequisites = 'Requires the current owner human authorization session, owned active durable GUI workspace, current executor generation and active parent Run. Human entry additionally requires a server-persisted Computer and exact immutable placement resolving to an enabled Docker machine profile with gui=true, dedicated-machine isolation, machine-ext4 storage and private gui-v1 policy. Operator opt-in requires the supported matching backend and guest GUI pairing and a reservation of at least 1000 milli-CPU and 2 GiB memory; default machine profiles remain headless. Current enrolled guest-local assignment and exactly one successful original ensure for this generation and immutable spec are revalidated before guest delivery. Exposed VNC, host-container, absent assignment, stale/disabled profiles, interrupted starts and native capacity registration/activation domains are refused. These endpoints do not enable legacy Docker desktop handoff or native GUI capacity admission. Owner, raw session identity and controlling parent authority are derived server-side; expected parent/generation are stale-binding guards. Cookie writes require allowed Origin/fetch-site and x-gaia-csrf. API keys and delegated/service sessions are refused.';
const common = { tags: ['Workspaces'], parameters: [pathParameter('runId')] };
export const workspaceGuiPaths: HttpApiContract['paths'] = {
  '/runs/{runId}/gui/control': {
    get: { ...common, operationId: 'workspacesInspectGuiControl', summary: 'Inspect human/Run GUI control without claiming it',
      description: `${prerequisites} The nonsecret per-view UUID scopes the server-derived controller binding; responses never reveal raw session IDs or controller hashes. No control is represented by null.`,
      security: humanRead, parameters: [...common.parameters,
        queryParameter('viewId', workspaceGuiViewQuerySchema.shape.viewId, 'Nonsecret per-view UUID, retained across reconnects.', true),
        queryParameter('generation', workspaceGuiViewQuerySchema.shape.generation, 'Positive safe integer in canonical decimal text.', true),
        queryParameter('parentRunId', workspaceGuiViewQuerySchema.shape.parentRunId, 'Expected parent Run binding, not authority.', true)],
      responses: { 200: jsonResponse(workspaceGuiStateSchema, 'Current control state; private receipt payloads and identity are omitted'), ...errors } },
    post: { ...common, operationId: 'workspacesSetGuiControl', summary: 'Explicitly take human GUI control or return it to the Run',
      description: `${prerequisites} target=human derives this view's controller; target=run derives the actual parent Run. expectedRevision=null is allowed only for an initial human claim. Existing control requires its exact revision. A different controller advances epoch and revision atomically; unresolved input forbids handoff. Repeating the current target is an idempotent no-op at the current revision.`,
      security: humanWrite, requestBody: jsonBody(workspaceGuiControlRequestSchema),
      responses: { 200: jsonResponse(workspaceGuiStateSchema, 'Committed control state'), ...errors } },
  },
  '/runs/{runId}/gui/input': { post: { ...common, operationId: 'workspacesSendGuiInput', summary: 'Admit one explicit human GUI input',
    description: `${prerequisites} Requires this view's explicit human control and exact expectedRevision for new admission. Keep operationId/action/payload and the control epoch for original-result recovery. An exact already-pending retry only reads its original receipt, even if expectedRevision predates admission; it never resends. A new operation cannot replace an unknown pending input. Once admission commits, disconnect/cancellation cannot release its hold; a verified original terminal receipt is required. Cancellation observed before CAS refuses that transition; cancellation racing after a successful receipt-release CAS cannot undo the release.`,
    security: humanWrite, requestBody: jsonBody(workspaceGuiInputRequestSchema),
    responses: { 200: { ...jsonResponse(workspaceGuiCommandSchema, 'Exact original terminal outcome; success=false is a completed failed input, without private executor diagnostics'), headers: { 'X-GAIA-Control-Revision': { description: 'Committed revision after this input released its hold.', schema: { type: 'integer', minimum: 1 } } } }, ...errors } } },
  '/runs/{runId}/gui/input/drag': { post: { ...common, operationId: 'workspacesUpdateGuiDrag', summary: 'Update an admitted human pointer gesture',
    description: prerequisites + ' Only the controlling session and view can update their active gesture. A signed guest advertising orderedPointer can receive a cumulative list of up to 16 alternating primary-button down and up positions, starting with down. A guest also advertising hoverGesture accepts an empty button prefix to start with the button up at the first path position. Only a matching prefix of the original admitted gesture can be extended. Set release to close a completed gesture. Older interactive drags use the latest position and release flag.',
    security: humanWrite, requestBody: jsonBody(workspaceGuiDragSampleSchema, { viewId: 'd0c315be-8ffd-463b-bc7d-db941f473535', generation: 1,
      parentRunId: 'bb26068d-54d1-4148-b237-d61c31b19da1', operationId: '3c673351-ca6d-4048-9bc9-f58de4340827', epoch: 1, sequence: 4,
      x: 920, y: 350, release: false }),
    responses: { 200: jsonResponse(z.object({ accepted: z.boolean() }), 'The current guest gesture accepted the sample', { accepted: true }), ...errors } } },
  '/runs/{runId}/gui/input/result': { post: { ...common, operationId: 'workspacesRecoverGuiInput', summary: 'Recover the original human input result',
    description: `${prerequisites} The default reads the original receipt. With cancelIfUndelivered, a capable supervisor may atomically cancel an input that never started. Recovery never sends the input again. source=operation supplies the original operationId/action/payload and original controller epoch; the server derives its exact journal identity. source=pending supplies exact expectedRevision and reconciles only the stored pending command identity, allowing a new valid owner session to resolve a revoked session's terminal hold without learning its controller binding. A matching hold is released only by its authenticated original terminal receipt. Recovery of an older command never replaces a newer controller/input. Unknown/nonterminal/mismatched receipts return 409 and remain held. With an original admissionRevision and cancelIfUndelivered, a current controller can reserve the missing operation at that exact revision solely to record its cancellation. Recovery never delivers the original action or changes controller.`,
    security: humanWrite, requestBody: jsonBody(workspaceGuiResultContractSchema),
    responses: { 200: jsonResponse(workspaceGuiCommandSchema, 'Authenticated original terminal outcome'), ...errors } } },
  '/runs/{runId}/gui/performance': { post: { ...common, operationId: 'workspacesReadGuiPerformance', summary: 'Read owner workspace resource usage and high frame rate availability',
    description: prerequisites + ' Returns aggregate CPU and memory for the current supervisor and workload. hoverGesture indicates support for starting an ordered pointer gesture with the button up. Missing or stale guest readings produce null usage.',
    security: humanWrite, requestBody: jsonBody(workspaceGuiViewSchema, { viewId: '10000000-0000-4000-8000-000000000001',
      parentRunId: '20000000-0000-4000-8000-000000000002', generation: 1 }),
    responses: { 200: jsonResponse(z.object({ supports60: z.boolean(), interactiveDrag: z.literal(true).optional(), orderedPointer: z.literal(true).optional(), hoverGesture: z.literal(true).optional(), usage: z.object({ observedAt: z.number().int().positive(),
      cpuMillis: z.number().int().nonnegative(), cpuLimitMillis: z.number().int().positive(),
      memoryBytes: z.number().int().nonnegative(), memoryLimitBytes: z.number().int().positive() }).nullable() }),
      'Workspace usage and capability', { supports60: true, usage: { observedAt: 1795500000000, cpuMillis: 805,
        cpuLimitMillis: 4000, memoryBytes: 734003200, memoryLimitBytes: 2147483648 } }), ...errors } } },
  '/runs/{runId}/gui/video': { post: { ...common, operationId: 'workspacesStreamGuiVideo', summary: 'Watch the owned desktop continuously',
    description: prerequisites + ' The operator selects HTTPS or LiveKit. HTTPS negotiates the VP8 frame rate and cursor from the Accept media ranges and their quality values. An absent or wildcard Accept defaults to 12 fps over HTTPS. LiveKit requires an explicit, acceptable application/vnd.gaia.livekit+ndjson range. A LiveKit viewer can also send VP8 preferences to select the encoder settings. The original HTTP request remains open and reauthorizes viewing for both providers. Closing it withdraws demand. Human input uses its own authenticated channel.',
    security: humanWrite, requestBody: jsonBody(workspaceGuiViewSchema),
    responses: { 200: { description: 'VP8 in IVF frame records, starting with a keyframe, 1280x800 at 12 Hz by default. Request fps=12, fps=30 or fps=60 on the VP8 media type to select a guest encoder. HTTPS returns the selected fps parameter and preserves the bare VP8 type for clients using the implicit 12 fps default. 60 requires an enabled profile and capable signed guest. A client rendering its own pointer may append the cursor=local media parameter. A supporting guest returns cursor-free frames and echoes the parameter. Watching uses embedded-cursor frames. Both representations require the same owner and workspace authorization.',
      headers: {
        'Cache-Control': { description: 'Keep the authorized stream private and disable caching and transformation.',
          schema: { type: 'string', const: 'private, no-store, no-transform' } },
        'X-Accel-Buffering': { description: 'Disable proxy response buffering for interactive viewing.',
          schema: { type: 'string', const: 'no' } },
        'X-Content-Type-Options': { schema: { type: 'string', const: 'nosniff' } },
      },
      content: { 'application/vnd.gaia.vp8': { schema: { type: 'string', format: 'binary' },
        examples: { header: { summary: 'First 12 bytes of a record with a 1024-byte payload and presentation timestamp zero',
          value: String.fromCodePoint(0, 4) + String.fromCodePoint(0).repeat(10) } } },
        'application/vnd.gaia.livekit+ndjson': { schema: { type: 'string',
          description: 'One session line with type, url, token, room, identity, publisherIdentity, trackName, frameRate and localCursor, followed by heartbeat lines while viewing remains authorized. The token permits subscribing only to this private room.' },
          examples: { session: { summary: 'Room admission and one renewal; all credential values are illustrative',
            value: JSON.stringify({ type: 'session', url: 'wss://media.example.test', token: 'example-viewer-grant',
              room: 'gaia-desktop-10000000-0000-4000-8000-000000000001', identity: '10000000-0000-4000-8000-000000000002',
              publisherIdentity: '10000000-0000-4000-8000-000000000003', trackName: 'desktop', frameRate: 30, localCursor: true })
              + '\n{"type":"heartbeat"}\n' } } } } },
      406: jsonResponse(z.object({ code: z.enum(['desktop_frame_rate_unavailable', 'desktop_transport_unavailable']) }),
        'Requested rate unavailable, or the Accept header excludes the configured desktop representation'), ...errors,
      503: jsonResponse(z.object({ code: z.enum(['workspace_gui_unavailable', 'workspace_gui_receipt_unavailable', 'desktop_local_cursor_unavailable']) }),
        'Desktop stream or receipt temporarily unavailable. If the guest reports desktop_local_cursor_unavailable, the viewer can reopen the stream with the guest cursor embedded.') } } },
  '/runs/{runId}/gui/screenshot': { post: { ...common, operationId: 'workspacesObserveGuiScreenshot', summary: 'Observe the owned GUI desktop through its original authenticated receipt',
    description: `${prerequisites} Does not claim interactive control or alter another pending input. operationId is scoped to this authenticated view/generation; a retry uses the same journal identity. Returns at most 16 MiB base64 characters as image/png. No VNC or connection credentials are exposed.`,
    security: humanWrite, requestBody: jsonBody(workspaceGuiScreenshotRequestSchema),
    responses: { 200: jsonResponse(workspaceGuiScreenshotSchema, 'Original screenshot payload; Cache-Control: no-store'), ...errors } } },
};
