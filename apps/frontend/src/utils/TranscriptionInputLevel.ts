/** Local signal diagnostics only: never filters audio or determines whether it is speech. */
export class TranscriptionInputLevel {
  samples = 0;
  hasSignal = false;
  level = 0;

  observe(pcm: Uint8Array): void {
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    let squares = 0;
    for (let offset = 0; offset + 1 < pcm.byteLength; offset += 2) {
      const sample = view.getInt16(offset, true);
      this.hasSignal ||= sample !== 0;
      squares += (sample / 32768) ** 2;
    }
    const count = Math.floor(pcm.byteLength / 2);
    this.samples += count;
    const db = count && squares ? 20 * Math.log10(Math.sqrt(squares / count)) : -60;
    this.level = Math.round(Math.max(0, Math.min(100, (db + 60) / 60 * 100)));
  }
}

export function transcriptionFailureMessage(code: string, message: string, input: TranscriptionInputLevel, receivedText: boolean): string {
  // Never reclassify authentication, network, quota, or an unfinished spoken transcript.
  if (code !== 'speech_finalization_timeout' || receivedText) return message;
  if (!input.samples) return 'No audio reached the connection. Check microphone access and the selected input, then try again.';
  if (!input.hasSignal) return 'No audio signal was detected. Check that your microphone is unmuted and the correct input is selected, or that your replay file contains audio.';
  return 'Audio was sent, but no speech transcript was returned before the deadline. Check your input and try speaking closer to the microphone. If this repeats, the provider may not be responding.';
}
