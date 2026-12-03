import type { TranslationCapabilities } from "../models/Translation";
import { Transport } from "../transport";
import { RequestOptions } from "../types";
import {
  TranscriptionCapabilities,
  TranscriptionContext,
  TranscriptionEvent,
  TranscriptionResult,
} from "../models/Transcription";

export interface RecognizeSpeechOptions extends RequestOptions, TranscriptionContext {
  platform?: string;
  model?: string;
}

export class SpeechClient {
  constructor(private readonly transport: Transport) {}

  async transcriptionCapabilities(options?: RequestOptions): Promise<TranscriptionCapabilities> {
    const response = await this.transport.request(
      "/audio/speech/stt/capabilities",
      { method: "GET", signal: options?.signal },
      options?.token,
    );
    await assertTranscriptionResponse(response);
    return response.json();
  }

  async translationCapabilities(options?: RequestOptions): Promise<TranslationCapabilities> {
    const response = await this.transport.request(
      "/audio/speech/translation/capabilities",
      { method: "GET", signal: options?.signal },
      options?.token,
    );
    if (!response.ok) {
      throw new Error(`Failed to load translation models: ${response.status} ${response.statusText}`);
    }
    return response.json();
  }

  async synthesizeSpeech(
    text: string,
    voice: string,
    platform: string,
    model?: string,
    instructions?: string,
    options?: RequestOptions,
  ): Promise<Blob> {
    const body = {
      text: text,
      voiceName: voice,
      platform: platform,
      model,
      instructions,
    };

    const response = await this.transport.request(
      "/audio/speech/tts/synthesize",
      {
        method: "POST",
        signal: options?.signal,
        body: JSON.stringify(body),
        headers: {
          "Content-Type": "application/json",
        },
      },
      options?.token,
    );

    if (!response.ok) {
      throw new Error(`Failed to synthesize speech: ${response.status} ${response.statusText}`);
    }

    return response.blob();
  }

  async recognizeSpeech(
    arrayBuffer?: ArrayBuffer,
    file?: File,
    options?: RecognizeSpeechOptions,
  ): Promise<TranscriptionResult> {
    const response = await this.transcriptionRequest(arrayBuffer, file, options, false);
    return response.json();
  }

  async *streamTranscription(
    file: File,
    options?: RecognizeSpeechOptions,
  ): AsyncIterable<TranscriptionEvent> {
    const response = await this.transcriptionRequest(undefined, file, options, true);
    if (!response.body) throw new Error("Transcription stream is unavailable.");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let completed = false;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let match: RegExpExecArray | null;
        while ((match = /\r?\n\r?\n/.exec(pending))) {
          const block = pending.slice(0, match.index);
          pending = pending.slice(match.index + match[0].length);
          const data = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (!data) continue;
          const event = JSON.parse(data);
          if (event.type === "transcript.failure")
            throw new Error(event.message || "Transcription failed.");
          if (event.type === "transcript.completed") completed = true;
          if (
            event.type === "transcript.delta" ||
            event.type === "transcript.snapshot" ||
            event.type === "transcript.completed"
          )
            yield event as TranscriptionEvent;
        }
        if (pending.length > 1_048_576)
          throw new Error("Transcription stream exceeded the event limit.");
      }
      if (!completed) throw new Error("Transcription stream ended before completion.");
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  private async transcriptionRequest(
    arrayBuffer: ArrayBuffer | undefined,
    file: File | undefined,
    options: RecognizeSpeechOptions | undefined,
    stream: boolean,
  ): Promise<Response> {
    const formData = new FormData();
    if (arrayBuffer) {
      formData.append("audio", new Blob([arrayBuffer], { type: "audio/wav" }), "audio.wav");
    } else if (file) {
      formData.append("file", file);
    }

    if (!arrayBuffer && !file) {
      throw new Error("Either an AudioBuffer or a File must be provided");
    }

    if (options?.platform) {
      formData.append("platform", options.platform);
    }
    if (options?.model) {
      formData.append("model", options.model);
    }
    if (options?.prompt !== undefined) formData.append("prompt", options.prompt);
    if (options?.keywords !== undefined)
      formData.append("keywords", JSON.stringify(options.keywords));
    if (options?.languages !== undefined)
      formData.append("languages", JSON.stringify(options.languages));
    if (options?.mode !== undefined) formData.append("mode", options.mode);
    if (options?.diarization !== undefined)
      formData.append("diarization", String(options.diarization));
    if (options?.timestamps !== undefined)
      formData.append("timestamps", String(options.timestamps));
    if (stream) formData.append("stream", "true");

    const response = await this.transport.request(
      "/audio/speech/stt/recognize",
      {
        method: "POST",
        body: formData,
        signal: options?.signal,
      },
      options?.token,
    );

    await assertTranscriptionResponse(response);
    return response;
  }
}

async function assertTranscriptionResponse(response: Response): Promise<void> {
  if (response.ok) return;
  const payload = await response.json().catch(() => ({}));
  throw new Error(
    typeof payload.error === "string"
      ? payload.error
      : `Failed to recognize speech: ${response.status} ${response.statusText}`,
  );
}
