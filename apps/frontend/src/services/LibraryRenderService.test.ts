import { describe, expect, it, vi } from 'vitest';
import type { MediaService } from './MediaService';
import { LibraryRenderService } from './LibraryRenderService';

it('tracks music in the background and avoids double notifications after server delivery', async () => {
  const generateMusic = vi.fn().mockResolvedValue({ media: [{ id: 'track' }], completionNotified: true });
  const render = new LibraryRenderService({ generateMusic } as unknown as MediaService);
  const notify = vi.fn();
  const completion = render.generateMusic({ prompt: 'Jazz' }, new AbortController(), notify);
  expect(render.getSnapshot().pending[0].kind).toBe('music');
  await completion;
  expect(render.getSnapshot().pending).toHaveLength(0);
  expect(render.getSnapshot().revision).toBe(1);
  expect(notify).not.toHaveBeenCalled();
});

describe('library video completion', () => {
  const params = { prompt: 'Animate the lamp' };

  it('leaves a transport failure unconfirmed and never retries the render', async () => {
    const generateVideo = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const render = new LibraryRenderService({ generateVideo } as unknown as MediaService);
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
    const render = new LibraryRenderService({ generateVideo } as unknown as MediaService);
    const notify = vi.fn();
    await render.generate(params, new AbortController(), notify);
    expect(notify).not.toHaveBeenCalled();

    await render.generate(params, new AbortController(), notify);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ sourceId: 'clip' }));
  });
});
