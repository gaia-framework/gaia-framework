import { useCallback, useLayoutEffect, useRef } from 'react';
import { useServices } from './useServices';

/** Failed storage embeds use GAIA's private delivery endpoint, with URLs scoped to this view. */
export function useConversationImageRecovery(conversationId?: string | null) {
  const { mediaService } = useServices();
  const lifetime = useRef<AbortController | undefined>(undefined);
  const urls = useRef(new Map<string, string>());
  const pending = useRef(new Map<string, Promise<string | undefined>>());
  // A cached transcript may request its first image as soon as its child effects mount.
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const currentUrls = urls.current;
    const currentPending = pending.current;

    return () => {
      controller.abort();

      for (const url of currentUrls.values())
        URL.revokeObjectURL(url);

      currentUrls.clear();
      currentPending.clear();
    };
  }, [conversationId]);

  return useCallback(async (mediaId: string): Promise<string | undefined> => {
    const controller = lifetime.current;

    if (!controller || controller.signal.aborted)
      return;
    if (urls.current.has(mediaId))
      return urls.current.get(mediaId);
    if (pending.current.has(mediaId))
      return pending.current.get(mediaId);

    const request = (async () => {
      const response = await mediaService.downloadImage(mediaId, controller.signal);

      if (!response.ok)
        throw new Error('Image preview is unavailable.');

      const blob = await response.blob();
      controller.signal.throwIfAborted();

      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(blob.type) || blob.size > 40 * 1024 * 1024)
        throw new Error('Unsupported image preview.');

      const url = URL.createObjectURL(blob);
      urls.current.set(mediaId, url);

      return url;
    })();
    pending.current.set(mediaId, request);

    try {
      return await request;
    }
    finally {
      if (pending.current.get(mediaId) === request)
        pending.current.delete(mediaId);
    }
  }, [mediaService]);
}
