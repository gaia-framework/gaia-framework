import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { MAX_HOSTED_VIDEO_BYTES } from '../../../../../../domain/models/media/VideoUpload.js';
import { createAIExecutionFailure } from '../../../../../../domain/errors/AIExecutionFailure.js';
import type {
  ResponseCreateParamsNonStreaming, ResponseInput, ResponseMediaUserMessage,
  ResponseOutputItem, ResponseUserInputContent, ResponseVideoMetadataCall, ResponseVideoReadCall,
} from 'openai/resources/responses/responses.js';
import type { LLMInputContentItem, Message } from '../../../../../../domain/models/messages/Message.js';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import type { ToolExecutionContext } from '../../../../../../domain/models/tools/ToolExecutionContext.js';
import { OpenAIHostedVideoReview, requiresHostedReview } from './OpenAIHostedVideoReview.js';
import { OpenAIVideoReader, VideoReadError } from './OpenAIVideoReader.js';

import type { OpenAI } from 'openai';
import type { VideoExecutionMode, VideoUnderstandingOptions } from '../../../../../../domain/models/llms/LLMInfo.js';
import type { OpenAIHostedVideoFiles } from './OpenAIHostedVideoFiles.js';

type VideoCall = ResponseVideoMetadataCall | ResponseVideoReadCall;
const MIB = 1024 * 1024;

export function isClientVideoCall(item: ResponseOutputItem): item is VideoCall {
  return (item.type === 'video_read_call' || item.type === 'video_metadata_call') && item.execution === 'client';
}

function videoIds(input: ResponseInput): Set<string> {
  const ids = new Set<string>();

  for (const item of input) {
    if (!('role' in item) || item.role !== 'user' || !Array.isArray(item.content)) continue;

    for (const part of item.content) {
      if (part.type === 'input_video_reference' && part.execution === 'client') ids.add(part.video_id);
    }
  }

  return ids;
}

function audioBytes(url: string): number {
  const comma = url.indexOf(',');
  if (comma < 0 || !/^data:audio\/(?:wav|mpeg|mp4|webm|ogg);base64$/i.test(url.slice(0, comma))) {
    throw new Error('A supported inline audio recording is required.');
  }

  if (comma + 1 === url.length) throw new Error('A nonempty recording is required.');
  if (url.length > 50 * MIB) throw createAIExecutionFailure('media_input_too_large');

  return url.length;
}

function inlineMediaBytes(item: ResponseInput[number]): number {
  let total = 0;
  if ('role' in item && item.role === 'user' && Array.isArray(item.content)) {
    for (const part of item.content) {
      if (part.type === 'input_audio' && part.audio_url) total += audioBytes(part.audio_url);
      if (part.type === 'input_image' && part.image_url?.startsWith('data:')) total += part.image_url.length;
    }
  }

  if (item.type === 'video_read_call_output' && typeof item.output !== 'string') {
    if (item.output.audio) total += audioBytes(item.output.audio.audio_url);
    for (const frame of item.output.frames ?? []) total += frame.image_url.length;
  }

  return total;
}

// The provider measures decoded audio independently. Compressed byte counts
// cannot predict that quota, so map audio_too_large to a non-retryable error.
export function assertInlineMediaLimit(input: ResponseInput): void {
  let total = 0;
  for (const item of input) {
    total += inlineMediaBytes(item);
    if (total >= 512 * MIB) throw createAIExecutionFailure('media_input_too_large');
  }
}

// Called at the transport boundary after any context reduction or approval restoration.
export function withConversationMedia<T extends ResponseCreateParamsNonStreaming>(params: T): T {
  if (params.model !== 'gpt-6.3-astra' || !Array.isArray(params.input)) return params;

  assertInlineMediaLimit(params.input);
  if (!videoIds(params.input).size) return params;

  return {
    ...params,
    tools: [...(params.tools ?? []), { type: 'video_read', execution: 'client' }],
    include: [...new Set([...(params.include ?? []), 'reasoning.encrypted_content' as const])],
  };
}

function videoBytes(url: string | Uint8Array): Uint8Array {
  if (typeof url !== 'string') return url;
  const prefix = 'data:video/mp4;base64,';
  if (!url.startsWith(prefix)) throw new Error('A local MP4 attachment is required.');

  return Buffer.from(url.slice(prefix.length), 'base64');
}

/** Readers and the review selection are local to one run. Canonical input always uses GAIA IDs. */
export class OpenAIConversationMedia {
  private hostedReview?: OpenAIHostedVideoReview;
  private directory?: string;
  private readonly readers = new Map<string, OpenAIVideoReader>();

  private selection?: { id: string; range?: [number, number]; samples: ResponseUserInputContent[] };

