import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import ImageEditAttachments from './ImageEditAttachments';

const { getEditingCapabilities, listTools } = vi.hoisted(() => ({ getEditingCapabilities: vi.fn(), listTools: vi.fn() }));
const imageService = { getEditingCapabilities };
const toolService = { listTools };
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ imageService, toolService }) }));
const spark = { id: 'meta/muse-spark-1.3', providerModel: 'muse-spark-1.3', displayName: 'Muse Spark 1.3', type: 'llm', provider: 'meta', supportsTools: true } satisfies LLMInfo;
const images = [{ mediaId: 'saved', url: '/saved.png' }];
const props = { images, onRemove: vi.fn(), model: spark, editingEnabled: false };
const capabilities = { enabled: true, limits: { maxInputImages: 4 }, models: [{ id: 'openai/gpt-image-2' }] };

describe('Image edit attachments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEditingCapabilities.mockResolvedValue(capabilities);
    listTools.mockResolvedValue([{ functions: [{ name: 'edit_image' }] }]);
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it.each(['Nano Banana 2 Lite', 'Nano Banana 2', 'Nano Banana 2.1', 'Nano Banana Pro'])(
    'keeps %s native without querying tool editing even when enabled',
    name => {
      const model = { ...spark, id: name, displayName: name, supportsConversationalImageEditing: true };

      render(<ImageEditAttachments {...props} editingEnabled model={model} />);

      expect(screen.getByText(`Edit directly with ${name}`)).toBeVisible();
      expect(screen.getByText('Describe your changes. No editing tool needed.')).toBeVisible();
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      expect(getEditingCapabilities).not.toHaveBeenCalled();
      expect(listTools).not.toHaveBeenCalled();
    },
  );

  it('explains the off preference, deep-links to Tools, and retains the selected image', async () => {
    render(<ImageEditAttachments {...props} />);
    expect(await screen.findByText('Image Editing is off')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Settings → Tools' })).toHaveAttribute('href', '#settings/tools');
    expect(screen.getByRole('img', { name: 'Saved attachment 1' })).toHaveAttribute('src', '/saved.png');
    expect(screen.getByText(/You can still discuss this image/)).toBeVisible();
    expect(props.onRemove).not.toHaveBeenCalled();
  });

  it('distinguishes layer approval from ordinary edits without enabling the mask editor', async () => {
    listTools.mockResolvedValue([{ functions: [{ name: 'edit_image' }, { name: 'layerize_image' }] }]);
    const { rerender } = render(<ImageEditAttachments {...props} layeringEnabled />);

    expect(await screen.findByText('Layer separation is on')).toBeVisible();
    expect(screen.getByText(/GAIA will ask for approval first/)).toBeVisible();
    expect(screen.queryByText('Image Editing is off')).toBeNull();

    rerender(<ImageEditAttachments {...props} editingEnabled layeringEnabled />);
    expect(screen.getByText('Image editing and layers are on')).toBeVisible();

    rerender(<ImageEditAttachments {...props} layeringEnabled={false} />);
    expect(screen.getByText('Image Editing is off')).toBeVisible();
  });

  it('reacts to the tool preference without replacing references or changing the model', async () => {
    const { rerender } = render(<ImageEditAttachments {...props} />);
    await screen.findByText('Image Editing is off');
    rerender(<ImageEditAttachments {...props} editingEnabled />);
    expect(screen.getByText('Image Editing is on')).toBeVisible();
    expect(screen.getByText(/Muse Spark 1.3 can request an edit/)).toBeVisible();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Saved attachment 1' })).toBeVisible();
  });

  it.each([[4, 1], [1, 4]])('bounds all attached references by both the server (%i) and the editor (%i)', async (serverLimit, editorLimit) => {
    getEditingCapabilities.mockResolvedValue({ ...capabilities, limits: { maxInputImages: serverLimit }, defaultModel: 'paint', models: [
      { id: 'paint', displayName: 'Paint', supportsMask: true, maxInputImages: editorLimit },
      { id: 'ordinary', displayName: 'Ordinary edit', maxInputImages: 4 },
    ] });
    const { rerender } = render(<ImageEditAttachments {...props} editingEnabled onPaintedAreaChange={vi.fn()} />);
    expect(await screen.findByRole('button', { name: 'Select area' })).toBeVisible();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText('Image Editing is on')).not.toBeInTheDocument();
    rerender(<ImageEditAttachments {...props} editingEnabled additionalFiles={[{ type: 'image/jpeg' }]} onPaintedAreaChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Select area' })).not.toBeInTheDocument();
    expect(screen.getByText('Image Editing is on')).toBeVisible();
  });

  it.each(['disabled', 'empty', 'unregistered'])('does not claim editing is ready when the server is %s', async reason => {
    if (reason === 'disabled') getEditingCapabilities.mockResolvedValue({ ...capabilities, enabled: false });
    if (reason === 'empty') getEditingCapabilities.mockResolvedValue({ ...capabilities, models: [] });
    if (reason === 'unregistered') listTools.mockResolvedValue([]);
    render(<ImageEditAttachments {...props} editingEnabled />);
    expect(await screen.findByText('Image Editing is unavailable on this server')).toBeVisible();
    expect(screen.queryByText('Image Editing is on')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('recovers from a failed capability check without exposing the server error', async () => {
    getEditingCapabilities.mockRejectedValueOnce(new Error('private upstream details'));
    render(<ImageEditAttachments {...props} editingEnabled />);
    expect(await screen.findByText('Could not check image editing')).toBeVisible();
    expect(screen.queryByText(/private upstream details/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Image Editing is on')).toBeVisible();
  });

  it('bounds capability checks and ignores late success after timeout', async () => {
    vi.useFakeTimers();
    let resolve!: (value: unknown) => void;
    getEditingCapabilities.mockReturnValue(new Promise(r => { resolve = r; }));
    render(<ImageEditAttachments {...props} />);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText('Could not check image editing')).toBeVisible();
    expect(getEditingCapabilities.mock.calls[0][0].aborted).toBe(true);
    await act(async () => { resolve(capabilities); });
    expect(screen.getByText('Could not check image editing')).toBeVisible();
  });

  it('ignores stale checks when switching to native editing and preserves the attachment', async () => {
    let resolve!: (value: unknown) => void;
    getEditingCapabilities.mockReturnValue(new Promise(r => { resolve = r; }));
    const { rerender } = render(<ImageEditAttachments {...props} />);
    rerender(<ImageEditAttachments {...props} model={{ ...spark, id: 'native', displayName: 'Nano Banana 2', supportsConversationalImageEditing: true }} />);
    await act(async () => { resolve(capabilities); });
    expect(screen.getByText('Edit directly with Nano Banana 2')).toBeVisible();
    expect(screen.queryByText('Image Editing is off')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Saved attachment 1' })).toBeVisible();
    expect(getEditingCapabilities.mock.calls[0][0].aborted).toBe(true);
  });

  it('checks again when switching from native to tool editing', async () => {
    const { rerender } = render(<ImageEditAttachments {...props} model={{ ...spark, id: 'native', supportsConversationalImageEditing: true }} />);
    rerender(<ImageEditAttachments {...props} />);
    expect(await screen.findByText('Image Editing is off')).toBeVisible();
    expect(getEditingCapabilities).toHaveBeenCalledTimes(1);
  });

  it('does not claim unknown or non-tool models can edit and removes only the selected reference', async () => {
    const { rerender } = render(<ImageEditAttachments {...props} model={undefined} />);
    expect(screen.getByText('Choose a model to edit')).toBeVisible();
    rerender(<ImageEditAttachments {...props} model={{ ...spark, supportsTools: false }} />);
    expect(screen.getByText('This model does not support image-editing tools')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove saved image 1' }));
    await waitFor(() => expect(props.onRemove).toHaveBeenCalledWith('saved'));
    expect(getEditingCapabilities).not.toHaveBeenCalled();
  });
});
