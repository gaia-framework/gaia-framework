import type { GenerateContentResponse } from '@google/genai';
import { startInference, type InferenceResult, type InferenceTelemetry } from '../../../../services/telemetry/InferenceTelemetry.js';
import { googleResult, observeGoogleChunk } from './GoogleInference.js';
import type { ModelRequestUsage } from '../../../../../domain/models/runs/ModelRequestUsage.js';
import { googleUsage } from '../../../../services/chat/ProviderRequestUsage.js';

const physicallyAccounted = new WeakSet<object>();

/** SDK continuation totals must not settle a receipt already handled per HTTP hop. */
export function markGooglePhysicalUsage<T extends object>(response: T): T {
  physicallyAccounted.add(response);

  return response;
}

export function hasGooglePhysicalUsage(response: object): boolean {
  return physicallyAccounted.has(response);
}

export async function fetchGoogleGeneration(
  model: string, streaming: boolean, input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1],
  settle: (usage: ModelRequestUsage) => Promise<void>,
) {
  const attempt = startInference(model, 'generate_content', streaming);
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);

  try {
    const send = () => globalThis.fetch(input, init);
    const response = await (attempt ? attempt.run(send) : send());

    if (!response.ok || !response.body) attempt?.fail({ status: response.status }, signal);

    return observeGooglePhysicalResponse(response, settle, attempt, signal);
  } catch (error) {
    attempt?.fail(error, signal);
    throw error;
  }
}

/** Observe the original response bytes before the SDK merges continuation usage. */
export function observeGooglePhysicalResponse(
  response: Response,
  settle: (usage: ModelRequestUsage) => Promise<void>,
  attempt?: InferenceTelemetry,
  signal?: AbortSignal | null,
): Response {
  if (!response.body) return response;

  const capture = new GoogleUsageCapture(response.headers.get('content-type')?.includes('text/event-stream') === true, attempt);
  const decoder = new TextDecoder();
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      capture.append(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
    },
    cancel(reason) {
      capture.interrupt(reason, signal);
    },
    async flush() {
      capture.append(decoder.decode());
      await settle(googleUsage(capture.finish()));
    },
  }));

  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

class GoogleUsageCapture {
  private pending = '';
  private eventData: string[] = [];
  private usage: unknown;

  private readonly result: InferenceResult = {};

  constructor(private readonly eventStream: boolean, private readonly attempt?: InferenceTelemetry) { }

  interrupt(reason: unknown, signal?: AbortSignal | null): void {
    // Preserve telemetry from complete frames. Only a flushed response can settle the reservation.
    if (reason) this.attempt?.fail(reason, signal, this.result.usage);
    else this.attempt?.finish({ outcome: 'cancelled', usage: this.result.usage });
  }

  append(text: string): void {
    this.pending += text;

    if (!this.eventStream) return;

    let boundary: RegExpExecArray | null;

    while ((boundary = /\r\n|\n|\r(?!$)/.exec(this.pending))) {
      this.line(this.pending.slice(0, boundary.index));
      this.pending = this.pending.slice(boundary.index + boundary[0].length);
    }
  }

  finish(): unknown {
    if (this.eventStream) {
      this.line(this.pending.replace(/\r$/, ''));
      this.event();
    } else {
      this.capture(this.pending);
    }

    this.attempt?.finish({ ...this.result, outcome: this.result.outcome ?? 'incomplete' });

    return this.usage;
  }

  private line(line: string): void {
    if (line === '') this.event();
    else if (line.startsWith('data:')) this.eventData.push(line.slice(5).replace(/^ /, ''));
  }

  private event(): void {
    if (this.eventData.length) this.capture(this.eventData.join('\n'));

    this.eventData = [];
  }

  private capture(json: string): void {
    try {
      const value: unknown = JSON.parse(json);

      if (value && typeof value === 'object' && 'usageMetadata' in value) {
        // Stream usage snapshots are cumulative within one hop. Keep the last
        // snapshot, rather than summing repeated frames or merged SDK totals.
        this.usage = value.usageMetadata;
      }

      if (this.attempt && value && typeof value === 'object') {
        if (this.eventStream) observeGoogleChunk(value as GenerateContentResponse, this.result, this.attempt);
        else this.attempt.finish(googleResult(value as GenerateContentResponse));
      }
    } catch {
      // Preserve the original bytes and SDK error behavior. Unknown usage keeps
      // its conservative reservation; malformed receipts never imply zero cost.
    }
  }
}
