import { useEffect, useRef, useState } from 'react';
import { useServices } from '../useServices';

export function useMessageAudioExport(sessionId: string, entryId?: string) {
  const { realtimeService } = useServices();
  const request = useRef<AbortController | undefined>(undefined);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setError(undefined);

    return () => request.current?.abort();
  }, [sessionId, entryId]);

  const save = async () => {
    if (!entryId || request.current)
      return;

    const controller = new AbortController();
    request.current = controller;
    setExporting(true);
    setError(undefined);

    try {
      // Message clips have a server/SDK-enforced five-minute maximum; calls use streaming ZIP export.
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      const stream = new WritableStream<Uint8Array>({
        write: bytes => {
          chunks.push(Uint8Array.from(bytes));
        }
      });

      await realtimeService.exportEntryRecording(sessionId, entryId, stream, controller.signal);

      controller.signal.throwIfAborted();
      const url = URL.createObjectURL(new Blob(chunks, { type: 'audio/wav' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'gaia-message.wav';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!controller.signal.aborted)
        setError('This reply isn’t available separately right now. Check Call recordings & export for saved GAIA audio.');
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setExporting(false);
      }
    }
  };

  return { save, exporting, error };
}
