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

/** Observe the original response bytes before the SDK merges continuation usage. */
export function observeGooglePhysicalResponse(
  response: Response,
  settle: (usage: ModelRequestUsage) => Promise<void>,
): Response {
  if (!response.body) return response;

  const capture = new GoogleUsageCapture(response.headers.get('content-type')?.includes('text/event-stream') === true);
  const decoder = new TextDecoder();
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      capture.append(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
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

  constructor(private readonly eventStream: boolean) { }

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
    } catch {
      // Preserve the original bytes and SDK error behavior. Unknown usage keeps
      // its conservative reservation; malformed receipts never imply zero cost.
    }
  }
}
