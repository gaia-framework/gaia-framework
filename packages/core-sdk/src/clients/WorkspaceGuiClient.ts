import type { Transport } from '../transport/Transport';
import type { RequestOptions } from '../types';
import { ApiClientError, createApiClientError } from './AuthClient';
import { readWorkspaceDesktopLease, type WorkspaceDesktopLiveKitLease } from './WorkspaceDesktopVideoLease';
export type { WorkspaceDesktopLiveKitGrant, WorkspaceDesktopLiveKitLease } from './WorkspaceDesktopVideoLease';

type VideoOptions = RequestOptions & { frameRate?: 12 | 30 | 60; localCursor?: boolean };
export type WorkspaceDesktopVideo = { provider: 'https'; stream: ReadableStream<Uint8Array> }
  | { provider: 'livekit'; lease: WorkspaceDesktopLiveKitLease };

export interface WorkspaceGuiPerformance {
  supports60: boolean;
  interactiveDrag?: true;
  orderedPointer?: true;
  hoverGesture?: true;
  usage: { observedAt: number; cpuMillis: number; cpuLimitMillis: number; memoryBytes: number; memoryLimitBytes: number } | null;
}
export interface WorkspaceGuiView { viewId: string; generation: number; parentRunId: string }
export type WorkspaceGuiInput =
  | { action: 'gui_click'; payload: { x: number; y: number; button: number } }
  | { action: 'gui_double_click' | 'gui_move'; payload: { x: number; y: number } }
  | { action: 'gui_drag'; payload: { path: Array<{ x: number; y: number }>; interactive?: true; buttonEdges?: Array<{ x: number; y: number }> } }
  | { action: 'gui_scroll'; payload: { x: number; y: number; scroll_x: number; scroll_y: number } }
  | { action: 'gui_type'; payload: { text: string } }
  | { action: 'gui_keypress'; payload: { keys: string[] } };
export interface WorkspaceGuiCommand { commandId: string; action: WorkspaceGuiInput['action']; success: boolean; controlRevision?: number }
export interface WorkspaceGuiState {
  workspaceId: string; parentRunId: string; generation: number;
  control: { revision: number; epoch: number; controller: { kind: 'run' } | { kind: 'human'; currentView: boolean };
    pendingInput: { commandId: string; action: WorkspaceGuiInput['action'] } | null } | null;
}
export interface WorkspaceGuiWorkspace {
  id: string; status: string; durable?: boolean; gui?: boolean; generation?: number; parentRunId?: string | null;
}
export interface WorkspaceGuiInputRequest extends WorkspaceGuiView { expectedRevision: number; operationId: string; input: WorkspaceGuiInput }
export type WorkspaceGuiResultRequest = WorkspaceGuiView & { cancelIfUndelivered?: true } & (
  | { source: 'operation'; epoch: number; admissionRevision?: number; operationId: string; input: WorkspaceGuiInput }
  | { source: 'pending'; expectedRevision: number });

function desktopMediaType(response: Response): string | undefined {
  return response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
}

