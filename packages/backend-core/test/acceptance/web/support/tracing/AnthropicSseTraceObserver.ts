/** Acceptance-only diagnostic observer. It never changes or returns transport bytes. */
export const ANTHROPIC_SSE_TRACE_LIMITS = Object.freeze({ frameBytes: 65_536, outputBytes: 200_000, blocks: 256, events: 50_000 });

type Settlement = 'eof' | 'cancel' | 'error';
type Failure = 'stream_eof' | 'stream_cancelled' | 'stream_error' | 'malformed_event' | 'trace_limit' | 'provider_error_event';
interface VisibleText { type: 'text'; text: string }
interface VisibleTool { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
export interface AnthropicTraceResponse {
  id: string;
  model: string;
  content: (VisibleText | VisibleTool)[];
  stop_reason: string;
  stop_sequence: string | null;
  usage: Record<string, number>;
  _diagnostic: { transport: 'anthropic_sse'; transportComplete: true; thinkingAndSignaturesOmitted: true };
}
export type AnthropicSseTraceResult = { kind: 'completed'; response: AnthropicTraceResponse }
  | { kind: 'incomplete'; diagnostic: { transport: 'anthropic_sse'; transportComplete: false;
    thinkingAndSignaturesOmitted: true; reason: Failure } };

interface Block {
  closed: boolean;
  visible?: VisibleText | VisibleTool;
  partial: string;
}
interface EventObject { [key: string]: unknown }
const encoder = new TextEncoder();
const usageKeys = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'] as const;
const stopReasons = new Set(['end_turn', 'max_tokens', 'stop_sequence', 'tool_use', 'pause_turn', 'refusal', 'model_context_window_exceeded']);

export function createAnthropicSseTraceObserver(onResult: (result: AnthropicSseTraceResult) => void | Promise<void>) {
  return new AnthropicSseTraceObserver(onResult);
}

class AnthropicSseTraceObserver {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private line = '';
  private data: string[] = [];
  private event = '';
  private skipLf = false;
  private frameBytes = 0;
  private payloadBytes = 0;
  private eventCount = 0;
  private started = false;
  private settled = false;
  private id = '';
  private model = '';
  private stopReason: string | null = null;
  private stopSequence: string | null = null;
  private usage: Record<string, number> = {};
  private readonly blocks = new Map<number, Block>();
  private readonly onResult: (result: AnthropicSseTraceResult) => void | Promise<void>;

  constructor(onResult: (result: AnthropicSseTraceResult) => void | Promise<void>) {
    this.onResult = onResult;
  }

  observe(chunk: Uint8Array): void {
    if (this.settled) return;

    try {
      for (let offset = 0; offset < chunk.byteLength && !this.settled; offset += 8192) {
        this.consume(this.decoder.decode(chunk.subarray(offset, offset + 8192), { stream: true }));
      }
    }
    catch { this.incomplete('malformed_event'); }
  }

  settle(reason: Settlement): void {
    if (this.settled) return;

    try {
      if (reason === 'eof') this.consume(this.decoder.decode());

      const failure: Record<Settlement, Failure> = { eof: 'stream_eof', cancel: 'stream_cancelled', error: 'stream_error' };

      if (!this.settled) this.incomplete(failure[reason]);
    } catch { this.incomplete('malformed_event'); }
  }

  private consume(text: string): void {
    let start = 0;

    for (const match of text.matchAll(/[\r\n]/gu)) {
      if (this.settled) return;

      const at = match.index!;

      this.appendLine(text.slice(start, at));
      start = at + 1;

      if (this.skipLf && match[0] === '\n') {
        this.skipLf = false;
        continue;
      }

      this.skipLf = match[0] === '\r';
      this.frameBytes += 1;
      this.checkFrameBound();
      this.consumeLine();
    }

    if (!this.settled) this.appendLine(text.slice(start));
  }

  private appendLine(value: string): void {
    if (value) this.skipLf = false;

    this.frameBytes += encoder.encode(value).byteLength;
    this.checkFrameBound();
    this.line += value;
  }

