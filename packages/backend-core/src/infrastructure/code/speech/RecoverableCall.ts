import type { AudioConnection, AudioSink } from './archive/CallEvents.js';
import { hasMicrophoneActivity } from './providers/VertexQuestionAudio.js';

type Open = (sink: AudioSink, current: () => boolean) => Promise<AudioConnection>;
type Input = { pcm: Buffer } | { text: string } | { notice: string };

function size(input: Input) {
  if ('pcm' in input) return input.pcm.length;
  return Buffer.byteLength('text' in input ? input.text : input.notice);
}

// Only replace a previously established transport between utterances.
// The caller owns the transcript, task, pending questions and command gate.
// Never replay a frame, notification or command sent to the old connection.
export async function recoverableCall(sink: AudioSink, open: Open): Promise<AudioConnection> {
  let active: AudioConnection | undefined;
  let generation = 0;
  let ended = false;
  let archiving = false;
  let ready = false;
  let quietAt = 0;
  let openedAt = 0;
  let allowedAt = 0;
  let retry: NodeJS.Timeout | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let resume: NodeJS.Timeout | undefined;
  let backlog: Input[] = [];
  let bytes = 0;

  function retire() {
    generation++;
    clearTimeout(retry);
    clearTimeout(expiry);
    clearTimeout(resume);
    resume = undefined;
    ready = false;
    const prior = active;
    active = undefined;
    archiving = ended;
    try {
      prior?.close();
    } finally {
      archiving = false;
    }
    backlog = [];
    bytes = 0;
  }

  function close() {
    if (ended) return;
    ended = true;
    retire();
  }

  function fail() {
    if (ended) return;
    close();
    sink.end(true);
  }

  function replace(now: number, delay: number) {
    retire();
    allowedAt = now + 60_000;
    expiry = setTimeout(fail, 15_000);
    retry = setTimeout(() => void connect().catch(fail), delay);
  }

  function lost() {
    const now = Date.now();
    if (!ready || !active || backlog.length || now < Math.max(quietAt, allowedAt)) return fail();
    replace(now, 1000);
  }

  function activity() {
    quietAt = Date.now() + 5000;
  }

  function deliver(input: Input) {
    if (ended) throw new Error('Call disconnected');
    // Muse may stop acknowledging speech after extended silence. Renew
    // only at a silent boundary, through the original call's admission.
    const now = Date.now();
    if (
      ready &&
      active?.canRefresh &&
      !backlog.length &&
      !resume &&
      now - openedAt >= 8 * 60_000 &&
      now - quietAt >= 3 * 60_000 &&
      'pcm' in input &&
      input.pcm.every((byte) => byte === 0) &&
      active.canRefresh()
    ) {
      replace(now, 0);
    }
    if (!active || !ready || backlog.length) {
      // Keep new audio in order while authorization and setup finish.
      // Abort instead of dropping part of a sentence on a slow handshake.
      bytes += size(input);
      if (bytes > 480_000 || backlog.length >= 160) return fail();
      backlog.push(input);
      return;
    }
    send(active, input);
  }

  function send(connection: AudioConnection, input: Input) {
    if ('pcm' in input) {
      if (hasMicrophoneActivity(input.pcm)) activity();
      connection.write(input.pcm);
    } else {
      activity();
      if ('text' in input) {
        if (!connection.text) throw new Error('Call does not support text');
        connection.text(input.text);
      } else connection.notify?.(input.notice);
    }
  }

  function drain() {
    if (!ready || !active || resume) return;
    // A slow handshake can collect seconds of audio. Allow the socket to
    // flush between bursts of 400 ms of mono PCM, including any new input
    // in the same FIFO so it cannot overtake a buffered instruction.
    // Muse has a half-second input buffer. A fast catch-up burst could
    // discard the caller's first words. Pace it to mono PCM16 at 24 kHz.
    const paced = !!active.canRefresh;
    let budget = paced ? 4800 : 19_200;
    let audioBytes = 0;
    try {
      while (active && ready && backlog.length && budget > 0) {
        const input = backlog.shift()!;
        const length = size(input);
        budget -= length;
        bytes -= length;
        if ('pcm' in input) audioBytes += length;
        send(active, input);
      }
      if (backlog.length) {
        resume = setTimeout(() => {
          resume = undefined;
          drain();
        }, paced ? Math.ceil(audioBytes / 48) : 80);
      }
    } catch {
      fail();
    }
  }

  async function connect() {
    const id = generation;
    const current = () => !ended && generation === id;
    const connection = await open(
      {
        ready() {
          if (!current() || ready) return;
          clearTimeout(expiry);
          ready = true;
          openedAt = Date.now();
          activity();
          if (id === 0) sink.ready();
          drain();
        },
        transportLost() {
          if (current()) lost();
        },
        sound(pcm) {
          if (!current()) return;
          if (hasMicrophoneActivity(pcm)) activity();
          sink.sound(pcm);
        },
        transcript(speaker, text, timing) {
          // A deliberate hangup can flush the last caption synchronously.
          // Store it without dispatching an unfinished spoken command.
          if (archiving && id === generation - 1) {
            sink.transcript(speaker, text, { at: Date.now(), ...timing, archiveOnly: true });
            return;
          }
          if (!current()) return;
          activity();
          sink.transcript(speaker, text, timing);
        },
        interrupt() {
          if (!current()) return;
          activity();
          sink.interrupt();
        },
        end(failed, reason) {
          if (!current()) return;
          close();
          sink.end(failed, reason);
        },
        questionCursor: () => (current() ? sink.questionCursor?.() : undefined),
        missedSpeech: () => {
          if (current()) sink.missedSpeech?.();
        },
        canOfferDraft: (text) => current() && !!sink.canOfferDraft?.(text),
      },
      current,
    );
    if (!current()) return connection.close();
    active = connection;
    drain();
  }

  await connect();
  return {
    write: (pcm) => deliver({ pcm }),
    ...(active?.text && { text: (text: string) => deliver({ text }) }),
    notify: (notice) => deliver({ notice }),
    close,
  };
}
