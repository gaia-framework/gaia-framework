import { SpeechSynthesisError } from '../../../../domain/errors/SpeechSynthesisError.js';

/** RIFF chunks may include metadata and padding before or after the samples. */
function readWaveBlockAlignment(
  audio: Buffer,
  start: number,
  size: number,
  previousAlignment: number,
): number {
  if (size < 16 || previousAlignment) throw new SpeechSynthesisError('invalid_output');
  const channels = audio.readUInt16LE(start + 2);
  const rate = audio.readUInt32LE(start + 4);
  const alignment = audio.readUInt16LE(start + 12);
  if (!channels || !rate || !alignment || !audio.readUInt16LE(start))
    throw new SpeechSynthesisError('invalid_output');
  return alignment;
}

export function validateWave(audio: Buffer): void {
  const invalid = () => new SpeechSynthesisError('invalid_output');
  if (
    audio.length < 44 ||
    audio.toString('ascii', 0, 4) !== 'RIFF' ||
    audio.toString('ascii', 8, 12) !== 'WAVE' ||
    audio.readUInt32LE(4) + 8 !== audio.length
  )
    throw invalid();
  let offset = 12;
  let blockAlign = 0;
  let sampleBytes = 0;
  while (offset < audio.length) {
    if (offset + 8 > audio.length) throw invalid();
    const id = audio.toString('ascii', offset, offset + 4);
    const size = audio.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > audio.length) throw invalid();
    if (id === 'fmt ') {
      blockAlign = readWaveBlockAlignment(audio, start, size, blockAlign);
    }
    if (id === 'data') sampleBytes += size;
    offset = start + size + (size % 2);
  }
  if (offset !== audio.length || !blockAlign || !sampleBytes || sampleBytes % blockAlign)
    throw invalid();
}
