import { useEffect, useState } from 'react';
import { Button } from 'react-bootstrap';
import type { ImageEditingCapabilities, ImageGenerationModelInfo, MediaDto } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { formatBytes } from './mediaPresentation';
import { ReferenceUploads, useReferenceUploads } from './ReferenceUploads';
import SavedMediaPicker from './SavedMediaPicker';
import { VideoReferenceList } from './VideoReferenceList';
import { useReferenceTags } from './referenceTags';

type Editor = ImageEditingCapabilities['models'][number];

function tooLarge(item: MediaDto, limits: ImageEditingCapabilities['limits']) {
  const dimensions = item.resolution;
  return item.fileSize > limits.maxInputBytes ||
    !!dimensions && dimensions.width * dimensions.height > limits.maxInputPixels;
}

function problem(items: MediaDto[], editor: Editor | undefined, limits?: ImageEditingCapabilities['limits']) {
  if (!items.length) return '';
  if (!editor || !limits) return 'Switch back to an image editor or remove the references.';
  const maximum = Math.min(editor.maxInputImages, limits.maxInputImages);
  if (items.length > maximum) return `Choose up to ${maximum} images for this editor.`;
  if (items.some(item => !editor.inputFormats.includes(item.mimeType))) return 'Choose a supported image format.';
  if (items.some(item => tooLarge(item, limits))) {
    return `Use images up to ${formatBytes(limits.maxInputBytes)} and ${limits.maxInputPixels.toLocaleString()} pixels each.`;
  }
  if (items.reduce((sum, item) => sum + item.fileSize, 0) > limits.maxTotalInputBytes) {
    return `Keep references within ${formatBytes(limits.maxTotalInputBytes)} in total.`;
  }
  return '';
}

export type ImageStart = { media: MediaDto; model: ImageGenerationModelInfo };

export function useImageEditors(models: ImageGenerationModelInfo[]) {
  const { imageService } = useServices();
  const enabled = models.some(model => model.capabilities?.referenceTagPrefix);
  const [capabilities, setCapabilities] = useState<ImageEditingCapabilities>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    setFailed(false);
    void imageService.getEditingCapabilities(request.signal).then(data => {
      if (!request.signal.aborted) setCapabilities(data);
    }).catch(() => {
      if (!request.signal.aborted) setFailed(true);
    });
    return () => request.abort();
  }, [enabled, attempt, imageService]);

  const limits = capabilities?.limits;

  function forModel(model: string, prefix?: string) {
    if (!prefix || !capabilities?.enabled || !limits?.maxInputImages || !limits.maxOutputImages) return;
    return capabilities.models.find(candidate => candidate.id === model && candidate.capabilities?.referenceTagPrefix === prefix
      && candidate.maxInputImages > 0 && candidate.maxOutputImages > 0);
  }

  function forMedia(media: MediaDto): ImageStart | undefined {
    if (media.type !== 'image' || !capabilities?.enabled || (media.status && media.status !== 'ready')) return;
    const model = models.find(candidate => {
      const editor = forModel(candidate.id, candidate.capabilities?.referenceTagPrefix);
      return editor && !problem([media], editor, limits);
    });
    return model && { media, model };
  }

  return { limits, forModel, forMedia, loading: !capabilities && !failed, failed, retry: () => setAttempt(value => value + 1) };
}

export function useImageReferences({
  model, prefix, editors, initial, busy, prompt, onPrompt, onUploaded,
}: Readonly<{
  model: string;
  prefix?: string;
  editors: ReturnType<typeof useImageEditors>;
  initial?: MediaDto;
  busy: boolean;
  prompt: string;
  onPrompt: (value: string) => void;
  onUploaded: (item: MediaDto) => void;
}>) {
  const [items, setItems] = useState<MediaDto[]>(() => initial ? [initial] : []);
  const { limits, loading, failed, retry } = editors;
  const editor = editors.forModel(model, prefix);
  const maxInputs = editor && limits ? Math.min(limits.maxInputImages, editor.maxInputImages) : 0;
  const maxOutputs = editor && limits ? Math.min(limits.maxOutputImages, editor.maxOutputImages) : 0;
  const labels = (name?: string, selection = items) => name ? selection.map((_, index) => name + (index + 1)) : undefined;
  const tags = useReferenceTags(items, labels(prefix), prompt, onPrompt, 'image');
  const remaining = Math.max(0, maxInputs - items.length);

  function add(item: MediaDto) {
    setItems(current => current.some(media => media.id === item.id) ? current : [...current, item]);
  }

  const uploads = useReferenceUploads({
    selected: items, slots: { image: remaining }, disabled: !editor || busy, onAdd: add, onUploaded,
  });
  const error = problem(items, editor, limits) || tags.error ||
    (items.length && prompt.trim().length > 16_000 ? 'Shorten the edit prompt to 16,000 characters.' : '');

  function remove(index: number) {
    const next = items.filter((_, i) => i !== index);
    tags.reassign(labels(prefix, next), next);
    setItems(next);
  }

  return {
    editor, items, maxInputs, maxOutputs, tags, error, remaining, uploads, add, loading: !!prefix && loading, failed: !!prefix && failed, retry,
    remove, switchModel: (nextPrefix?: string) => tags.reassign(labels(nextPrefix)),
  };
}

export function ImageReferences({ references, sources, loadingSources, more }: Readonly<{
  references: ReturnType<typeof useImageReferences>;
  sources: MediaDto[];
  loadingSources: boolean;
  more?: () => void;
}>) {
  const { editor, items, tags, uploads, maxInputs, remaining, loading, failed, retry } = references;
  if (loading) return <small role="status">Checking image editing…</small>;
  if (failed) return (
    <small role="alert">
      Could not check editing support. <Button type="button" size="sm" variant="link" onClick={retry}>Try again</Button>
    </small>
  );
  if (!editor && !items.length) return null;

  return (
    <section className="video-references" aria-label="Image references">
      {editor && <ReferenceUploads uploads={uploads} />}
      <VideoReferenceList
        items={items.map((media, key) => ({ media, key, role: 'reference' }))}
        tags={tags.tags} onInsert={tags.insert}
        onRemove={key => {
          references.remove(key);
          uploads.clearError();
        }}
      />
      {editor && (
        <>
          <SavedMediaPicker
            label="Reference images (optional)" placeholder="Search saved images"
            options={sources.filter(item => editor.inputFormats.includes(item.mimeType))}
            loading={loadingSources} disabled={uploads.uploading || !remaining}
            unavailable={item => items.some(source => source.id === item.id)}
            onSelect={item => { if (item) references.add(item); }}
          />
          {more && <Button type="button" size="sm" variant="link" disabled={loadingSources} onClick={more}>Load more images</Button>}
          <small>
            {items.length ? 'Select a tag to insert it into the prompt. Edits save as new images.'
              : `Add up to ${maxInputs} images to edit or combine. Your originals stay in the library.`}
          </small>
        </>
      )}
    </section>
  );
}
