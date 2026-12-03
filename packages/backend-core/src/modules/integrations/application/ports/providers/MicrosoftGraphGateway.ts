export interface MicrosoftGraphGateway {
  request(
    token: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<Record<string, unknown>>;
  listAll(token: string, path: string, signal?: AbortSignal, onIncompletePage?: () => void): Promise<Record<string, unknown>[]>;
  download(token: string, path: string, signal?: AbortSignal): Promise<Buffer>;
}
