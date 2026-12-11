import type { GenerateVideoParams } from '@gaia-framework/browser-sdk';
import type { MediaService } from './MediaService';
import type { CreateNotificationRequest } from './NotificationService';

type CreateNotification = (request: CreateNotificationRequest) => Promise<unknown>;

interface Render {
  id: string;
  prompt: string;
  model?: string;
}

export class VideoRenderService {
  private readonly listeners = new Set<() => void>();
  private readonly controllers = new Set<AbortController>();
  private snapshot = { pending: [] as Render[], revision: 0, notice: '' };

  constructor(private readonly media: MediaService) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(update: Partial<typeof this.snapshot>) {
    this.snapshot = { ...this.snapshot, ...update };
    this.listeners.forEach(listener => listener());
  }

  dispose() {
    this.controllers.forEach(controller => controller.abort());
  }

  private async notify(request: CreateNotificationRequest, signal: AbortSignal, createNotification: CreateNotification) {
    try {
      if (!signal.aborted) await createNotification(request);
    } catch {
      if (!signal.aborted) this.publish({ notice: request.title + '. The notification could not be delivered.' });
    }
  }

  async generate(params: GenerateVideoParams, controller: AbortController, createNotification: CreateNotification) {
    const render = { id: crypto.randomUUID(), prompt: params.prompt, model: params.model };
    this.controllers.add(controller);
    this.publish({ pending: [...this.snapshot.pending, render], notice: '' });

    try {
      const response = await this.media.generateVideo(params, controller.signal);
      const saved = response.media[0];
      if (!saved) throw new Error('The server returned no saved video. Check the Media Library before trying again.');
      this.publish({ revision: this.snapshot.revision + 1 });
      if (!response.completionNotified) {
        void this.notify({
          type: 'media.video_saved', title: 'Video saved', preview: params.prompt.slice(0, 160),
          sourceType: 'media', sourceId: saved.id,
          action: { type: 'open_url', label: 'View video', href: '/library?video=' + encodeURIComponent(saved.id) },
        }, controller.signal, createNotification);
      }
      return response;
    } catch (error) {
      const connectionLost = error instanceof TypeError ||
        (error instanceof DOMException && ['NetworkError', 'TimeoutError', 'AbortError'].includes(error.name));
      if (!controller.signal.aborted && connectionLost) {
        const message = 'Connection lost while waiting for the video. Check your Media Library and notifications before generating again.';
        this.publish({ notice: message });
        throw new Error(message, { cause: error });
      }
      if (!controller.signal.aborted) {
        const detail = error instanceof Error ? error.message : 'Check the Media Library before trying again.';
        this.publish({ notice: detail });
        const notified = error instanceof Error && 'completionNotified' in error && error.completionNotified === true;
        if (!notified) {
          void this.notify({
            type: 'media.video_failed', title: 'Video generation needs attention', preview: detail,
            action: { type: 'open_url', label: 'Open library', href: '/library' },
          }, controller.signal, createNotification);
        }
      }
      throw error;
    } finally {
      this.controllers.delete(controller);
      this.publish({ pending: this.snapshot.pending.filter(item => item.id !== render.id) });
    }
  }
}
