import type { RequestHandler } from 'express';
import multer from 'multer';
import {
  VOICE_CLONE_MAX_FILE_BYTES,
  VOICE_CLONE_MAX_FILES,
  VOICE_CLONE_MAX_FIELD_BYTES,
} from '../../../requests/voice/CloneVoiceRequestSchema.js';
import { ConfigService } from '@gaia-framework/config';

class VoiceSamplesTooLarge extends Error {}

// One engine per request: the combined sample budget must not leak across users.
function boundedMemoryStorage(maxTotalBytes: number): multer.StorageEngine {
  let totalBytes = 0;
  return {
    _handleFile(req, file, callback) {
      const chunks: Buffer[] = [];
      let size = 0;
      let finished = false;
      const finish = (error?: Error) => {
        if (finished) return;
        finished = true;
        req.off('aborted', onAborted);
        if (error) callback(error);
        else callback(null, { buffer: Buffer.concat(chunks, size), size });
        chunks.length = 0;
      };
      const onAborted = () => finish(new Error('Voice upload aborted.'));
      req.once('aborted', onAborted);
      file.stream.on('data', (chunk: Buffer) => {
        if (finished) return;
        totalBytes += chunk.length;
        if (totalBytes > maxTotalBytes) {
          finish(new VoiceSamplesTooLarge('Voice samples exceed the combined upload limit.'));
          return;
        }
        size += chunk.length;
        chunks.push(chunk);
      });
      file.stream.once('error', finish);
      file.stream.once('end', () => finish());
    },
    _removeFile(_req, file, callback) {
      // Release buffers if another file or field made the multipart request invalid.
      file.buffer = Buffer.alloc(0);
      callback(null);
    },
  };
}

export function createVoiceCloneUpload(config: ConfigService): RequestHandler {
  const fileSize = Math.min(
    config.getOptionalNumber('ai.speech.cloning.maxFileBytes') ?? VOICE_CLONE_MAX_FILE_BYTES,
    VOICE_CLONE_MAX_FILE_BYTES,
  );
  const files = Math.min(
    config.getOptionalNumber('ai.speech.cloning.maxFiles') ?? VOICE_CLONE_MAX_FILES,
    VOICE_CLONE_MAX_FILES,
  );
  const maxTotalBytes = Math.min(
    config.getOptionalNumber('ai.speech.cloning.maxTotalBytes') ?? files * fileSize,
    files * fileSize,
  );
  return (req, res, next) => {
    if (!config.getBoolean('ai.speech.enableVoiceCloning')) {
      res.status(503).json({ error: 'Voice cloning is disabled on this server.' });
      return;
    }
    const upload = multer({
      storage: boundedMemoryStorage(maxTotalBytes),
      limits: { fileSize, files, fields: 5, fieldSize: VOICE_CLONE_MAX_FIELD_BYTES, parts: files + 5 },
    }).array('files', files);
    upload(req, res, error => {
      if (!error) { next(); return; }
      const tooLarge = error instanceof VoiceSamplesTooLarge ||
        (error instanceof multer.MulterError &&
          (error.code === 'LIMIT_FILE_SIZE' || (error.code === 'LIMIT_FILE_COUNT' && files < VOICE_CLONE_MAX_FILES)));
      res.status(tooLarge ? 413 : 400).json({
        error: tooLarge
          ? `Voice upload exceeds configured limits: ${files} files, ${fileSize} bytes per file, ${maxTotalBytes} combined sample bytes.`
          : 'Invalid voice sample upload.',
        code: tooLarge ? 'voice_upload_too_large' : 'voice_upload_invalid',
        retryable: false,
      });
    });
  };
}
