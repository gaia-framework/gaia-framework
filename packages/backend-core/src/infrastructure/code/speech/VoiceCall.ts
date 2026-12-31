import { createHash, randomUUID } from 'node:crypto';
import { requireCode } from '../../../modules/code/domain/Session.js';
import type {
  AudioConnection,
  AudioSink,
  CallEvent,
  CallFailure,
  CaptionTiming,
  ClipMessage,
  Speaker,
} from './archive/CallEvents.js';
import { maxClip, ReplyAudio } from './archive/ReplyAudio.js';
import {
  clippedSubmit,
  needsVoiceRetry,
  unclearConfirmation,
  unclearDecision,
  unclearNavigation,
  voiceCommand,
  type VoiceDelegation,
} from './delegation/VoiceDelegation.js';

const bytesPerSecond = 48000;
const maxBacklog = bytesPerSecond * 30;
// The clients exchange a frame about every 100 ms. Leave room for retries
// and buffered audio after a stall, but bound even identical replay requests.
const exchangesPerMinute = 1000;

type Frame = { sequence: number; pcm?: string; text?: string };
type Batch = { sessionId?: string; ready: boolean; closed: boolean; events: CallEvent[] };
type AcceptedFrame = { sequence: number; fingerprint: string; response: Batch; completion?: Promise<Batch> };
export type Recording = { message: ClipMessage; pcm?: Buffer };

export class VoiceCall implements AudioSink {
  readonly id = randomUUID();
  // History can outlive the transport. Never expose the exchange handle in it.
  private readonly historyId = randomUUID();
  private connection?: AudioConnection;
  private pending: CallEvent[] = [];
  private buffered = 0;
  private readonly recording = new ReplyAudio();
  private previous?: AcceptedFrame;
  private readonly commands: Array<{
    id: string;
    text: string;
    cursor: number;
    delayed: boolean;
    recheckChoice: boolean;
  }> = [];
  private observing = 0;
  private archiving = 0;
  private busy = false;
  private exchangeWindow = performance.now();
  private exchanges = 0;

  get task() {
    return this.delegation?.task ?? this.initialTask;
  }

  canOfferDraft(text: string) {
    return !!(
      this.delegation?.confirmationHint(text) ||
      this.delegation?.choiceRecovery(text) ||
      this.delegation?.suggestedDraft(text)
    );
  }

  questionCursor() {
    // The generation counter exists even when no question is open.
    return this.delegation?.hasQuestion ? this.delegation.questionCursor() : undefined;
  }

  missedSpeech() {
    if (!this.done) this.announce('I missed that. Please repeat the full request or type it here.');
  }

  private announce(text: string) {
    // Keep an exact task receipt even if a voice provider paraphrases it.
    const message: ClipMessage = {
      id: randomUUID(),
      callId: this.historyId,
      kind: 'status',
      at: new Date().toISOString(),
      speaker: 'assistant',
      clip: false,
      text: 'Code · ' + text,
    };
    this.records.push({ message });
    this.pending.push({ type: 'transcript', ...message });
    try {
      this.connection?.notify?.(text);
    } catch {
      // Keep the server receipt even when its spoken delivery fails.
      this.end(true);
    }
  }

  async update(
    check: () => Promise<void>,
    verify: () => Promise<void>,
    read: (id: string) => import('../../../modules/code/domain/Session.js').Task,
  ) {
    const bridge = this.delegation;
    if (!bridge || this.done || !this.connected || this.busy) return;
    this.busy = true;
    try {
      for (const { id, text, cursor, delayed, recheckChoice } of this.commands.splice(0)) {
        const command = voiceCommand(text);
        if (this.done) continue;
        if (delayed && command?.kind === 'answer') {
          this.announce(bridge.offerDraft(text, cursor, true));
          continue;
        }
        if (!command) {
          this.unrecognized(bridge, text, cursor, recheckChoice, read);
          continue;
        }
        const receipt = await bridge.handle(command, id, check, verify, cursor);
        if (!this.done) this.announce(receipt);
        this.observing = 0;
      }
      if (bridge.task && Date.now() >= this.observing && !this.done) {
        const notice = bridge.observe(read(bridge.task));
        this.observing = Date.now() + 1200;
        if (notice) this.announce(notice);
      }
    } finally {
      this.busy = false;
    }
  }

