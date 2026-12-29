import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import PhotoGallery from './PhotoGallery';

describe('attachment preview', () => {
  it('names audio and video clips and keeps the attachments stable during upload', async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    const images = [
      { type: 'audio/wav', name: 'intro.wav', data: 'YQ==' },
      { type: 'video/mp4', name: 'scene.mp4', data: 'Yg==' },
    ];
    const { rerender } = render(<PhotoGallery images={images} onRemove={onRemove} disabled />);

    expect(screen.getByText('intro.wav')).toBeVisible();
    expect(screen.getByText('scene.mp4')).toBeVisible();
    expect(screen.getByLabelText('Video attachment 2')).toHaveAttribute('playsinline');
    const remove = screen.getByRole('button', { name: 'Remove attachment 2' });
    expect(remove.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    await user.click(remove);
    expect(onRemove).not.toHaveBeenCalled();

    rerender(<PhotoGallery images={images} onRemove={onRemove} />);
    await user.click(remove);
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each(['{Enter}', ' '])('opens with %s, closes with Escape and restores focus without removing the image', async key => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(<PhotoGallery images={[{ type: 'image/jpeg', data: 'fixture' }]} onRemove={onRemove} />);
    const preview = screen.getByRole('button', { name: 'Preview attachment 1' });
    preview.focus();
    await user.keyboard(key);
    expect(screen.getByRole('img', { name: 'Full-size view' })).toHaveAttribute('src', 'data:image/jpeg;base64,fixture');
    await user.keyboard('{Escape}');
    expect(preview).toHaveFocus();
    expect(onRemove).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Remove attachment 1' }));
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(0);
  });
});
