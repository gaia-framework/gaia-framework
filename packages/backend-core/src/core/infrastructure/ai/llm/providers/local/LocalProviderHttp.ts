import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";

export interface LocalProviderHttpOptions {
  readonly provider: string;
  readonly baseUrl: string;
  readonly apiToken?: string;
  readonly requestTimeoutMs: number;
  readonly maximumRetries: number;
}

export interface LocalProviderHttpResponse {
  readonly response: Response;
  readonly signal: AbortSignal;
  dispose(): void;
}

export class LocalProviderHttp {
  constructor(
    private readonly options: LocalProviderHttpOptions,
    private readonly loggerService: LoggerService,
  ) {}

  async request(
    path: string,
    body: unknown,
    abortSignal?: AbortSignal | null,
    maximumRetries = this.options.maximumRetries,
  ): Promise<LocalProviderHttpResponse> {
    const startedAt = Date.now();
    const scope = createAbortScope(abortSignal, this.options.requestTimeoutMs);

    try {
      for (let attempt = 0; attempt <= maximumRetries; attempt += 1) {
        try {
          const response = await fetch(`${this.options.baseUrl}${path}`, {
            method: "POST",
            headers: this.createHeaders(),
            body: JSON.stringify(body),
            signal: scope.signal,
          });

          if (!isTransientStatus(response.status) || attempt === maximumRetries) {
            if (!response.ok) {
              await cancelResponseBody(response);

              throw new LocalProviderHttpError(response.status);
            }

            return {
              response,
              signal: scope.signal,
              dispose: scope.dispose,
            };
          }

          await cancelResponseBody(response);
        } catch (error) {
          if (scope.signal.aborted) throw abortReason(scope.signal);

          if (!isTransientTransportError(error) || attempt === maximumRetries) {
            throw error;
          }
        }

        await waitForRetry(attempt, scope.signal);
      }

      throw new Error("Local provider retry loop exited unexpectedly");
    } catch (error) {
      scope.dispose();
      const category = categorizeLocalProviderError(error);

      this.loggerService.warn(
        `${this.options.provider} local inference failed`
        + ` category=${category} durationMs=${Date.now() - startedAt}`,
      );

      throw sanitizeLocalProviderError(this.options.provider, error, category);
    }
  }

  logSuccess(
    operation: string,
    startedAt: number,
    inputTokens?: number,
    outputTokens?: number,
  ): void {
    this.loggerService.debug(
      `${this.options.provider} local ${operation} completed`
      + ` durationMs=${Date.now() - startedAt}`
      + ` inputTokens=${inputTokens ?? "unknown"}`
      + ` outputTokens=${outputTokens ?? "unknown"}`,
    );
  }

  private createHeaders(): Headers {
    const headers = new Headers({
      Accept: "application/json",
      "Content-Type": "application/json",
    });
    if (this.options.apiToken) {
      headers.set("Authorization", `Bearer ${this.options.apiToken}`);
    }
    return headers;
  }
}

async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Response cleanup is best-effort and must not replace the original HTTP failure.
  }
}

class LocalProviderHttpError extends Error {
  constructor(readonly status: number) {
    super(`Local provider HTTP ${status}`);
    this.name = "LocalProviderHttpError";
  }
}

function createAbortScope(
  externalSignal: AbortSignal | null | undefined,
  timeoutMs: number,
): {
  readonly signal: AbortSignal;
  dispose(): void;
} {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new DOMException("Request timed out", "TimeoutError")),
    timeoutMs,
  );
  const abortFromExternal = () => controller.abort(
    normalizeExternalAbortReason(externalSignal?.reason),
  );
  externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
  if (externalSignal?.aborted) abortFromExternal();
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timeout);
      externalSignal?.removeEventListener("abort", abortFromExternal);
    },
  };
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function isTransientTransportError(error: unknown): boolean {
  return error instanceof TypeError;
}

function waitForRetry(attempt: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener("abort", abort);
      resolve();
    };
    const timeout = setTimeout(finish, 200 * (2 ** attempt));
    const abort = () => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

function abortReason(signal: AbortSignal): Error {
  if (
    signal.reason instanceof Error
    && (signal.reason.name === "AbortError" || signal.reason.name === "TimeoutError")
  ) {
    return signal.reason;
  }
  return new DOMException("Request aborted", "AbortError");
}

function normalizeExternalAbortReason(reason: unknown): Error {
  if (
    reason instanceof Error
    && (reason.name === "AbortError" || reason.name === "TimeoutError")
  ) {
    return reason;
  }
  return new DOMException(
    reason instanceof Error ? reason.message : "Request aborted",
    "AbortError",
  );
}

export class LocalProviderRequestError extends Error {
  constructor(
    readonly provider: string,
    readonly category: string,
    options?: { cause?: unknown },
  ) {
    super(`${provider} local model request failed (${category})`, options);
    this.name = "LocalProviderRequestError";
  }
}

function sanitizeLocalProviderError(
  provider: string,
  error: unknown,
  category: string,
): Error {
  if (
    error instanceof Error
    && (error.name === "AbortError" || error.name === "TimeoutError")
  ) {
    return error;
  }
  return new LocalProviderRequestError(provider, category, { cause: error });
}

function categorizeLocalProviderError(error: unknown): string {
  if (error instanceof LocalProviderHttpError) {
    if (error.status === 429) return "rate_limited";
    if (error.status >= 500) return "provider_unavailable";
    return "request_rejected";
  }
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  if (error instanceof Error && error.name === "AbortError") return "cancelled";
  if (error instanceof TypeError) return "transport";
  return "invalid_response";
}