  private unrecognized(bridge: VoiceDelegation, text: string, cursor: number, recheckChoice: boolean, read: (id: string) => import('../../../modules/code/domain/Session.js').Task) {
    if (recheckChoice && (cursor !== bridge.questionCursor() || !this.canOfferDraft(text))) return;
    if (clippedSubmit(text)) {
      this.announce(bridge.offerSubmission(cursor));
    } else if (unclearConfirmation(text)) {
      this.announce(bridge.confirmationHint(text) ?? 'No current instruction to confirm.');
    } else if (unclearNavigation(text)) {
      this.announce(
        'Nothing changed. Start with Code, then say skip question, next question or previous question.',
      );
    } else if (this.canOfferDraft(text)) {
      this.announce(bridge.offerDraft(text, cursor));
    } else if (unclearDecision(text)) {
      const hint = bridge.task
        ? bridge.decisionRetry(read(bridge.task))
        : 'No decision was made. Check the current request on screen.';
      this.announce(hint);
    } else {
      this.announce(
        bridge.missingReply(text, cursor) ??
          'I could not confirm that instruction. Please repeat the whole request, starting with Code task, Code steer or Code answer.',
      );
    }
  }

  private connected = false;
  private done = false;
  private readonly records: Recording[] = [];
  private readonly timer: ReturnType<typeof setTimeout>;

  get closed() {
    return this.done;
  }

  constructor(
    readonly owner: string,
    readonly device: string,
    private readonly initialTask: string | undefined,
    private readonly expire: () => void,
    private readonly delegation?: VoiceDelegation,
    readonly provider?: string,
  ) {
    // A crashed client must not leave a billable call attached to a microphone.
    this.timer = setTimeout(expire, 30_000);
    this.timer.unref();
  }

  attach(connection: AudioConnection) {
    if (this.done) connection.close();
    else this.connection = connection;
  }

  ready() {
    this.connected = true;
  }

  sound(pcm: Buffer) {
    if (this.done || !pcm.length) return;
    if (pcm.length % 2 || this.buffered + pcm.length > maxBacklog) return this.end(true);
    this.buffered += pcm.length;
    this.recording.append(pcm);
    this.pending.push({ type: 'audio', pcm: pcm.toString('base64') });
    if (this.pending.length > 2048) this.end(true);
  }

  interrupt() {
    if (this.done) return;
    this.recording.clear();
    this.pending = this.pending.filter((event) => event.type !== 'audio');
    this.buffered = 0;
    this.pending.push({ type: 'interrupted' });
  }

  transcript(speaker: Speaker, text: string, timing?: CaptionTiming) {
    if (this.done) return;
    if (text.length > 64000 || this.records.length >= 128) return this.end(true);
    const pcm = speaker === 'assistant' ? this.recording.take() : undefined;
    if (!text.trim() && !pcm) return;
    const message: ClipMessage = {
      id: randomUUID(),
      callId: this.historyId,
      kind: 'speech',
      speaker,
      text: text.trim() || 'Voice reply',
      at: new Date(timing?.at ?? Date.now()).toISOString(),
      clip: !!pcm,
    };
    if (speaker === 'user' && !timing?.archiveOnly && this.delegation) {
      const actionable =
        voiceCommand(message.text) || needsVoiceRetry(message.text) || this.canOfferDraft(message.text);
      // A prefix and the option can both arrive between two exchanges.
      // Re-evaluate the latter after the prefix, only on the same question.
      const recheckChoice =
        !actionable && this.commands.length > 0 && this.delegation.matchesOption(message.text);
      if (actionable || recheckChoice) {
        const paused = timing?.pausedAnswerCursor;
        this.commands.push({
          id: message.id,
          text: message.text,
          cursor: paused ?? this.delegation.questionCursor(),
          delayed: paused !== undefined,
          recheckChoice,
        });
      }
    }
    this.archiving += pcm?.length ?? 0;
    if (this.archiving > maxClip * 2) return this.end(true);
    this.records.push({ message, pcm });
    this.pending.push({ type: 'transcript', ...message });
  }

