/** The room credentials authorize only this viewer on its negotiated desktop stream. */
export interface WorkspaceDesktopLiveKitGrant {
  type: 'session';
  url: string;
  token: string;
  room: string;
  identity: string;
  publisherIdentity: string;
  trackName: 'desktop';
  frameRate: 12 | 30 | 60;
  localCursor: boolean;
}

export interface WorkspaceDesktopLiveKitLease {
  grant: WorkspaceDesktopLiveKitGrant;
  /** Aborts on owner cancellation, EOF, malformed messages, or missing fresh authorization. */
  signal: AbortSignal;
  close(): void;
}

const maxLineBytes = 16 * 1024;
const heartbeatTimeoutMs = 4500;

function parseRecord(line: string): unknown {
  try { return JSON.parse(line); }
  catch { throw new Error('Invalid desktop control record'); }
}

async function* readLines(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '', bytes = 0;
  while (!signal.aborted) {
    const { value, done } = await reader.read();
    if (done) break;
    for (let offset = 0; offset < value.length;) {
      const newline = value.indexOf(10, offset);
      const end = newline === -1 ? value.length : newline;
      bytes += end - offset;
      if (bytes > maxLineBytes) throw new Error('Invalid desktop control record');
      pending += decoder.decode(value.subarray(offset, end), { stream: newline === -1 });
      if (newline !== -1) {
        signal.throwIfAborted();
        yield parseRecord(pending);
        pending = '';
        bytes = 0;
      }
      offset = end + 1;
    }
  }
}

function validSession(value: unknown): value is WorkspaceDesktopLiveKitGrant {
  if (!value || typeof value !== 'object') return false;
  const grant = value as Partial<WorkspaceDesktopLiveKitGrant>;
  const nonempty = (field: unknown) => typeof field === 'string' && field.trim().length > 0;
  if (grant.type !== 'session' || grant.trackName !== 'desktop' || typeof grant.url !== 'string'
    || (grant.frameRate !== 12 && grant.frameRate !== 30 && grant.frameRate !== 60) || typeof grant.localCursor !== 'boolean'
    || ![grant.token, grant.room, grant.identity, grant.publisherIdentity].every(nonempty)
    || grant.identity === grant.publisherIdentity) return false;
  let url: URL;
  try { url = new URL(grant.url); } catch { return false; }

  return !url.username && !url.password && !url.hash && !url.search && (url.protocol === 'wss:'
    || (url.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)));
}

export async function readWorkspaceDesktopLease(stream: ReadableStream<Uint8Array>, frameRate: number,
  localCursor: boolean, signal?: AbortSignal): Promise<WorkspaceDesktopLiveKitLease> {
  const reader = stream.getReader(), lifetime = new AbortController();
  const close = () => lifetime.abort();
  let timer = setTimeout(close, 12000);
  lifetime.signal.addEventListener('abort', () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', close);
    void reader.cancel().catch(() => { });
  }, { once: true });
  signal?.addEventListener('abort', close, { once: true });
  if (signal?.aborted) close();
  const records = readLines(reader, lifetime.signal);
  try {
    const { value } = await records.next();
    lifetime.signal.throwIfAborted();
    if (!validSession(value) || value.frameRate !== frameRate || value.localCursor !== localCursor)
      throw new Error('Invalid desktop viewing grant');
    const renew = () => {
      clearTimeout(timer);
      timer = setTimeout(close, heartbeatTimeoutMs);
    };
    renew();
    void (async () => {
      try {
        for await (const record of records) {
          if (!record || typeof record !== 'object' || !('type' in record) || record.type !== 'heartbeat') break;
          renew();
        }
      } catch { /* A malformed or interrupted control stream ends authorization. */ }
      finally {
        close();
        reader.releaseLock();
      }
    })();
    return { grant: value, signal: lifetime.signal, close };
  } catch (error) {
    close();
    reader.releaseLock();
    throw error;
  }
}
