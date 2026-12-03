import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import {
  classifyObjectStorageError,
  type ObjectStorageFailureCategory,
} from "../../../../../services/storage/ObjectStorageLifecycleService.js";
import { pcmToWav } from "../../../../../../../shared/utils/index.js";

export type RealtimeAudioArchiveUnavailableReason =
  | ObjectStorageFailureCategory
  | "disabled"
  | "no_audio";

export type RealtimeAudioArchiveOutcome =
  | {
      readonly status: "stored";
      readonly data: Buffer;
      readonly mimeType: "audio/wav";
    }
  | {
      readonly status: "unavailable";
      readonly reason: RealtimeAudioArchiveUnavailableReason;
    };

interface RealtimeAudioArchiveSession {
  readonly connectionId: string;
  readonly responseId: string;
  readonly filePath: string;
  writeQueue: Promise<void>;
  writeFailure?: unknown;
  finalization?: Promise<RealtimeAudioArchiveOutcome>;
}

export interface RealtimeAudioArchive {
  append(connectionId: string, responseId: string, chunk: Buffer): void;
  finalize(
    connectionId: string,
    responseId: string,
    blobId: string,
  ): Promise<RealtimeAudioArchiveOutcome>;
  abortResponse(connectionId: string, responseId: string): Promise<void>;
  abortConnection(connectionId: string): Promise<void>;
}

export class RealtimeAudioArchiveService implements RealtimeAudioArchive {
  private readonly sessions = new Map<string, RealtimeAudioArchiveSession>();

  constructor(
    private readonly loggerService: LoggerService,
    private readonly enabled: boolean,
    private readonly spoolDirectory = path.join(os.tmpdir(), "gaia-realtime-audio"),
  ) {}

  append(connectionId: string, responseId: string, chunk: Buffer): void {
    if (!this.enabled || chunk.length === 0) {
      return;
    }

    const session = this.getOrCreateSession(connectionId, responseId);
    if (session.finalization) {
      this.loggerService.warn("[RealtimeAudioArchive] Ignored audio received after archive finalization began.", {
        responseId,
      });
      return;
    }

    session.writeQueue = session.writeQueue
      .then(async () => {
        await fs.mkdir(this.spoolDirectory, { recursive: true });
        await fs.appendFile(session.filePath, chunk);
      })
      .catch(error => {
        session.writeFailure ??= error;
      });
  }

  async finalize(
    connectionId: string,
    responseId: string,
    _archiveId: string,
  ): Promise<RealtimeAudioArchiveOutcome> {
    if (!this.enabled) {
      return { status: "unavailable", reason: "disabled" };
    }

    const session = this.sessions.get(this.getSessionKey(connectionId, responseId));
    if (!session) {
      return { status: "unavailable", reason: "no_audio" };
    }

    session.finalization ??= this.finalizeSession(session);
    return session.finalization;
  }

  async abortResponse(connectionId: string, responseId: string): Promise<void> {
    const key = this.getSessionKey(connectionId, responseId);
    const session = this.sessions.get(key);
    if (!session) {
      return;
    }

    await Promise.allSettled([session.finalization ?? session.writeQueue]);
    await this.removeSpoolFile(session.filePath);
    this.sessions.delete(key);
  }

  async abortConnection(connectionId: string): Promise<void> {
    const responseIds = [...this.sessions.values()]
      .filter(session => session.connectionId === connectionId)
      .map(session => session.responseId);

    await Promise.allSettled(
      responseIds.map(responseId => this.abortResponse(connectionId, responseId)),
    );
  }

  private getOrCreateSession(connectionId: string, responseId: string): RealtimeAudioArchiveSession {
    const key = this.getSessionKey(connectionId, responseId);
    const existing = this.sessions.get(key);
    if (existing) {
      return existing;
    }

    const fileName = `${crypto.createHash("sha256").update(key).digest("hex")}.pcm`;
    const session: RealtimeAudioArchiveSession = {
      connectionId,
      responseId,
      filePath: path.join(this.spoolDirectory, fileName),
      writeQueue: Promise.resolve(),
    };
    this.sessions.set(key, session);
    return session;
  }

  private async finalizeSession(
    session: RealtimeAudioArchiveSession,
  ): Promise<RealtimeAudioArchiveOutcome> {
    try {
      await session.writeQueue;
      if (session.writeFailure) {
        throw session.writeFailure;
      }

      const pcmBuffer = await fs.readFile(session.filePath);
      if (pcmBuffer.length === 0) {
        return { status: "unavailable", reason: "no_audio" };
      }

      const wavBuffer = pcmToWav(pcmBuffer, {
        numChannels: 1,
        sampleRate: 24000,
        bitDepth: 16,
      });
      return {
        status: "stored",
        data: wavBuffer,
        mimeType: "audio/wav",
      };
    } catch (error) {
      const category = classifyObjectStorageError(error);
      this.loggerService.warn("[RealtimeAudioArchive] Audio archival was unavailable.", {
        category,
        responseId: session.responseId,
      });
      return { status: "unavailable", reason: category };
    } finally {
      await this.removeSpoolFile(session.filePath);
    }
  }

  private async removeSpoolFile(filePath: string): Promise<void> {
    try {
      await fs.rm(filePath, { force: true });
    } catch {
      this.loggerService.warn("[RealtimeAudioArchive] Failed to remove temporary audio data.");
    }
  }

  private getSessionKey(connectionId: string, responseId: string): string {
    return `${connectionId}:${responseId}`;
  }
}
