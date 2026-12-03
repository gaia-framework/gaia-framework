import OpenAI, { APIConnectionTimeoutError, APIError, APIUserAbortError } from 'openai';

/** Extends the SDK's per-attempt timeout to terminal HTTP error-body reads. */
export class OpenAIClient extends OpenAI {
  private readonly interruptedErrorBodies = new WeakMap<Headers, APIError>();

  override async fetchWithTimeout(
    url: Parameters<OpenAI['fetchWithTimeout']>[0],
    init: RequestInit | undefined,
    milliseconds: number,
    controller: AbortController,
  ): Promise<Response> {
    const deadline = performance.now() + milliseconds;
    const response = await super.fetchWithTimeout(url, init, milliseconds, controller);

    if (!response.ok) {
      const read = response.text.bind(response);

      // The SDK calls text only after choosing not to retry this response. Leave
      // retry-body cancellation, successful parsing and streaming in SDK ownership.
      Object.defineProperty(response, 'text', {
        value: () => this.readErrorBody(response, read, deadline, controller, init?.signal),
      });
    }

    return response;
  }

  protected override makeStatusError(status: number, error: object, message: string | undefined, headers: Headers): APIError {
    const interruption = this.interruptedErrorBodies.get(headers);

    this.interruptedErrorBodies.delete(headers);

    // The SDK catches text() failures before constructing its status error.
    return interruption ?? super.makeStatusError(status, error, message, headers);
  }

  private async readErrorBody(
    response: Response,
    read: () => Promise<string>,
    deadline: number,
    controller: AbortController,
    signal: AbortSignal | null | undefined,
  ): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel: (() => void) | undefined;
    let closed = false;

    const interrupted = new Promise<never>((_, reject) => {
      const interrupt = (error: APIError) => {
        if (closed) return;

        closed = true;
        this.interruptedErrorBodies.set(response.headers, error);
        reject(error);
        controller.abort();
      };

      cancel = () => interrupt(new APIUserAbortError());
      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => interrupt(signal?.aborted ? new APIUserAbortError() : new APIConnectionTimeoutError()), Math.max(0, deadline - performance.now()));

      if (signal?.aborted) cancel();
    });

    try {
      return await Promise.race([Promise.resolve().then(read), interrupted]);
    } finally {
      closed = true;
      clearTimeout(timer);

      if (cancel) signal?.removeEventListener('abort', cancel);
    }
  }
}
