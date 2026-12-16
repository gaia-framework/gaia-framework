import type { GenerateVideoParams, GenerateMusicParams, GenerateVideoResponse, GenerateMusicResponse } from '@gaia-framework/browser-sdk';
import type { MediaService } from './MediaService';
import type { CreateNotificationRequest } from './NotificationService';

type CreateNotification = (request: CreateNotificationRequest) => Promise<unknown>;

interface Render {
  kind: 'video' | 'music';
  id: string;
  prompt: string;
  model?: string;
}

export class LibraryRenderService {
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

  generate(params: GenerateVideoParams, controller: AbortController, createNotification: CreateNotification) {
    return this.run('video', params, controller, createNotification, () => this.media.generateVideo(params, controller.signal));
  }

  generateMusic(params: GenerateMusicParams, controller: AbortController, createNotification: CreateNotification) {
    return this.run('music', params, controller, createNotification, () => this.media.generateMusic(params, controller.signal));
  }

  private async run<T extends GenerateMusicResponse | GenerateVideoResponse>(
    kind: Render['kind'], params: Pick<Render, 'prompt' | 'model'>, controller: AbortController,
    createNotification: CreateNotification, submit: () => Promise<T>,
  ) {
    const label = kind === 'video' ? 'Video' : 'Music';
    const render = { kind, id: crypto.randomUUID(), prompt: params.prompt, model: params.model };
    this.controllers.add(controller);
    this.publish({ pending: [...this.snapshot.pending, render], notice: '' });

    try {
      const response = await submit();
      const saved = response.media[0];
      if (!saved) throw new Error(`The server returned no saved ${kind}. Check the Media Library before trying again.`);
      this.publish({ revision: this.snapshot.revision + 1 });
      if (!response.completionNotified) {
        void this.notify({
          type: `media.${kind}_saved`, title: `${label} saved`, preview: params.prompt.slice(0, 160),
          sourceType: 'media', sourceId: saved.id,
          action: { type: 'open_url', label: kind === 'video' ? 'View video' : 'Listen', href: `/library?${kind}=` + encodeURIComponent(saved.id) },
        }, controller.signal, createNotification);
      }
      return response;
    } catch (error) {
      const connectionLost = error instanceof TypeError ||
        (error instanceof DOMException && ['NetworkError', 'TimeoutError', 'AbortError'].includes(error.name));
      if (!controller.signal.aborted && connectionLost) {
        const message = `Connection lost while waiting for the ${kind}. Check your Media Library and notifications before generating again.`;
        this.publish({ notice: message });
        throw new Error(message, { cause: error });
      }
      if (!controller.signal.aborted) {
        const detail = error instanceof Error ? error.message : 'Check the Media Library before trying again.';
        this.publish({ notice: detail });
        const notified = error instanceof Error && 'completionNotified' in error && error.completionNotified === true;
        if (!notified) {
          void this.notify({
            type: `media.${kind}_failed`, title: `${label} generation needs attention`, preview: detail,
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