/** Read complete parameters so a semicolon inside a quoted extension cannot advertise a capability. */
function desktopMediaParameters(header: string): Map<string, string> | undefined {
  const values = new Map<string, string>();
  const parameter = /;\s*([^=;\s]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^";\s]+))\s*/y;
  let offset = header.indexOf(';');

  while (offset >= 0 && offset < header.length) {
    parameter.lastIndex = offset;
    const match = parameter.exec(header);
    if (!match) return undefined;

    const name = match[1].toLowerCase();
    const value = match[2]?.replace(/\\(.)/g, '$1') ?? match[3];
    // Repeated parameters cannot establish a unique negotiated value.
    values.set(name, values.has(name) ? '' : value.toLowerCase());
    offset = parameter.lastIndex;
  }

  return values;
}

/** Human-session GUI delivery. These methods never mint operation IDs or automatically resend input. */
export class WorkspaceGuiClient {
  constructor(private readonly transport: Transport) {}

  async workspace(id: string, options?: RequestOptions): Promise<WorkspaceGuiWorkspace> {
    const workspace = await this.request<WorkspaceGuiWorkspace>(`/workspaces/runs/${encodeURIComponent(id)}`, {
      method: 'GET', headers: { Accept: 'application/vnd.gaia.workspace.v2+json, application/json;q=0.9' },
    }, options);
    // Only desktop prerequisites are exposed here; lifecycle metadata and legacy connection fields are not retained.
    return { id: workspace.id, status: workspace.status, durable: workspace.durable, gui: workspace.gui,
      generation: workspace.generation, parentRunId: workspace.parentRunId };
  }

  inspect(id: string, view: WorkspaceGuiView, options?: RequestOptions): Promise<WorkspaceGuiState> {
    const query = new URLSearchParams({ viewId: view.viewId, generation: String(view.generation), parentRunId: view.parentRunId });
    return this.request(`/workspaces/runs/${encodeURIComponent(id)}/gui/control?${query}`, { method: 'GET' }, options);
  }

  control(id: string, body: WorkspaceGuiView & { expectedRevision: number | null; target: 'human' | 'run' },
    options?: RequestOptions): Promise<WorkspaceGuiState> {
    return this.request(`/workspaces/runs/${encodeURIComponent(id)}/gui/control`, this.json(body), options);
  }

  async input(id: string, body: WorkspaceGuiInputRequest, options?: RequestOptions): Promise<WorkspaceGuiCommand> {
    const response = await this.exchange(`/workspaces/runs/${encodeURIComponent(id)}/gui/input`, this.json(body), options);
    const receipt: WorkspaceGuiCommand = await response.json();
    const revision = Number(response.headers.get('X-GAIA-Control-Revision'));
    return Number.isSafeInteger(revision) && revision > body.expectedRevision ? { ...receipt, controlRevision: revision } : receipt;
  }

  dragSample(id: string, body: WorkspaceGuiView & { operationId: string; epoch: number; sequence: number;
    x: number; y: number; release: boolean; buttonEdges?: Array<{ x: number; y: number }> }, options?: RequestOptions): Promise<{ accepted: boolean }> {
    return this.request('/workspaces/runs/' + encodeURIComponent(id) + '/gui/input/drag', this.json(body), options);
  }

  result(id: string, body: WorkspaceGuiResultRequest, options?: RequestOptions): Promise<WorkspaceGuiCommand> {
    return this.request(`/workspaces/runs/${encodeURIComponent(id)}/gui/input/result`, this.json(body), options);
  }

  performance(id: string, view: WorkspaceGuiView, options?: RequestOptions): Promise<WorkspaceGuiPerformance> {
    return this.request(`/workspaces/runs/${encodeURIComponent(id)}/gui/performance`, this.json(view), options);
  }

  async video(id: string, body: WorkspaceGuiView, options?: VideoOptions): Promise<ReadableStream<Uint8Array>> {
    const response = await this.videoResponse(id, body, options, false);
    return this.httpsVideo(response, options);
  }

  /** Negotiates the deployment's video provider. Closing a LiveKit lease ends its authorization stream. */
  async openVideo(id: string, body: WorkspaceGuiView, options?: VideoOptions): Promise<WorkspaceDesktopVideo> {
    const response = await this.videoResponse(id, body, options, true);
    if (response.body && desktopMediaType(response) === 'application/vnd.gaia.livekit+ndjson') {
      const lease = await readWorkspaceDesktopLease(response.body, options?.frameRate ?? 12, !!options?.localCursor, options?.signal);
      return { provider: 'livekit', lease };
    }
    return { provider: 'https', stream: await this.httpsVideo(response, options) };
  }

  private async videoResponse(id: string, body: WorkspaceGuiView, options: VideoOptions | undefined, negotiate: boolean): Promise<Response> {
    const response = await this.transport.request(`/workspaces/runs/${encodeURIComponent(id)}/gui/video`, {
      method: 'POST', body: JSON.stringify(body), cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...options?.headers,
        Accept: 'application/vnd.gaia.vp8' + (options?.frameRate && options.frameRate !== 12 ? '; fps=' + options.frameRate : '')
          + (options?.localCursor ? '; cursor=local' : '') + (negotiate ? '; q=1, application/vnd.gaia.livekit+ndjson' : '') },
      signal: options?.signal }, options?.token);
    if (!response.ok) throw await createApiClientError(response, `Desktop video failed: ${response.status}`);
    return response;
  }

  private async httpsVideo(response: Response, options?: VideoOptions): Promise<ReadableStream<Uint8Array>> {
    const parameters = desktopMediaParameters(response.headers.get('Content-Type') ?? '');
    if (!response.body || desktopMediaType(response) !== 'application/vnd.gaia.vp8' || !parameters) {
      await response.body?.cancel();
      throw new Error('Unsupported desktop stream');
    }

    const cursor = parameters.get('cursor');
    if (cursor !== (options?.localCursor ? 'local' : undefined)) {
      await response.body.cancel();
      throw new ApiClientError('Desktop cursor mode unavailable', { code: 'desktop_local_cursor_unavailable' });
    }

    const actualRate = parameters.get('fps') ?? '12';
    if (actualRate !== String(options?.frameRate ?? 12)) {
      await response.body.cancel();
      throw new ApiClientError('Desktop frame rate unavailable', { code: 'desktop_frame_rate_unavailable' });
    }

    return response.body;
  }

  screenshot(id: string, body: WorkspaceGuiView & { operationId: string }, options?: RequestOptions): Promise<{ image: string; mimeType: 'image/png' }> {
    return this.request(`/workspaces/runs/${encodeURIComponent(id)}/gui/screenshot`, this.json(body), options);
  }

  private async request<T>(path: string, init: RequestInit, options?: RequestOptions): Promise<T> {
    const response = await this.exchange(path, init, options);
    return response.json() as Promise<T>;
  }

  private async exchange(path: string, init: RequestInit, options?: RequestOptions): Promise<Response> {
    const response = await this.transport.request(path, { ...init, cache: 'no-store', signal: options?.signal,
      headers: { ...(init.headers as Record<string, string> | undefined), ...options?.headers } }, options?.token);
    if (!response.ok) throw await createApiClientError(response, `Desktop request failed: ${response.status}`);
    return response;
  }

  private json(body: unknown): RequestInit {
    return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  }
}
