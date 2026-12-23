import { fireEvent, render, screen } from '@testing-library/react';
import type { ImageGenerationModelInfo } from '@gaia-framework/browser-sdk';
import { expect, it, vi } from 'vitest';
import LayerSetup from './LayerSetup';
import { layerChoices } from './layerModels';

const model = (id: string, layerization?: 'design' | 'text'): ImageGenerationModelInfo => ({
  id, provider: id.split('/')[0], type: 'image', displayName: id, providerModel: id,
  capabilities: { supportsLayerEditor: true, layerization },
});

const original = model('google/nano-banana-3');
const design = model('ideogram/ideogram-4-6', 'design');
const text = model('ideogram/ideogram-3', 'text');
const catalog = [original, design, text, model('ideogram/other')];
const upload = { mimeType: 'image/png', generationModel: null };

it('prefers design on uploads and Ideogram images while retaining original Nano Banana 3 routing', () => {
  expect(layerChoices(upload, catalog)).toEqual([design, text]);
  expect(layerChoices({ ...upload, generationModel: 'ideogram/other' }, catalog)).toEqual([design, text]);
  expect(layerChoices({ ...upload, generationModel: original.id }, catalog)).toEqual([original, design, text]);
  expect(layerChoices(upload, [original])).toEqual([]);
  expect(layerChoices({ mimeType: 'image/gif' }, catalog)).toEqual([]);
});

it('only sends design options when a design extractor is chosen', () => {
  const prepare = vi.fn();
  render(<LayerSetup models={catalog.slice(0, 3)} busy="" disabled={false} onPrepare={prepare} />);
  const submit = screen.getByRole('button', { name: 'Prepare layers' });
  const select = screen.getByLabelText('Layer model');

  fireEvent.click(submit);
  expect(prepare).toHaveBeenLastCalledWith({});
  fireEvent.change(select, { target: { value: design.id } });
  fireEvent.change(screen.getByLabelText(/Layer instructions/), { target: { value: '  Keep shadows  ' } });
  fireEvent.click(screen.getByLabelText('Make detected text editable'));
  fireEvent.click(submit);
  expect(prepare).toHaveBeenLastCalledWith({ model: design.id, editableText: false, prompt: 'Keep shadows' });

  fireEvent.change(select, { target: { value: text.id } });
  expect(screen.queryByLabelText(/Layer instructions/)).toBeNull();
  fireEvent.click(submit);
  expect(prepare).toHaveBeenLastCalledWith({ model: text.id });
});
