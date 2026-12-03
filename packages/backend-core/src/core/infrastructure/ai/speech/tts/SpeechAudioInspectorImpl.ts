import { injectable } from 'inversify';
import { fileTypeFromBuffer } from 'file-type';
import type { SpeechAudioInspector } from '../../../../domain/ports/speech/SpeechAudioInspector.js';
import {
  MAX_SYNTHESIS_AUDIO_BYTES,
  type SpeechSynthesisResult,
} from '../../../../domain/models/speech/SpeechSynthesis.js';
import { SpeechSynthesisError } from '../../../../domain/errors/SpeechSynthesisError.js';

import { validateWave } from './WaveAudioValidation.js';

@injectable()
export class SpeechAudioInspectorImpl implements SpeechAudioInspector {
  async inspect(audio: Buffer): Promise<SpeechSynthesisResult> {
    if (!Buffer.isBuffer(audio) || !audio.length || audio.length > MAX_SYNTHESIS_AUDIO_BYTES) {
      throw new SpeechSynthesisError('invalid_output');
    }
    if (audio.subarray(0, 4).toString('ascii') === 'RIFF') {
      validateWave(audio);
      return { audio, mimeType: 'audio/wav', extension: 'wav' };
    }
    let format;
    try {
      format = await fileTypeFromBuffer(audio.subarray(0, 8192));
    } catch {
      throw new SpeechSynthesisError('invalid_output');
    }
    if (format?.mime.startsWith('audio/') || format?.mime === 'video/ogg') {
      return {
        audio,
        mimeType: format.mime === 'video/ogg' ? 'audio/ogg' : format.mime,
        extension: format.ext,
      };
    }
    // Recognizable non-audio is invalid; unknown custom formats retain a binary fallback.
    if (format || /^\s*[<{[]/.test(audio.subarray(0, 128).toString('utf8'))) {
      throw new SpeechSynthesisError('invalid_output');
    }
    return { audio, mimeType: 'application/octet-stream', extension: 'bin' };
  }
}
