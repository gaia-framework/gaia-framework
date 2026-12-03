import { injectable, inject } from "inversify";
import { ZodError } from "zod";
import { Request, Response } from "express";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { SpeechAppService } from "../../../../../application/services/media/SpeechAppService.js";
import CoreTypes from "../../../../di/types.js";
import { SynthesizeSpeechRequestSchema } from "../../requests/speech/SynthesizeSpeechRequestSchema.js";
import { SynthesizeSpeechDto } from "../../../../../application/dtos/speech/requests/SynthesizeSpeechDto.js";
import { AuthenticatedRequest } from "../../../../../../main.js";
import { RecognizeSpeechRequestSchema } from "../../requests/speech/RecognizeSpeechRequestSchema.js";
import { RecognizeSpeechDto } from "../../../../../application/dtos/speech/requests/RecognizeSpeechDto.js";
import { SpeechRecognitionError } from "../../../../../domain/errors/SpeechRecognitionError.js";
import { TranscriptionAppService } from "../../../../../application/services/media/TranscriptionAppService.js";
import { SpeechSynthesisError } from "../../../../../domain/errors/SpeechSynthesisError.js";
import type { SpeechAudioInspector } from "../../../../../domain/ports/speech/SpeechAudioInspector.js";

@injectable()
export class SpeechController {
  constructor(
    @inject(CoreTypes.SpeechAppService) private readonly speechAppService: SpeechAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.TranscriptionAppService)
    private readonly transcriptionAppService: TranscriptionAppService,
    @inject(CoreTypes.SpeechAudioInspector) private readonly audioInspector: SpeechAudioInspector,
  ) {}

  capabilities(_req: Request, res: Response): void {
    res.json(this.transcriptionAppService.capabilities());
  }

  translationCapabilities(_req: Request, res: Response): void {
    res.json({ providers: this.speechAppService.listRealtimeTranslationCapabilities() });
  }

  async synthesize(req: AuthenticatedRequest, res: Response) {
    const userId = req.userId;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId in request" });
      return;
    }

    const abortController = new AbortController();
    const abortRequest = () => abortController.abort();
    const abortOnClose = () => {
      if (!res.writableEnded) abortRequest();
    };
    req.once("aborted", abortRequest);
    res.once("close", abortOnClose);
    try {
      const validatedBody: SynthesizeSpeechDto = SynthesizeSpeechRequestSchema.parse(req.body);

      const { text, voiceName, platform, model, instructions } = validatedBody;

      const args = [
        text,
        userId,
        voiceName,
        platform,
        model,
        instructions,
        { abortSignal: abortController.signal },
      ] as const;
      const result = this.speechAppService.synthesizeResult
        ? await this.speechAppService.synthesizeResult(...args)
        : await this.audioInspector.inspect(await this.speechAppService.synthesize(...args));
      // Custom application services are also an extension boundary. Derive headers
      // from bytes, never from unchecked provider-controlled filename metadata.
      const response = await this.audioInspector.inspect(result.audio);
      if (abortController.signal.aborted || res.destroyed) return;

      res.set({
        "Content-Type": response.mimeType,
        "Content-Length": response.audio.length,
        "Content-Disposition": `inline; filename="speech.${response.extension}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.send(response.audio);
    } catch (error) {
      if (abortController.signal.aborted || res.destroyed) return;
      if (error instanceof ZodError) {
        res
          .status(400)
          .json({
            error: "Invalid speech synthesis request.",
            code: "speech_synthesis_validation",
          });
      } else {
        const failure =
          error instanceof SpeechSynthesisError ? error : new SpeechSynthesisError("transport");
        this.loggerService.warn("Speech synthesis failed", { code: failure.code });
        res.status(failure.statusCode).json({ error: failure.message, code: failure.code });
      }
    } finally {
      req.off("aborted", abortRequest);
      res.off("close", abortOnClose);
    }
  }

  async recognize(req: Request, res: Response) {
    const abortController = new AbortController();
    const abortRequest = () => abortController.abort();
    const abortOnPrematureClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    req.once("aborted", abortRequest);
    res.once("close", abortOnPrematureClose);

    try {
      const uploadedFile = getUploadedAudio(req.files);
      if (!uploadedFile) {
        res.status(400).json({
          error: "No audio file uploaded.",
          code: "speech_input_missing",
          retryable: false,
        });
        return;
      }

      if (uploadedFile.buffer.length === 0) {
        res.status(422).json({
          error: "The uploaded audio file is empty.",
          code: "speech_input_invalid",
          retryable: false,
        });
        return;
      }

      const { platform, model, stream, ...context }: RecognizeSpeechDto =
        RecognizeSpeechRequestSchema.parse(req.body ?? {});
      const options = {
        ...context,
        fileName: uploadedFile.originalname,
        mimeType: uploadedFile.mimetype,
        abortSignal: abortController.signal,
      };
      if (stream) {
        for await (const event of this.transcriptionAppService.stream(
          uploadedFile.buffer,
          platform,
          model,
          options,
        )) {
          if (!res.headersSent) {
            res.set({
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache, no-transform",
              "X-Accel-Buffering": "no",
            });
          }
          if (!res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)) {
            await waitForTranscriptDrain(res, abortController.signal);
          }
        }
        res.end();
        return;
      }
      const response = await this.transcriptionAppService.transcribe(
        uploadedFile.buffer,
        platform,
        model,
        options,
      );
      res.json(response);
    } catch (error) {
      if (res.destroyed || abortController.signal.aborted) return;
      if (res.headersSent) {
        const failure =
          error instanceof SpeechRecognitionError
            ? { code: error.code, message: error.message }
            : { code: "speech_recognition_failed", message: "Transcription failed." };
        res.end(
          `event: transcript.failure\ndata: ${JSON.stringify({ type: "transcript.failure", ...failure })}\n\n`,
        );
        return;
      }
      if (error instanceof ZodError) {
        res.status(400).json({
          error: "Invalid speech recognition request.",
          code: "speech_request_invalid",
          retryable: false,
        });
        return;
      }
      if (error instanceof SpeechRecognitionError) {
        this.loggerService.warn("Speech recognition request failed", {
          code: error.code,
          category: error.category,
          retryable: error.retryable,
        });
        res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
          retryable: error.retryable,
        });
        return;
      }
      this.loggerService.error("Unexpected speech recognition failure", {
        category: "unexpected",
      });
      res.status(500).json({
        error: "Speech transcription failed unexpectedly.",
        code: "speech_recognition_failed",
        retryable: false,
      });
    } finally {
      removeListener(req, "aborted", abortRequest);
      removeListener(res, "close", abortOnPrematureClose);
    }
  }
}

function waitForTranscriptDrain(res: Response, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      res.off("drain", drained);
      signal.removeEventListener("abort", aborted);
    };
    const drained = () => {
      cleanup();
      resolve();
    };
    const aborted = () => {
      cleanup();
      reject(new Error("Transcript stream closed."));
    };
    const timer = setTimeout(aborted, 10_000);
    res.once("drain", drained);
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) aborted();
  });
}

function removeListener(emitter: Request | Response, event: string, listener: () => void): void {
  const eventEmitter = emitter as unknown as {
    off?: (name: string, callback: () => void) => void;
    removeListener?: (name: string, callback: () => void) => void;
  };
  if (eventEmitter.off) {
    eventEmitter.off(event, listener);
    return;
  }
  eventEmitter.removeListener?.(event, listener);
}

function getUploadedAudio(
  files: Express.Multer.File[] | { [fieldname: string]: Express.Multer.File[] } | undefined,
): Express.Multer.File | undefined {
  if (!files || Array.isArray(files)) {
    return files?.[0];
  }
  return files.audio?.[0] ?? files.file?.[0];
}
