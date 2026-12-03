import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PhotoViewer from './PhotoViewer';

describe('PhotoViewer', () => {
  it('keeps the backdrop separate from navigation and image controls', () => {
    const onClose = vi.fn();
    const onNext = vi.fn();
    render(<PhotoViewer images={['first', 'second']} currentIndex={0}
      onClose={onClose} onPrev={vi.fn()} onNext={onNext} />);
    const next = screen.getByRole('button', { name: 'Next' });
    expect(next.parentElement?.closest('button,[role="button"]')).toBeNull();
    fireEvent.keyDown(next, { key: 'Enter' });
    fireEvent.click(next);
    fireEvent.click(screen.getByRole('img', { name: 'Image 1' }));
    expect(onNext).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Image viewer' });
    const backdrop = dialog.parentElement?.querySelector('.MuiBackdrop-root');
    if (!backdrop) throw new Error('Missing photo viewer backdrop');
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('reports the failed image index so its signed URL can be refreshed', () => {
    const onImageError = vi.fn();

    render(
      <PhotoViewer
        images={['https://example.test/first', 'https://example.test/second']}
        currentIndex={1}
        onClose={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onImageError={onImageError}
      />,
    );

    fireEvent.error(screen.getByAltText('Image 2'));

    expect(onImageError).toHaveBeenCalledOnce();
    expect(onImageError).toHaveBeenCalledWith(1);
  });

  it('reports successful delivery so a future expiration may refresh again', () => {
    const onImageLoad = vi.fn();

    render(
      <PhotoViewer
        images={['https://example.test/first']}
        currentIndex={0}
        onClose={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        onImageLoad={onImageLoad}
      />,
    );

    fireEvent.load(screen.getByAltText('Image 1'));

    expect(onImageLoad).toHaveBeenCalledWith(0);
  });
});
