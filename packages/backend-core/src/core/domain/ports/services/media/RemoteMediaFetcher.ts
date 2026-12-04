export interface RemoteMediaFetchOptions {
  readonly defaultMimeType: string;
  readonly maximumBytes: number;
  readonly timeoutMs: number;
  readonly abortSignal?: AbortSignal;
}

export interface RemoteMediaFetchResult {
  readonly buffer: Buffer;
  readonly mimeType: string;
}

export interface RemoteMediaFetcher {
  fetch(url: string, options: RemoteMediaFetchOptions): Promise<RemoteMediaFetchResult>;
}