  private checkFrameBound(): void {
    if (this.frameBytes > ANTHROPIC_SSE_TRACE_LIMITS.frameBytes) {
      this.incomplete('trace_limit');

      throw new Error('Trace bound');
    }
  }

  private consumeLine(): void {
    const line = this.line;

    this.line = '';

    if (!line) {
      this.dispatchFrame();

      return;
    }

    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);

    if (value.startsWith(' ')) value = value.slice(1);

    if (field === 'data') this.data.push(value);

    if (field === 'event') this.event = value;
  }

  private dispatchFrame(): void {
    const data = this.data.join('\n');
    const event = this.event;

    this.data = [];
    this.event = '';
    this.frameBytes = 0;

    if (!data || this.settled) return;

    if (++this.eventCount > ANTHROPIC_SSE_TRACE_LIMITS.events) {
      this.incomplete('trace_limit');

      return;
    }

    const value = object(JSON.parse(data));

    if (!value || typeof value.type !== 'string' || (event && event !== value.type)) throw new Error('Malformed event');

    this.acceptEvent(value);
  }

  private acceptEvent(value: EventObject): void {
    if (value.type === 'ping') return;

    if (value.type === 'error') {
      this.incomplete('provider_error_event');

      return;
    }

    if (value.type === 'message_start') {
      this.startMessage(value);

      return;
    }

    if (!this.started) throw new Error('Missing message start');

    switch (value.type) {
      case 'content_block_start': this.startBlock(value); break;
      case 'content_block_delta': this.appendBlock(value); break;
      case 'content_block_stop': this.stopBlock(value); break;
      case 'message_delta': this.messageDelta(value); break;
      case 'message_stop': this.complete(); break;
      default: break; // Unknown future events convey no diagnostic authority.
    }
  }

  private startMessage(value: EventObject): void {
    if (this.started) throw new Error('Duplicate message start');

    const message = object(value.message);

    if (!message || !boundedString(message.id, 500) || !boundedString(message.model, 200)) throw new Error('Invalid message identity');

    if (message.content !== undefined && (!Array.isArray(message.content) || message.content.length)) throw new Error('Unexpected initial content');

    this.started = true;
    this.id = message.id;
    this.model = message.model;
    this.copyUsage(message.usage);
  }

  private startBlock(value: EventObject): void {
    const index = blockIndex(value.index);

    if (this.blocks.has(index)) throw new Error('Duplicate block');

    if (this.blocks.size >= ANTHROPIC_SSE_TRACE_LIMITS.blocks) {
      this.incomplete('trace_limit');

      return;
    }

    const content = object(value.content_block);

    if (!content || typeof content.type !== 'string') throw new Error('Invalid block');

    // Thinking/redacted/unknown blocks retain no field values, only bounded index/closure state.
    this.blocks.set(index, { closed: false, visible: this.visibleBlock(content), partial: '' });
  }

  private visibleBlock(content: EventObject): Block['visible'] {
    if (content.type === 'text') {
      if (typeof content.text !== 'string') throw new Error('Invalid visible text');

      this.reservePayload(content.text);

      return { type: 'text', text: content.text };
    }

    if (content.type === 'tool_use') {
      if (!boundedString(content.id, 500) || !boundedString(content.name, 200) || !object(content.input)) throw new Error('Invalid tool block');

      const visible: VisibleTool = { type: 'tool_use', id: content.id, name: content.name, input: content.input as Record<string, unknown> };

      this.reservePayload(JSON.stringify(visible));

      return visible;
    }
  }

  private appendBlock(value: EventObject): void {
    const delta = object(value.delta);

    if (!delta) throw new Error('Invalid delta');

    if (delta.type !== 'text_delta' && delta.type !== 'input_json_delta') return;

    const block = this.requireBlock(value.index);

    if (delta.type === 'text_delta') this.appendText(block, delta.text);
    else this.appendToolInput(block, delta.partial_json);
  }