  constructor(
    private readonly userId: string,
    private readonly media?: ContentMediaService,
    readonly execution: VideoExecutionMode = 'client',
    private readonly hostedFileExpirySeconds = 3600,
    private readonly maxHostedBytes?: number,
    private readonly fastMode = false,
  ) {}

  attach(messages: readonly Message<LLMInputContentItem>[], mapped: ResponseInput): void {
    // Capture the actual user turn before tool corrections and approval continuations add synthetic messages.
    if (this.execution === 'server') this.hostedReview = new OpenAIHostedVideoReview(mapped);

    const current = [...messages].reverse().find(message => message.role === 'user');
    const hostedLimit = Math.min(this.maxHostedBytes ?? MAX_HOSTED_VIDEO_BYTES, MAX_HOSTED_VIDEO_BYTES);

    messages.forEach((message, index) => {
      if (message.role !== 'user') return;
      const parts: ResponseUserInputContent[] = [];

      for (const item of message.content) {
        if (item.type === 'audio') {
          if (typeof item.url !== 'string') throw new Error('Audio requires a typed data URL.');
          audioBytes(item.url);
          parts.push({ type: 'input_audio', audio_url: item.url });
        } else if (item.type === 'video') {
          if (this.execution === 'server' && 'sourceBytes' in item && (item.sourceBytes ?? 0) > hostedLimit) {
            if (message === current) throw createAIExecutionFailure('media_input_too_large');
            parts.push({ type: 'input_text', text: '[Earlier video exceeds the hosted file limit. Use prior findings.]' });
            continue;
          }
          const source = item.url === undefined ? undefined : videoBytes(item.url);
          const id = item.mediaId ?? (source && createHash('sha256').update(source).digest('hex'));
          if (!id) throw new Error('Missing video reference.');
          if (source) this.readers.set(id, new OpenAIVideoReader(source));
          parts.push({ type: 'input_video_reference', execution: 'client', video_id: id });
        }
      }

      if (!parts.length) return;
      const user = mapped[index];
      if (!user || !('role' in user) || user.role !== 'user' || !Array.isArray(user.content)) {
        throw new Error('Unable to match media to its user message.');
      }

      mapped[index] = { type: 'message', role: 'user', content: [...user.content, ...parts] } satisfies ResponseMediaUserMessage;
    });
  }

  async prepareReview(input: ResponseInput, options?: VideoUnderstandingOptions, signal?: AbortSignal): Promise<void> {
    if (!options?.review || options.review === 'auto') return;
    const user = [...input].reverse().find(item => videoIds([item]).size > 0);
    const ids = user && videoIds([user]);
    if (ids?.size !== 1) throw new Error('Attach exactly one video for review.');

    const [id] = ids;
    let reader = await this.reader(id, signal ?? undefined);
    let range: [number, number] | undefined;
    if (options.review === 'range') {
      if (options.startSeconds === undefined || options.endSeconds === undefined) throw new Error('Missing time range.');
      range = [options.startSeconds, options.endSeconds];
      reader = await reader.clip(...range, signal);
      this.readers.set(id, reader);
    }

    const { frames, duration } = await reader.overview(!!range, signal);
    const offset = range?.[0] ?? 0;
    const scope = range
      ? 'Review only ' + offset + '–' + range[1] + 's. The attached clip starts at original time ' + offset + 's.'
      : 'Review the full ' + duration + 's video from start to finish.';
    const samples: ResponseUserInputContent[] = [{
      type: 'input_text',
      text: scope + ' These samples use original timestamps. Inspect additional frames and audio as needed. '
        + 'Report times on the original timeline. Be clear about sampling and uncertainty.',
    }];

    for (const frame of frames) {
      samples.push(
        { type: 'input_text', text: (offset + frame.timestamp_seconds).toFixed(3) + ' s' },
        { type: 'input_image', image_url: frame.image_url, detail: 'low' },
      );
    }
    this.selection = { id, range, samples };
  }

