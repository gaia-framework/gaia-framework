export type Speaker = 'assistant' | 'user';
export type CallFailure = 'credits' | 'vertex-auth';
export type CaptionTiming = { at: number; archiveOnly?: boolean; pausedAnswerCursor?: number };
export type ClipMessage = {
  id: string;
  callId?: string;
  kind?: 'status' | 'speech';
  speaker: Speaker;
  text: string;
  at: string;
  clip: boolean;
};

export type CallEvent =
  | { type: 'audio'; pcm: string }
  | { type: 'interrupted' }
  | { type: 'error'; message: string }
  | (ClipMessage & { type: 'transcript' });

export interface AudioSink {
  ready(): void;
  questionCursor?(): number | undefined;
  missedSpeech?(): void;
  canOfferDraft?(text: string): boolean;
  sound(pcm: Buffer): void;
  transcript(speaker: Speaker, text: string, timing?: CaptionTiming): void;
  interrupt(): void;
  transportLost?(): void;
  end(failed: boolean, reason?: CallFailure): void;
}

export interface AudioConnection {
  /** Code can renew a quiet provider before accepting another utterance. */
  canRefresh?(): boolean;
  write(pcm: Buffer): void;
  text?(text: string): void;
  notify?(message: string): void;
  close(): void;
}

export function wave(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24);
  header.writeUInt32LE(48000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