  end(failed: boolean, reason?: CallFailure) {
    if (this.done) return;
    this.done = true;
    this.recording.clear();
    if (failed) {
      let message = 'Voice connection interrupted. Start a new call.';
      if (reason === 'vertex-auth') {
        message = 'Vertex AI could not sign in. Check the server’s Google credentials or choose another provider in Speech settings.';
      }
      if (reason === 'credits') {
        message =
          this.provider === 'xai'
            ? 'xAI declined the call. Check your credits and spending limit or choose another provider in Speech settings.'
            : 'The voice provider is out of prepaid credits. Choose another provider in Speech settings.';
      }
      this.pending.push({ type: 'error', message });
    }
    this.connection?.close();
    this.connection = undefined;
  }

  takeRecordings() {
    this.archiving = 0;
    return this.records.splice(0);
  }

  exchange(frame: Frame): Batch {
    return this.accept(frame).response;
  }

  exchangeOnce(frame: Frame, finish: () => Promise<void>): Promise<Batch> {
    // Charge and validate every retry, but share the whole operation, including the first task ID.
    const accepted = this.accept(frame);
    accepted.completion ??= finish().then(() => {
      const { response } = accepted;
      return this.task ? { ...response, sessionId: this.task } : response;
    });
    return accepted.completion;
  }

  private accept(frame: Frame): AcceptedFrame {
    const now = performance.now();
    if (now - this.exchangeWindow >= 60_000) {
      this.exchangeWindow = now;
      this.exchanges = 0;
    }
    requireCode(this.exchanges < exchangesPerMinute, 'Voice exchange rate exceeded.', 429);
    this.exchanges++;

    const { sequence, pcm, text } = frame;
    const last = this.previous;
    requireCode(Number.isSafeInteger(sequence) && sequence >= 0);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([pcm, text]))
      .digest('hex');
    if (last?.sequence === sequence) {
      requireCode(last.fingerprint === fingerprint, 'Call frame changed.', 409);
      return last;
    }
    requireCode(sequence === (last ? last.sequence + 1 : 0), 'Call is out of sequence.', 409);
    VoiceCall.validateFrame(pcm, text);
    if (!this.done && (text !== undefined || pcm !== undefined)) {
      this.sendFrame(pcm, text);
    }
    if (this.connected && !this.done) this.timer.refresh();
    const response = { ready: this.connected && !this.done, closed: this.done, events: this.pending };
    this.pending = [];
    this.buffered = 0;
    // Keep only the last response to recover a lost HTTP acknowledgement.
    this.previous = { sequence, fingerprint, response };
    return this.previous;
  }

  private sendFrame(pcm?: string, text?: string) {
    requireCode(this.connected && this.connection, 'Wait for the call to connect.', 409);
    const connection = this.connection;
    if (text) requireCode(connection.text, 'This model only supports microphone input.', 400);
    const bytes = pcm ? Buffer.from(pcm, 'base64') : undefined;
    if (bytes) {
      requireCode(bytes.length % 2 === 0 && bytes.toString('base64') === pcm, 'Invalid microphone frame.');
    }
    try {
      if (text) connection.text!(text);
      if (bytes) {
        for (let i = 0; i < bytes.length && !this.done; i += 4800) {
          connection.write(bytes.subarray(i, i + 4800));
        }
      }
    } catch {
      // The provider socket may close between a heartbeat and this write.
      // Deliver any final audio plus a terminal event in the same batch.
      // Retrying a partially written microphone frame could repeat speech.
      this.end(true);
    }
  }

  private static validateFrame(pcm?: string, text?: string) {
    requireCode(!(pcm !== undefined && text !== undefined));
    if (pcm !== undefined) requireCode(typeof pcm === 'string' && pcm.length > 0 && pcm.length <= 32000);
    if (text !== undefined) requireCode(typeof text === 'string' && !!text.trim() && text.length <= 4000);
  }

  dispose() {
    clearTimeout(this.timer);
    const transport = this.connection;
    this.connection = undefined;
    transport?.close();
    this.end(false);
    this.previous = undefined;
    this.pending = [];
  }
}
