import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import ComposerAttachments from './ComposerAttachments';

const { getEditingCapabilities, listTools } = vi.hoisted(() => ({ getEditingCapabilities: vi.fn(), listTools: vi.fn() }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({
  imageService: { getEditingCapabilities }, toolService: { listTools },
}) }));
const model = { id: 'test/model', displayName: 'Test model', provider: 'test', providerModel: 'model',
  type: 'llm', supportsTools: true } satisfies LLMInfo;
const files = [{ type: 'image/png', data: 'aW1hZ2Ux' }, { type: 'image/png', data: 'aW1hZ2Uy' }];
const images = [{ mediaId: 'saved-1', url: '/saved-1.png' }, { mediaId: 'saved-2', url: '/saved-2.png' }];

beforeEach(() => {
  vi.clearAllMocks();
  getEditingCapabilities.mockResolvedValue({ enabled: true, models: [{ id: 'test/editor' }] });
  listTools.mockResolvedValue([{ functions: [{ name: 'edit_image' }] }]);
});

describe('composer attachment integration', () => {
  it('retains the empty layout without mounting an image capability check', () => {
    const { container } = render(<ComposerAttachments files={[]} images={[]} model={model} editingEnabled
      onRemoveFile={vi.fn()} onRemoveImage={vi.fn()} />);
    expect(container.querySelector('.attachments-container')).toHaveClass('empty');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(getEditingCapabilities).not.toHaveBeenCalled();
  });

  it('previews audio and video in place and keeps their removal targets distinct', () => {
    const attached = [
      { type: 'audio/mpeg', data: 'YQ==', name: 'Memo.mp3' },
      { type: 'video/mp4', data: 'Yg==' },
    ];
    const onRemoveFile = vi.fn();
    render(<ComposerAttachments files={attached} images={[]} model={model} editingEnabled={false}
      onRemoveFile={onRemoveFile} onRemoveImage={vi.fn()} />);

    expect(screen.getByText('Memo.mp3')).toBeVisible();
    expect(screen.getByLabelText('Audio attachment 1')).toHaveAttribute('src', 'data:audio/mpeg;base64,YQ==');
    expect(screen.getByLabelText('Video attachment 2')).toHaveAttribute('src', 'data:video/mp4;base64,Yg==');
    expect(screen.queryByRole('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove attachment 1' }));
    expect(onRemoveFile).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('routes file indices and saved media IDs to their own removal callbacks', async () => {
    const onRemoveFile = vi.fn(); const onRemoveImage = vi.fn();
    const { container } = render(<ComposerAttachments files={files} images={images} model={model} editingEnabled
      onRemoveFile={onRemoveFile} onRemoveImage={onRemoveImage} />);
    expect(await screen.findByText('Image Editing is on')).toBeVisible();
    expect(screen.getAllByRole('img')).toHaveLength(4);
    fireEvent.click(container.querySelectorAll<HTMLButtonElement>('.photo-gallery .remove-button')[1]);
    expect(onRemoveFile).toHaveBeenCalledExactlyOnceWith(1);
    expect(onRemoveImage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove saved image 2' }));
    expect(onRemoveImage).toHaveBeenCalledExactlyOnceWith('saved-2');
    expect(onRemoveFile).toHaveBeenCalledTimes(1);
  });

  it('opens and closes the actual file preview without consuming either attachment kind', async () => {
    const onRemoveFile = vi.fn(); const onRemoveImage = vi.fn();
    render(<ComposerAttachments files={files} images={images} model={model} editingEnabled={false}
      onRemoveFile={onRemoveFile} onRemoveImage={onRemoveImage} />);
    await screen.findByText('Image Editing is off');
    fireEvent.click(screen.getByRole('img', { name: 'Attachment 2' }));
    expect(await screen.findByRole('dialog', { name: 'Image preview' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'Full-size view' })).toHaveAttribute('src', 'data:image/png;base64,aW1hZ2Uy');
    fireEvent.click(screen.getByRole('button', { name: 'Close image preview' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Image preview' })).not.toBeInTheDocument());
    expect(onRemoveFile).not.toHaveBeenCalled(); expect(onRemoveImage).not.toHaveBeenCalled();
    expect(screen.getAllByRole('img')).toHaveLength(4);
  });

  it('forwards changing model and edit preference while keeping the same saved references', async () => {
    const props = { files: [], images, model, editingEnabled: false, onRemoveFile: vi.fn(), onRemoveImage: vi.fn() };
    const { rerender } = render(<ComposerAttachments {...props} />);
    expect(await screen.findByText('Image Editing is off')).toBeVisible();
    rerender(<ComposerAttachments {...props} editingEnabled />);
    expect(await screen.findByText('Image Editing is on')).toBeVisible();
    rerender(<ComposerAttachments {...props} model={{ ...model, supportsConversationalImageEditing: true }} />);
    expect(screen.getByText('Edit directly with Test model')).toBeVisible();
    expect(screen.getByRole('img', { name: 'Saved attachment 2' })).toHaveAttribute('src', '/saved-2.png');
    expect(props.onRemoveFile).not.toHaveBeenCalled(); expect(props.onRemoveImage).not.toHaveBeenCalled();
  });
});