  async prepareRequest<T extends ResponseCreateParamsNonStreaming>(
    params: T, client: OpenAI, files: OpenAIHostedVideoFiles, signal?: AbortSignal | null,
    context?: ToolExecutionContext,
  ): Promise<T> {
    const base = this.fastMode ? { ...params, service_tier: 'fast' as const } : params;
    const request = withConversationMedia(base);
    if (!Array.isArray(request.input) || !videoIds(request.input).size) return request;

    const hosted = new Map<string, string>();
    if (this.execution === 'server') {
      for (const id of videoIds(request.input)) {
        const [item] = await this.media?.resolveContentMedia(
          [{ type: 'video', mediaId: id }], 'model_input', this.userId, 'defer',
        ) ?? [];
        if (item?.type !== 'video' || item.mediaId !== id) throw new Error('The original video is no longer available.');
        hosted.set(id, await files.resolve({
          client, userId: this.userId, mediaId: id, seconds: this.hostedFileExpirySeconds,
          range: this.selection?.id === id ? this.selection.range : undefined,
          maxBytes: this.maxHostedBytes,
          load: async abort => (await this.reader(id, abort)).bytes(abort),
        }, signal));
      }
    }

    const input = this.projectReview(request.input, hosted);
    assertInlineMediaLimit(input);

    if (hosted.size && requiresHostedReview(base.tools)) {
      this.hostedReview ??= new OpenAIHostedVideoReview(request.input);
      const reviewed = await this.hostedReview.prepare(client, {
        input: request.input, files: hosted, selection: this.selection, fast: this.fastMode,
        maxOutputTokens: base.max_output_tokens, signal, context,
      });
      return { ...base, input: reviewed };
    }

    return {
      ...request, input,
      tools: request.tools?.map(tool => tool.type === 'video_read' ? { ...tool, execution: this.execution } : tool),
    };
  }

  /** Add timeline samples only to the count and transport copies, never to durable history. */
  projectReview(items: ResponseInput, hosted: ReadonlyMap<string, string> = new Map()): ResponseInput {
    if (!this.selection && !hosted.size) return items;
    const selection = this.selection;
    const target = selection && [...items].reverse().find(item => videoIds([item]).has(selection.id));
    return items.map(item => {
      if (!('role' in item) || item.role !== 'user' || !Array.isArray(item.content) || !videoIds([item]).size) return item;
      const content = item.content.map((part): ResponseUserInputContent => {
        if (part.type !== 'input_video_reference' || part.execution !== 'client') return part;
        const fileId = hosted.get(part.video_id);
        return fileId ? { type: part.type, execution: 'server', file_id: fileId } : part;
      });
      if (item === target && selection) {
        content.push(...selection.samples);
      }
      return { type: 'message', role: 'user', content } satisfies ResponseMediaUserMessage;
    });
  }

  async dispose() {
    if (this.directory) await rm(this.directory, { force: true, recursive: true, maxRetries: 3 });
    this.readers.clear();
  }

  private async reader(id: string, signal?: AbortSignal): Promise<OpenAIVideoReader> {
    const cached = this.readers.get(id);
    if (cached) return cached;

    if (this.media?.stageChatMedia) {
      this.directory ??= await mkdtemp(join(tmpdir(), 'gaia-video-source-'));
      const path = join(this.directory, String(this.readers.size) + '.mp4');
      await this.media.stageChatMedia(id, this.userId, 'video', path, signal,
        this.execution === 'server' ? this.maxHostedBytes : undefined);
      const reader = new OpenAIVideoReader(path);
      this.readers.set(id, reader);
      return reader;
    }

    if (this.media?.readChatVideo) {
      const load = this.media.readChatVideo.bind(this.media);
      const reader = new OpenAIVideoReader(signal => load(id, this.userId, signal));
      this.readers.set(id, reader);
      return reader;
    }

    // A resumed approval may have restored the reference from authenticated context.
    const [item] = await this.media?.resolveContentMedia([{ type: 'video', mediaId: id }], 'model_input', this.userId) ?? [];
    if (item?.type !== 'video' || !item.url) throw new Error('The original video is no longer available.');

    const reader = new OpenAIVideoReader(videoBytes(item.url));
    this.readers.set(id, reader);
    return reader;
  }

  async fulfill(output: readonly ResponseOutputItem[], input: ResponseInput, signal?: AbortSignal | null): Promise<ResponseInput> {
    const allowed = videoIds(input);
    const results: ResponseInput = [];

    for (const call of output.filter(isClientVideoCall)) {
      signal?.throwIfAborted();
      if (!call.video_id || call.file_id || !allowed.has(call.video_id)) throw new Error('Unknown video reference.');

      const reader = await this.reader(call.video_id, signal ?? undefined);
      const identity = { call_id: call.call_id, execution: 'client' as const };
      if (call.type === 'video_metadata_call') {
        results.push({ type: 'video_metadata_call_output', ...identity, output: await reader.metadata(signal ?? undefined) });
      } else {
        if (call.status !== 'completed') throw new Error('Incomplete video read request.');
        const media = await reader.read(call, signal ?? undefined).catch(error => {
          signal?.throwIfAborted();
          if (error instanceof VideoReadError) return error.message;
          throw error;
        });
        results.push({ type: 'video_read_call_output', ...identity, status: 'completed', output: media });
        assertInlineMediaLimit([...input, ...results]);
      }
    }

    return results;
  }
}
