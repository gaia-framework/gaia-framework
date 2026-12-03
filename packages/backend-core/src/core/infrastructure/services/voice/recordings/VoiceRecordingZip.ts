import { Readable } from 'node:stream';
import { ZipFile } from 'yazl';
import type { VoiceRecordingExport } from '../../../../application/services/voice/recordings/VoiceRecordingExportService.js';

/** ZIP64-capable streaming export; WAV reads are lazy and respect downstream backpressure. */
export function createVoiceRecordingZip(recording: VoiceRecordingExport, signal: AbortSignal): Readable {
  const archive = new ZipFile();
  const output = archive.outputStream as Readable;
  let input: Readable | undefined;

  const abort = () => {
    input?.destroy();
    output.destroy(new Error('Recording export cancelled'));
  };

  signal.addEventListener('abort', abort, { once: true });
  output.once('close', () => {
    signal.removeEventListener('abort', abort);
    input?.destroy();
    recording.release();
  });
  archive.on('error', () => output.destroy(new Error('Recording export failed')));
  archive.addBuffer(Buffer.from(JSON.stringify(recording.manifest, null, 2)), 'manifest.json');
  archive.addBuffer(
    Buffer.from('GAIA recording snapshot\n\nOpen playlist.m3u in a media player to replay the recorded intervals in order.\n'
      + 'Intervals with recording disabled are omitted; no microphone audio is recovered from before opt-in.\n'
      + 'The manifest preserves gaps, partial/failed segments, canonical media IDs, and separate provider epochs.\n'
      + 'Times are relative to each provider epoch. They do not identify exact spoken words or what the listener heard.\n'
      + 'Stereo WAVs: microphone left, generated GAIA output right. Mono WAVs: generated GAIA output.\n'
      + 'Late recovery sources remain in the export with sourceOnly=true; message clips place them using provider timestamps.\n'
      + 'The sequential playlist skips recovery sources and unavailable files; consult manifest.json for completeness.\n'),
    'README.txt'
  );
  const files = recording.manifest.recordings.filter(segment => segment.file);
  archive.addBuffer(
    Buffer.from('#EXTM3U\n' + files.filter(segment => !segment.sourceOnly).map(segment => `#EXTINF:-1,Epoch ${segment.epoch} segment ${segment.index + 1}\n${segment.file}\n`).join('')),
    'playlist.m3u'
  );

  for (const segment of files) {
    // Deflated entries support streaming readers (including Android ZipInputStream)
    // that cannot delimit stored entries with trailing data descriptors.
    archive.addReadStreamLazy(segment.file!, { compressionLevel: 1 }, callback => {
      if (signal.aborted || output.destroyed) {
        callback(new Error('Recording export cancelled'), Readable.from([]));

        return;
      }

      void recording.read(segment).then(bytes => {
        if (signal.aborted || output.destroyed) {
          callback(new Error('Recording export cancelled'), Readable.from([]));

          return;
        }

        input = Readable.from([bytes]);
        callback(null, input);
      }).catch(() => callback(new Error('Recording segment unavailable'), Readable.from([])));
    });
  }

  archive.end();

  if (signal.aborted)
    abort();

  return output;
}
