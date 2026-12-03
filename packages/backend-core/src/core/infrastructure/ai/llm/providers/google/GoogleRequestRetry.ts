import type { HttpOptions } from "@google/genai";

interface RetryDependencies {
  readonly fetch: typeof globalThis.fetch;
  readonly delay: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  readonly now: () => number;
  readonly random: () => number;
}

const MAXIMUM_ATTEMPTS = 3;
const RETRY_WINDOW_MS = 10_000;

/** Only rejected HTTP requests may repeat; accepted response bodies stay outside this boundary. */
export function googleRequestRetryOptions(
  overrides: Partial<RetryDependencies> = {},
): HttpOptions {
  const dependencies: RetryDependencies = {
    fetch: (input, init) => globalThis.fetch(input, init),
    delay: abortableDelay,
    now: Date.now,
    random: Math.random,
    ...overrides,
  };

  return {
    // Keep one retry owner: the SDK must not also retry transport errors.
    retryOptions: { attempts: 1 },
    fetch: (input, init) => fetchUnavailableWithRetry(input, init, dependencies),
  };
}

async function fetchUnavailableWithRetry(
  input: Parameters<typeof globalThis.fetch>[0],
  init: Parameters<typeof globalThis.fetch>[1],
  dependencies: RetryDependencies,
): Promise<Response> {
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const retryDeadline = dependencies.now() + RETRY_WINDOW_MS;
  let previous: Response | undefined;

  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) {
      discardResponse(previous);
      signal.throwIfAborted();
    }
    if (previous && dependencies.now() >= retryDeadline) return previous;
    const response = await startFetch(input, init, previous, dependencies.fetch);
    if (response.status !== 503 || attempt + 1 === MAXIMUM_ATTEMPTS || !canRepeatBody(init?.body)) return response;

    const backoff = 1_000 * (2 ** attempt) * (1 + dependencies.random() * 0.2);
    const delay = Math.max(backoff, retryAfterMilliseconds(response, dependencies.now()));
    if (delay >= retryDeadline - dependencies.now()) return response;

    try {
      await dependencies.delay(delay, signal ?? undefined);
      signal?.throwIfAborted();
    } catch (error) {
      discardResponse(response);
      throw error;
    }
    previous = response;
  }
}

function startFetch(
  input: Parameters<typeof globalThis.fetch>[0],
  init: Parameters<typeof globalThis.fetch>[1],
  previous: Response | undefined,
  transport: typeof globalThis.fetch,
): Promise<Response> {
  try {
    // Admit the request before best-effort teardown can delay it or change the clock.
    const pending = transport(input instanceof Request ? input.clone() : input, init);
    discardResponse(previous);
    return pending;
  } catch (error) {
    discardResponse(previous);
    throw error;
  }
}

function discardResponse(response: Response | undefined): void {
  try {
    void response?.body?.cancel().catch(() => undefined);
  } catch {
    // Cleanup must never replace a provider result or delay cancellation.
  }
}

function canRepeatBody(body: NonNullable<Parameters<typeof globalThis.fetch>[1]>["body"]): boolean {
  // The SDK serializes JSON as a string. Never reuse an arbitrary consumed stream.
  return body === undefined || body === null || typeof body === "string";
}

function retryAfterMilliseconds(response: Response, now: number): number {
  const value = response.headers.get("Retry-After");
  if (!value) return 0;

  const delay = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - now;
  return Number.isNaN(delay) ? 0 : Math.max(0, delay);
}

function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const clear = () => signal?.removeEventListener("abort", abort);
    const timeout = setTimeout(() => { clear(); resolve(); }, milliseconds);
    const abort = () => { clearTimeout(timeout); clear(); reject(signal?.reason); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
