import { inject, injectable } from 'inversify';
import { z } from 'zod';
import CoreTypes from '../../../infrastructure/di/types.js';
import { LiveTranscriptionSession, ProviderTranscriptionEvent } from '../../../domain/ports/speech/LiveTranscriptionProvider.js';
import { SpeechProviderFactory } from '../../../domain/factories/speech/SpeechProviderFactory.js';
import { LiveTranscriptionEvent } from '../../../domain/models/speech/Transcription.js';
import { SpeechRecognitionError } from '../../../domain/errors/SpeechRecognitionError.js';
import { transcriptionRejection } from '../../../domain/services/media/TranscriptionPolicy.js';

const configurationSchema = z.object({
  model: z.string().max(160).optional(), prompt: z.string().max(4096).optional(),
  keywords: z.array(z.string().max(100)).max(1000).optional(), languages: z.array(z.string().max(35)).max(10).optional(),
  mode: z.enum(['verbatim', 'smart']).optional(),
  diarization: z.boolean().optional(), timestamps: z.boolean().optional(),
  delay: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh']).optional(),
  turnDetection: z.enum(['server_vad', 'manual']).optional(),
}).strict();
const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('transcription.configure'), config: configurationSchema }).strict(),
  z.object({ type: z.literal('transcription.audio'), audio: z.string().min(4).max(65_536).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/) }).strict(),
  z.object({ type: z.literal('transcription.commit') }).strict(),
  z.object({ type: z.literal('transcription.stop') }).strict(),
  z.object({ type: z.literal('transcription.cancel') }).strict(),
]);

interface Connection {
  owner: string;
  sequence: number;
  controller: AbortController;
  emit: (event: LiveTranscriptionEvent) => void;
  close: () => void;
  session?: LiveTranscriptionSession;
  idle?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  configuring?: ReturnType<typeof setTimeout>;
  stopping: boolean;
  idleMs?: number;
}

@injectable()
export class LiveTranscriptionAppService {
  private readonly connections = new Map<string, Connection>();
  constructor(@inject(CoreTypes.SpeechProviderFactory) private readonly factory: SpeechProviderFactory) {}

  open(id: string, owner: string, emit: Connection['emit'], close: Connection['close']): void {
    if (this.connections.has(id)) throw transcriptionRejection('Connection already registered.');
    if ([...this.connections.values()].filter(entry => entry.owner === owner).length >= 2) throw transcriptionRejection('At most two live transcription connections per user.');
    const entry: Connection = { owner, emit, close, sequence: 0, controller: new AbortController(), stopping: false };
    this.connections.set(id, entry);
    entry.configuring = setTimeout(() => this.fail(id, 'speech_configuration_timeout', 'Configure the transcription session within ten seconds.'), 10_000);
  }

  async handle(id: string, owner: string, data: unknown): Promise<void> {
    const entry = this.connections.get(id);
    if (!entry || entry.owner !== owner) throw transcriptionRejection('Transcription connection is not owned by this user.');
    try {
      if (data instanceof Uint8Array) { this.audio(entry, data); return; }
      const command = commandSchema.parse(data);
      if (command.type === 'transcription.cancel') {
        this.emit(id, { type: 'transcription.stopped', complete: false }); this.close(id, owner); return;
      }
      if (command.type === 'transcription.configure') {
        if (entry.session || entry.deadline) throw transcriptionRejection('The connection is already configured.');
        clearTimeout(entry.configuring);
        const selected = this.factory.resolveLiveTranscription(command.config.model);
        const limits = selected.provider.limits();
        entry.idleMs = limits.idleMs;
        entry.deadline = setTimeout(() => this.fail(id, 'speech_session_timeout', 'The session time limit was reached.'), limits.sessionMs);
        const session = await selected.provider.connect({ ...command.config, model: selected.model.id }, entry.controller.signal, event => {
          this.emit(id, event);
          if (event.type === 'transcription.failure') this.close(id, owner);
        });
        if (!this.connections.has(id)) { session.cancel(); return; }
        entry.session = session;
        this.refreshIdle(id, entry);
        this.emit(id, { type: 'transcription.configured', model: selected.model.id, limits });
        return;
      }
      if (!entry.session || entry.stopping) throw transcriptionRejection('Transcription is not accepting commands.');
      if (command.type === 'transcription.audio') this.audio(entry, Buffer.from(command.audio, 'base64'));
      if (command.type === 'transcription.commit') entry.session.commit();
      if (command.type === 'transcription.stop') {
        entry.stopping = true;
        clearTimeout(entry.idle);
        // Do not block the transport queue: Cancel must remain responsive during finalization.
        void entry.session.stop().then(() => {
          if (this.connections.has(id)) this.emit(id, { type: 'transcription.stopped', complete: true });
          this.close(id, owner);
        }).catch(() => this.fail(id, 'speech_finalization_failed', 'Final transcription could not be completed.'));
      }
    } catch (error) {
      this.fail(id, error instanceof SpeechRecognitionError ? error.code : 'speech_request_invalid', error instanceof SpeechRecognitionError ? error.message : 'Invalid transcription message.');
    }
  }

  close(id: string, owner: string): void {
    const entry = this.connections.get(id);
    if (!entry || entry.owner !== owner) return;
    this.connections.delete(id);
    clearTimeout(entry.idle); clearTimeout(entry.deadline); clearTimeout(entry.configuring);
    entry.controller.abort();
    entry.session?.cancel();
    entry.close();
  }

  private audio(entry: Connection, data: Uint8Array): void {
    if (!entry.session || entry.stopping) throw transcriptionRejection('Configure transcription before sending audio.');
    entry.session.append(data);
    for (const [id, candidate] of this.connections) if (candidate === entry) this.refreshIdle(id, entry);
  }

  private refreshIdle(id: string, entry: Connection): void {
    clearTimeout(entry.idle);
    entry.idle = setTimeout(() => this.fail(id, 'speech_idle_timeout', 'The session audio idle limit was reached.'), entry.idleMs);
  }

  private emit(id: string, event: ProviderTranscriptionEvent): void {
    const entry = this.connections.get(id);
    if (entry) entry.emit({ ...event, sessionId: id, sequence: ++entry.sequence });
  }

  private fail(id: string, code: string, message: string): void {
    const entry = this.connections.get(id);
    if (!entry) return;
    this.emit(id, { type: 'transcription.failure', code, message });
    this.close(id, entry.owner);
  }
}
