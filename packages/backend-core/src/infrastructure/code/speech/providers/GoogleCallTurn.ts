import type { LiveServerContent } from '@google/genai';
import { isGoogleTurnComplete } from '../../../../core/infrastructure/ai/llm/providers/google/realtime/types.js';
import type { AudioSink } from '../archive/CallEvents.js';

/** Google and Vertex send caller captions independently of model playback. */
export class GoogleCallTurn {
  private input = '';
  private output = '';
  private readback?: { text: string; offset: number };
  private interim = false;
  private awaitingFinal = false;
  private interrupted = false;
  private continuation?: { expires: number; text: string };
  private audio = false;
  private responding = false;
  private waitForReceipt = false;
  private audioPause?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly sink: AudioSink,
    private readonly waitsForIdle = false,
    private readonly isCommand?: (text: string) => boolean,
    private readonly endAudioStream?: () => void,
  ) {}

  // A muted client still sends heartbeats. Only microphone frames keep
  // the provider's input stream open, including frames of actual silence.
  microphoneFrame() {
    if (!this.endAudioStream) return;
    if (this.audioPause) {
      this.audioPause.refresh();
      return;
    }

    this.audioPause = setTimeout(() => {
      this.audioPause = undefined;
      this.endAudioStream?.();
    }, 1100);
  }

  close() {
    clearTimeout(this.audioPause);
    this.audioPause = undefined;
  }

  get speaking() {
    return this.interim || this.input.length > 0;
  }

  expectReadback(text: string) {
    this.readback = { text, offset: 0 };
  }

  // Google sometimes omits a space at a caption packet boundary ("2" + "of 3").
  // Keep the verbatim caption unless the *entire* read-back matches with only
  // those spaces restored. Never infer a caller's words or change a decision.
  private appendOutput(delta: string) {
    if (!delta) return;
    this.output += delta;
    const expected = this.readback;
    if (!expected) return;

    const part = expected.offset === 0 ? delta.trimStart() : delta;
    if (expected.offset && expected.text[expected.offset] === ' ' && !part.startsWith(' ')) {
      expected.offset++;
    }
    if (expected.text.startsWith(part, expected.offset)) expected.offset += part.length;
    else this.readback = undefined;
  }

  receive(content: LiveServerContent) {
    const completed = isGoogleTurnComplete(content, this.waitsForIdle);
    if (content.interrupted) {
      this.interruptReply();
    } else {
      this.appendOutput(content.outputTranscription?.text ?? '');
      if (content.modelTurn || content.outputTranscription || content.interactionStatus === 'IN_PROGRESS')
        this.responding = true;
    }

    this.acceptInput(content, completed && !this.interrupted);
    // Google generates its own immediate answer before the tool gateway
    // accepts work. Only a subsequent server receipt can announce a command.
    if (!content.interrupted && !this.waitForReceipt) this.playAudio(content);

    if (completed) {
      this.interrupted = false;
      this.responding = false;
      // Consume even an uncaptioned recording. Otherwise its audio would
      // silently become the beginning of the next saved answer.
      if (!this.waitForReceipt && (this.audio || this.output.trim())) {
        const expected = this.readback;
        const exact = expected && expected.offset === expected.text.length;
        this.sink.transcript('assistant', exact ? expected.text : this.output.trim());
      }
      this.waitForReceipt = false;
      this.output = '';
      this.readback = undefined;
      this.audio = false;
    }
    return { responding: this.responding, completed };
  }

  private interruptReply() {
    // The output in this packet belongs to the old reply. Its input can
    // already be part of the user's next request.
    this.sink.interrupt();
    this.interrupted = true;
    this.waitForReceipt = false;
    // Gemini can mark the start of a second sentence as an interruption
    // of its reply. Retain committed task text for the caller's next
    // caption only. Never keep a decision or an interim hypothesis here.
    if (
      !this.awaitingFinal &&
      !this.interim &&
      /^(?:gaia[\s,]+)?code(?:[\s,:-]+(?:task|steer|answer)|[.?]\s+answer)\b/i.test(this.input.trim())
    ) {
      this.continuation = { expires: Date.now() + 4200, text: this.input.trim() };
    } else {
      this.continuation = undefined;
    }
    this.clearInput();
    this.output = '';
    this.readback = undefined;
    this.audio = false;
  }

  private appendInput(text: string) {
    if (this.continuation) {
      if (
        Date.now() <= this.continuation.expires &&
        !/^(?:(?:gaia[\s,]+)?code|(?:I\s+)?(?:approve|reject))\b/i.test(text.trim())
      ) {
        this.input = this.continuation.text + ' ';
      }
      this.continuation = undefined;
    }
    this.input += text;
    if (!this.waitForReceipt && this.isCommand?.(this.input)) {
      this.waitForReceipt = true;
      if (this.audio) this.sink.interrupt();
    }
    this.interim = false;
  }

  private acceptInput(content: LiveServerContent, boundary: boolean) {
    const caption = content.inputTranscription;
    if (caption?.text) {
      this.appendInput(caption.text);
    }
    if (this.input.length + this.output.length > 64000) throw new Error('Voice transcript too long');
    // Interim text is a replaceable hypothesis. Never pass it to the command gate.
    if (content.interimInputTranscription?.text !== undefined)
      this.interim = !!content.interimInputTranscription.text.trim();
    if (caption?.finished === false) this.awaitingFinal = true;

    // Older streams omit finished. Use an unambiguous end of turn only for
    // committed text, never for a flagged partial or the tail of a barge-in.
    const legacyEnd = boundary && !content.waitingForInput && !this.interim && !this.awaitingFinal;
    if (caption?.finished === true || legacyEnd) {
      const text = this.input.trim();
      this.clearInput();
      if (text) this.sink.transcript('user', text);
    } else if (boundary && !content.waitingForInput && !this.input) {
      // A discarded hypothesis alone must not silence subsequent task notices.
      this.clearInput();
    }
  }

  private clearInput() {
    this.input = '';
    this.interim = false;
    this.awaitingFinal = false;
  }

  private playAudio(content: LiveServerContent) {
    for (const { inlineData } of content.modelTurn?.parts ?? []) {
      if (!inlineData?.data || !inlineData.mimeType?.startsWith('audio/pcm')) continue;
      this.sink.sound(Buffer.from(inlineData.data, 'base64'));
      this.audio = true;
    }
  }
}
