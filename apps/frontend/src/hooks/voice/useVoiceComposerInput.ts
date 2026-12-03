import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { voiceCallCoordinator } from '../../services/voice/VoiceCallCoordinator';
import { useServices } from '../useServices';
import { normalizeImageUrl } from '../../utils/imageUtils';

/** Only the admitted Live call may consume a draft. Ending it never falls through to a normal Run. */
export function useVoiceComposerInput(conversationId?: string | null) {
  const snapshot = useSyncExternalStore(voiceCallCoordinator.subscribe, voiceCallCoordinator.getInput);
  const call = snapshot?.conversationId === conversationId ? snapshot : undefined;
  const { realtimeService } = useServices();
  const lifetime = useRef<AbortController | undefined>(undefined);
  const operation = useRef<object | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setError(undefined);

    return () => controller.abort();
  }, [call?.sessionId, call?.ready, conversationId]);

  const send = async (text: string, files: Array<{ type: string; data: string }>, references: string[]) => {
    const controller = lifetime.current;

    if (!call?.ready || !call.sessionId || !controller || controller.signal.aborted || operation.current)
      return false;

    const request = {};
    operation.current = request;
    setBusy(true);
    setError(undefined);

    try {
      if (files.length + references.length > 4)
        throw new Error('Attach up to four images per message.');

      const images = files.map(file => file.type.startsWith('image/') && !file.data.startsWith('data:')
        ? `data:${file.type};base64,${file.data}`
        : normalizeImageUrl(file.data, file.type));

      if (images.some(data => {
        const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
        const bytes = (data.length - data.indexOf(',') - 1) * 3 / 4 - padding;

        return !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data) || bytes > 8 * 1024 * 1024;
      })) {
        throw new Error('Use PNG, JPEG, or WebP images up to 8 MiB each during a call.');
      }

      const mediaIds = [...references];

      for (const data of images) {
        controller.signal.throwIfAborted();
        mediaIds.push((await realtimeService.uploadVoiceImage(call.sessionId, data, controller.signal)).mediaId);
      }

      controller.signal.throwIfAborted();

      if (voiceCallCoordinator.getInput()?.sessionId !== call.sessionId)
        return false;

      await call.sendText(text, mediaIds);

      return !controller.signal.aborted;
    } catch (failure) {
      if (!controller.signal.aborted)
        setError((failure as { status?: number })?.status === 413
          ? 'The image upload was rejected as too large. Your draft is still here. Try a smaller image.'
          : failure instanceof Error ? failure.message : 'Voice input could not be sent.');

      return false;
    } finally {
      if (operation.current === request) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  };

  return {
    active: Boolean(call),
    ready: call?.ready === true,
    busy,
    error,
    send
  };
}
