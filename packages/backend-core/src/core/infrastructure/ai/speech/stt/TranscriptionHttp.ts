import { SpeechRecognitionError } from "../../../../domain/errors/SpeechRecognitionError.js";
import { TranscriptionResult } from "../../../../domain/models/speech/Transcription.js";
import { SpeechRecognitionOptions } from "../../../../domain/ports/speech/SpeechToTextProvider.js";

export function transcriptionFailure(status = 503): SpeechRecognitionError {
  const category = status === 401 || status === 403 ? "authentication" : status === 429 ? "rate_limit" : status < 500 ? "rejection" : "provider_unavailable";
  return new SpeechRecognitionError({ code: `speech_provider_${category}`, category, message: `The transcription provider rejected or could not complete the request (${status}).`, retryable: status === 429 || status >= 500, statusCode: status >= 500 ? 502 : status });
}

export function normalizeTranscriptionFailure(error: unknown, signal?: AbortSignal | null): SpeechRecognitionError {
  if (error instanceof SpeechRecognitionError) return error;
  if (!signal?.aborted && error && typeof error === 'object') {
    const status = 'status' in error ? error.status : 'statusCode' in error ? error.statusCode : undefined;
    if (typeof status === 'number' && status >= 400 && status <= 599) return transcriptionFailure(status);
  }
  const aborted = signal?.aborted ?? false;
  const timeout = aborted && signal?.reason?.name === "TimeoutError";
  return new SpeechRecognitionError({ code: timeout ? "speech_recognition_timeout" : aborted ? "speech_recognition_cancelled" : "speech_provider_transport_error", category: timeout ? "timeout" : aborted ? "cancelled" : "transport", message: timeout ? "Transcription timed out." : aborted ? "Transcription was cancelled." : "The transcription provider connection failed.", retryable: !aborted || timeout, statusCode: timeout ? 504 : aborted ? 408 : 503 });
}

export function transcriptionSignal(options: SpeechRecognitionOptions): AbortSignal {
  const timeout = AbortSignal.timeout(120_000);
  return options.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout;
}

export function transcriptionFile(audio: Buffer, options: SpeechRecognitionOptions): File {
  const candidate = options.fileName?.split(/[\\/]/).pop()?.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  const name = candidate && !/^\.+$/.test(candidate) ? candidate : "audio.mp3";
  // Upload metadata is untrusted. Keep a normalized media type, never parameters or headers.
  const mediaType = options.mimeType?.split(";", 1)[0].trim().toLowerCase();
  const type = mediaType && /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mediaType)
    ? mediaType : "audio/mpeg";
  return new File([new Uint8Array(audio)], name, { type });
}

export function parseTranscriptionResult(payload: unknown): TranscriptionResult {
  if (!payload || typeof payload !== "object" || !("text" in payload) || typeof payload.text !== "string") {
    throw new SpeechRecognitionError({ code: "speech_provider_invalid_response", category: "invalid_response", message: "The provider returned an invalid transcript.", retryable: true, statusCode: 502 });
  }
  const result: TranscriptionResult = { text: payload.text };
  if ("languages" in payload && Array.isArray(payload.languages)) {
    result.languages = payload.languages.filter((value): value is { code: string } => value && typeof value.code === "string").map(value => ({ code: value.code }));
  }
  return result;
}

export async function readTranscriptionJson(response: Response): Promise<TranscriptionResult> {
  let text = "";
  for await (const chunk of boundedResponseText(response)) text += chunk;
  return parseTranscriptionResult(JSON.parse(text));
}

export async function* boundedResponseText(response: Response): AsyncIterable<string> {
  if (!response.body) throw transcriptionFailure(502);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4_194_304) throw transcriptionFailure(502);
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function* transcriptionSseData(response: Response, strictTermination = false): AsyncIterable<unknown> {
  let pending = "";
  for await (const text of boundedResponseText(response)) {
    pending += text;
    let match: RegExpExecArray | null;
    while ((match = /\r?\n\r?\n/.exec(pending))) {
      const block = pending.slice(0, match.index);
      pending = pending.slice(match.index + match[0].length);
      const data = block.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
      if (data && data !== "[DONE]") yield JSON.parse(data);
    }
    if (pending.length > 1_048_576) throw transcriptionFailure(502);
  }
  if (strictTermination && pending.trim()) throw transcriptionFailure(502);
}