  private appendText(block: Block, text: unknown): void {
    if (block.visible?.type !== 'text' || typeof text !== 'string') throw new Error('Invalid text delta');

    this.reservePayload(text);
    block.visible.text += text;
  }

  private appendToolInput(block: Block, partial: unknown): void {
    if (block.visible?.type !== 'tool_use' || typeof partial !== 'string') throw new Error('Invalid tool delta');

    this.reservePayload(partial);
    block.partial += partial;
  }

  private stopBlock(value: EventObject): void {
    const block = this.requireBlock(value.index);

    if (block.visible?.type === 'tool_use' && block.partial) {
      if (Object.keys(block.visible.input).length) throw new Error('Ambiguous initial tool input');

      const input = object(JSON.parse(block.partial));

      if (!input) throw new Error('Tool input is not an object');

      block.visible.input = input;
      block.partial = '';
    }

    block.closed = true;
  }

  private requireBlock(value: unknown): Block {
    const block = this.blocks.get(blockIndex(value));

    if (!block || block.closed) throw new Error('Unknown or closed block');

    return block;
  }

  private reservePayload(value: string): void {
    this.payloadBytes += encoder.encode(JSON.stringify(value)).byteLength - 2;

    if (this.payloadBytes > ANTHROPIC_SSE_TRACE_LIMITS.outputBytes) {
      this.incomplete('trace_limit');

      throw new Error('Trace bound');
    }
  }

  private messageDelta(value: EventObject): void {
    const delta = object(value.delta);

    if (!delta) throw new Error('Invalid message delta');

    if (delta.stop_reason !== undefined) {
      if (typeof delta.stop_reason !== 'string' || !stopReasons.has(delta.stop_reason)) throw new Error('Unknown stop reason');

      this.stopReason = delta.stop_reason;
    }

    if (delta.stop_sequence !== undefined) {
      if (delta.stop_sequence !== null && !boundedString(delta.stop_sequence, 500)) throw new Error('Invalid stop sequence');

      this.stopSequence = delta.stop_sequence as string | null;
    }

    this.copyUsage(value.usage);
  }

  private copyUsage(value: unknown): void {
    if (value === undefined) return;

    const usage = object(value);

    if (!usage) throw new Error('Invalid usage');

    for (const key of usageKeys) {
      if (usage[key] === undefined) continue;

      if (!Number.isSafeInteger(usage[key]) || Number(usage[key]) < 0) throw new Error('Invalid usage counter');

      this.usage[key] = usage[key] as number;
    }
  }

  private complete(): void {
    if (!this.stopReason || [...this.blocks.values()].some(block => !block.closed)) throw new Error('Missing terminal state');

    const response: AnthropicTraceResponse = { id: this.id, model: this.model,
      content: [...this.blocks.entries()].sort(([left], [right]) => left - right).flatMap(([, block]) => block.visible ? [block.visible] : []),
      stop_reason: this.stopReason, stop_sequence: this.stopSequence, usage: { ...this.usage },
      _diagnostic: { transport: 'anthropic_sse', transportComplete: true, thinkingAndSignaturesOmitted: true } };

    if (encoder.encode(JSON.stringify(response)).byteLength > ANTHROPIC_SSE_TRACE_LIMITS.outputBytes) {
      this.incomplete('trace_limit');

      return;
    }

    this.emit({ kind: 'completed', response });
  }

  private incomplete(reason: Failure): void {
    this.emit({ kind: 'incomplete', diagnostic: { transport: 'anthropic_sse', transportComplete: false,
        thinkingAndSignaturesOmitted: true, reason } });
  }

  private emit(result: AnthropicSseTraceResult): void {
    if (this.settled) return;

    this.settled = true;
    this.line = '';
    this.data = [];
    this.blocks.clear();

    try { void Promise.resolve(this.onResult(result)).catch(() => {}); } catch { /* Diagnostics never change transport outcomes. */ }
  }
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function boundedString(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= maximum;
}

function blockIndex(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > 65_535) throw new Error('Invalid block index');

  return value as number;
}
