import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import ToolResultMedia from './ToolResultMedia';

const { getMedia, downloadImage, readOriginalImage, saveOriginalImage } = vi.hoisted(() => ({
  getMedia: vi.fn(), downloadImage: vi.fn(), readOriginalImage: vi.fn(), saveOriginalImage: vi.fn(),
}));
const service = vi.hoisted(() => ({ listImageModels: vi.fn().mockResolvedValue({ models: [] }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ mediaService: { ...service, getMedia, downloadImage } }) }));
vi.mock('../../../utils/downloadOriginalImage', () => ({ readOriginalImage, saveOriginalImage }));
const output = (url: string, mediaId = 'edited') => ({ images: [{ type: 'image', mediaId, url, fileName: 'edited.png', mimeType: 'image/png' }] });

describe('Tool image delivery stability', () => {
  beforeEach(() => vi.clearAllMocks());

  it('retains video DOM identity and loaded delivery across metadata rotation; recovers only once', async () => {
    const video = (url: string) => ({
      videos: [{
        type: 'video',
        mediaId: 'video-1',
        url,
        mimeType: 'video/mp4',
        fileName: 'video.mp4',
      }],
    });
    getMedia.mockResolvedValue({ signedUrl: '/video-recovered.mp4' });
    const { rerender } = render(<ToolResultMedia value={video('/video-initial.mp4')} />);
    const preview = screen.getByLabelText('Generated video');

    rerender(<ToolResultMedia value={video('/video-final.mp4')} />);
    expect(screen.getByLabelText('Generated video')).toBe(preview);
    expect(preview).toHaveAttribute('src', '/video-initial.mp4');
    expect(screen.getByRole('link')).toHaveAttribute('href', '/video-final.mp4');

    fireEvent.error(preview);
    await waitFor(() => expect(preview).toHaveAttribute('src', '/video-recovered.mp4'));
    fireEvent.error(preview);
    expect(getMedia).toHaveBeenCalledTimes(1);
  });

  it('only offers prepared layers for an unambiguous receipt and never triggers a paid fallback', () => {
    const first = output('/first.png', 'first');
    const second = output('/second.png', 'second');
    const receipt = { ...first, layerDocumentId: 'prepared' };
    const { rerender } = render(<ToolResultMedia value={receipt} imageResult="layered" />);
    expect(screen.getByRole('button', { name: 'Open layers' })).toBeEnabled();

    for (const value of [first, { ...receipt, layerDocumentId: 'bad/id' },
      { ...receipt, images: [...first.images, ...second.images] }]) {
      rerender(<ToolResultMedia value={value} imageResult="layered" />);
      expect(screen.queryByRole('button', { name: /layers/i })).toBeNull();
    }
    expect(service.listImageModels).not.toHaveBeenCalled();
  });

  it('keeps signed original downloads for unsupported runtime image output', () => {
    const value = output('/original');
    value.images[0].mimeType = 'image/avif';
    render(<ToolResultMedia value={value} />);
    const link = screen.getByRole('link', { name: 'Download edited.png' });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(downloadImage).not.toHaveBeenCalled();
    expect(link).toHaveAttribute('href', '/original');
  });

  it('downloads GIF originals through authenticated media and does not offer animated edit input', async () => {
    const value = output('/animation.gif');
    value.images[0].mimeType = 'image/gif';
    value.images[0].fileName = 'animation.gif';
    const response = new Response('gif');
    const blob = new Blob(['gif'], { type: 'image/gif' });
    downloadImage.mockResolvedValue(response);
    readOriginalImage.mockResolvedValue({ blob, fileName: 'animation.gif' });
    render(<MemoryRouter><ToolResultMedia value={value} /></MemoryRouter>);
    expect(screen.queryByRole('button', { name: 'Use for edit' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Download animation.gif' }));
    await waitFor(() => expect(saveOriginalImage).toHaveBeenCalledWith(blob, 'animation.gif'));
    expect(downloadImage).toHaveBeenCalledTimes(1);
  });

  it.each(['generated', 'edited'] as const)('keeps the %s preview when final delivery rotates its URL, but updates downloads', (imageResult) => {
    const { rerender } = render(<ToolResultMedia value={output('/image.png?signature=initial')} imageResult={imageResult} />);
    const preview = screen.getByRole('img');
    fireEvent.load(preview);
    rerender(<ToolResultMedia value={output('/image.png?signature=final')} imageResult={imageResult} />);
    expect(screen.getByRole('img')).toBe(preview);
    expect(preview).toHaveAttribute('src', '/image.png?signature=initial');
    expect(screen.getByRole('link', { name: 'Download edited.png' })).toHaveAttribute('href', '/image.png?signature=final');
    expect(getMedia).not.toHaveBeenCalled();
  });

  it('refreshes failed delivery once and does not loop on a broken refreshed image', async () => {
    getMedia.mockResolvedValue({ signedUrl: '/image.png?signature=recovered' });
    render(<ToolResultMedia value={output('/expired.png')} />);
    fireEvent.error(screen.getByRole('img'));
    await waitFor(() => expect(screen.getByRole('img')).toHaveAttribute('src', '/image.png?signature=recovered'));
    fireEvent.error(screen.getByRole('img'));
    expect(getMedia).toHaveBeenCalledTimes(1);
  });

  it('does not retain an old image when the canonical media ID changes', () => {
    const { rerender } = render(<ToolResultMedia value={output('/first.png')} />);
    const original = screen.getByRole('img');
    rerender(<ToolResultMedia value={output('/second.png', 'different-image')} />);
    expect(screen.getByRole('img')).not.toBe(original);
    expect(screen.getByRole('img')).toHaveAttribute('src', '/second.png');
  });

  it('coalesces download clicks, resolves the media ID and saves original bytes without remounting', async () => {
    let complete!: (value: Response) => void;
    downloadImage.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const blob = new Blob(['original'], { type: 'image/webp' });
    readOriginalImage.mockResolvedValue({ blob, fileName: 'edited.webp' });
    render(<ToolResultMedia value={output('/old.png')} />);
    const preview = screen.getByRole('img');
    const download = screen.getByRole('link', { name: 'Download edited.png' });
    fireEvent.click(download);
    fireEvent.click(download);
    expect(downloadImage).toHaveBeenCalledTimes(1);
    expect(download).toHaveAttribute('aria-disabled', 'true');
    const response = new Response('original');
    complete(response);
    await waitFor(() => expect(saveOriginalImage).toHaveBeenCalledWith(blob, 'edited.webp'));
    expect(readOriginalImage).toHaveBeenCalledWith(response, 'edited.png', expect.any(AbortSignal));
    expect(screen.getByRole('img')).toBe(preview);
    expect(preview).toHaveAttribute('src', '/old.png');
    expect(download).not.toHaveAttribute('aria-disabled');
  });

  it('aborts pending metadata on unmount and never saves a late response', async () => {
    let complete!: (value: Response) => void;
    downloadImage.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const { unmount } = render(<ToolResultMedia value={output('/old.png')} />);
    fireEvent.click(screen.getByRole('link', { name: 'Download edited.png' }));
    const signal = downloadImage.mock.calls[0][1] as AbortSignal;
    unmount();
    expect(signal.aborted).toBe(true);
    complete(new Response('late'));
    await Promise.resolve();
    expect(readOriginalImage).not.toHaveBeenCalled();
    expect(saveOriginalImage).not.toHaveBeenCalled();
  });

  it('reports failed downloads without retrying or navigating away', async () => {
    downloadImage.mockRejectedValue(new Error('Forbidden'));
    render(<ToolResultMedia value={output('/old.png')} />);
    fireEvent.click(screen.getByRole('link', { name: 'Download edited.png' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not download this image');
    expect(downloadImage).toHaveBeenCalledTimes(1);
    expect(saveOriginalImage).not.toHaveBeenCalled();
  });
});
