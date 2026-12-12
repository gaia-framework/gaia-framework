import { describe, expect, it, vi } from 'vitest';
import type { MediaService } from './MediaService';
import { VideoRenderService } from './VideoRenderService';

describe('library video completion', () => {
  const params = { prompt: 'Animate the lamp' };

  it('leaves a transport failure unconfirmed and never retries the render', async () => {
    const generateVideo = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const render = new VideoRenderService({ generateVideo } as unknown as MediaService);
    const notify = vi.fn();

    await expect(render.generate(params, new AbortController(), notify)).rejects.toThrow('Connection lost');

    expect(render.getSnapshot().notice).toContain('Check your Media Library');
    expect(generateVideo).toHaveBeenCalledTimes(1);
    expect(notify).not.toHaveBeenCalled();
  });

  it('accepts server delivery and still notifies for a legacy response', async () => {
    const result = { media: [{ id: 'clip' }], videos: [] };
    const generateVideo = vi.fn()
      .mockResolvedValueOnce({ ...result, completionNotified: true })
      .mockResolvedValueOnce(result);
    const render = new VideoRenderService({ generateVideo } as unknown as MediaService);
    const notify = vi.fn();
    await render.generate(params, new AbortController(), notify);
    expect(notify).not.toHaveBeenCalled();

    await render.generate(params, new AbortController(), notify);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'clip' }));
  });
});
