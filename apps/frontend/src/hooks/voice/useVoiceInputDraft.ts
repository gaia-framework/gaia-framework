import { useCallback, useEffect, useRef, useState } from 'react';
import { useServices } from '../useServices';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function readImage(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    return Promise.reject(new Error('Use PNG, JPEG, or WebP images up to 8 MiB each.'));
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Unable to read the image.'));
    reader.readAsDataURL(file);
  });
}

/** Upload lifetime follows the logical call; no image bytes enter the realtime transport. */
export function useVoiceInputDraft(
  sessionId: string | undefined,
  ready: boolean,
  send: (text: string, imageMediaIds?: string[]) => Promise<void>
) {
  const { realtimeService } = useServices();
  const [text, setText] = useState('');
  const [images, setImages] = useState<Array<{ mediaId: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const lifetime = useRef<AbortController | undefined>(undefined);
  const operation = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    setText('');
    setImages([]);
    setError(undefined);
  }, [sessionId]);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    operation.current = undefined;
    setBusy(false);

    return () => controller.abort();
  }, [sessionId, ready]);

  const attach = useCallback(async (files: File[]) => {
    const controller = lifetime.current;

    if (!sessionId || !ready || operation.current || !controller || controller.signal.aborted)
      return;

    if (files.length + images.length > 4) {
      setError('Attach up to four images per message.');

      return;
    }

    operation.current = controller;
    setBusy(true);
    setError(undefined);

    try {
      for (const file of files) {
        const dataUrl = await readImage(file);
        controller.signal.throwIfAborted();
        const uploaded = await realtimeService.uploadVoiceImage(sessionId, dataUrl, controller.signal);

        if (controller.signal.aborted)
          return;

        setImages(current => [...current, { mediaId: uploaded.mediaId, name: file.name }]);
      }
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : 'Image upload failed.');
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }, [sessionId, ready, images.length, realtimeService]);

  const submit = useCallback(async () => {
    const controller = lifetime.current;

    if (!ready || operation.current || (!text.trim() && !images.length) || !controller || controller.signal.aborted)
      return;

    operation.current = controller;
    setBusy(true);
    setError(undefined);

    try {
      await send(text, images.map(image => image.mediaId));

      if (!controller.signal.aborted) {
        setText(current => current === text ? '' : current);
        setImages(current => current.filter(image => !images.some(sent => sent.mediaId === image.mediaId)));
      }
    } catch {
      if (!controller.signal.aborted)
        setError('Delivery was not confirmed. Check the conversation before sending again.');
    }
    finally {
      if (operation.current === controller) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }, [ready, text, images, send]);

  return {
    text,
    setText,
    images,
    busy,
    error,
    attach,
    submit,
    remove: (mediaId: string) => setImages(current => current.filter(image => image.mediaId !== mediaId))
  };
}
