import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Form, Modal, Spinner } from 'react-bootstrap';
import type { EditImageParams, GenerateImageParams, ImageGenerationModelInfo, MediaDto } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import SavedMediaPicker from './SavedMediaPicker';
import { ImageReferences, useImageReferences, type ImageStart, type useImageEditors } from './ImageReferences';
import { useTheme } from '../../hooks/useTheme';

type Props = {
  models: ImageGenerationModelInfo[];
  editors: ReturnType<typeof useImageEditors>;
  initialReference?: ImageStart;
  onClose: () => void;
  onGenerated: () => void;
  onUploaded?: () => void;
};

const operations = {
  upscale: { label: 'Upscale a saved image', action: 'Upscale image' },
  layers: { label: 'Separate raster layers', action: 'Separate layers' },
  cutout: { label: 'Isolate a subject', action: 'Create cutout' },
} as const;

function sizeIssue(value: string, caps: ImageGenerationModelInfo['capabilities']) {
  const limits = caps?.customSize;
  if (!value || value === 'auto' || !limits?.pixelRounding) return '';
  if (!/^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(value)) return 'Enter width and height in pixels, for example 1280x720.';

  const [width, height] = value.split('x').map(Number);
  if (Math.max(width, height) / Math.min(width, height) > limits.maxAspectRatio) {
    return `Choose an aspect ratio from 1:${limits.maxAspectRatio} to ${limits.maxAspectRatio}:1.`;
  }

  const step = limits.pixelRounding;
  const pixels = Math.ceil(width / step) * Math.ceil(height / step) * step ** 2;
  if (pixels < limits.minPixels || pixels > limits.maxPixels || Math.max(width, height) > limits.maxEdge) {
    return `Use ${limits.minPixels.toLocaleString()}–${limits.maxPixels.toLocaleString()} pixels. Each side rounds up to a multiple of ${step} for this check.`;
  }
  return '';
}

export default function ImageComposer({ models, editors, initialReference, onClose, onGenerated, onUploaded }: Readonly<Props>) {
  const { mediaService, imageService } = useServices();
  const { theme } = useTheme();
  const id = useId();
  const [modelId, setModelId] = useState(initialReference?.model.id ?? models[0]?.id ?? '');
  const [operation, setOperation] = useState<GenerateImageParams['operation']>();
  const [sources, setSources] = useState<MediaDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string>();
  const [loadingSources, setLoadingSources] = useState(false);
  const sourceRequest = useRef<AbortController | null>(null);
  const [sourceId, setSourceId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState('');
  const [background, setBackground] = useState('');
  const [format, setFormat] = useState('');
  const [quality, setQuality] = useState('');
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const editRequest = useRef<{ signature: string; key: string }>(null);
  const caps = models.find(model => model.id === modelId)?.capabilities;
  const references = useImageReferences({
    model: modelId, prefix: caps?.referenceTagPrefix, editors, initial: initialReference?.media, busy, prompt, onPrompt: setPrompt,
    onUploaded(item) {
      setSources(current => [item, ...current.filter(source => source.id !== item.id)]);
      onUploaded?.();
    },
  });
  const editing = references.items.length > 0;
  const canReference = !!references.editor;
  const maximum = editing ? references.maxOutputs : caps?.maxOutputImages ?? 1;
  const outputCount = Math.min(maximum, count);
  const sizeError = sizeIssue(size, caps);

  // Removing the last reference should never silently increase the billed count.
  useEffect(() => {
    if (maximum > 0) setCount(current => Math.min(maximum, current));
  }, [maximum]);

  useEffect(() => () => active.current?.abort(), []);

  useEffect(() => {
    if (!operation && !canReference) return;
    const request = new AbortController();
    sourceRequest.current = request;
    setNextCursor(undefined);
    setLoadingSources(true);
    setSources([]);
    setSourceId('');
    void mediaService.listMedia({ type: 'image', limit: 100 }).then(page => {
      if (!request.signal.aborted) {
        setSources(previous => [...previous, ...page.items.filter(item => !previous.some(source => source.id === item.id))]);
        setNextCursor(page.nextCursor ?? undefined);
      }
    }).catch(() => {
      if (!request.signal.aborted) setError('Could not load your saved images.');
    }).finally(() => { if (!request.signal.aborted) setLoadingSources(false); });
    return () => request.abort();
  }, [mediaService, operation, canReference]);

  async function loadMoreSources() {
    if (loadingSources || !nextCursor) return;
    const request = sourceRequest.current;
    if (!request || request.signal.aborted) return;
    setLoadingSources(true);
    try {
      const page = await mediaService.listMedia({ type: 'image', limit: 100, cursor: nextCursor });
      if (!request.signal.aborted) {
        setSources(previous => [...previous, ...page.items]);
        setNextCursor(page.nextCursor ?? undefined);
      }
    } catch {
      if (!request.signal.aborted) setError('Could not load more saved images.');
    } finally {
      if (!request.signal.aborted) setLoadingSources(false);
    }
  }

  function chooseOperation(value: GenerateImageParams['operation']) {
    setOperation(value);
    setSize('');
    setQuality('');
    setFormat('');
    setBackground('');
    setError('');
  }

  function chooseModel(value: string) {
    references.switchModel(models.find(model => model.id === value)?.capabilities?.referenceTagPrefix);
    setModelId(value);
    setCount(1);
    references.uploads.clearError();
    setOperation(undefined);
    setSize('');
    setQuality('');
    setBackground('');
    setFormat('');
    setError('');
  }

  const promptExample = operation === 'cutout' ? 'e.g. The green sail'
    : operation === 'layers' ? 'e.g. Separate the sail, hull and background'
    : caps?.sourceOperations?.includes('cutout') ? 'e.g. A poster with a #B995DB background and the title Harbor in Phudu Black'
    : 'Describe the subject, setting and style…';

  const selectedSource = sources.find(source => source.id === sourceId);
  const upscaleSizes = caps?.upscaleSizes ?? ['2048x2048', '4096x4096', '8192x8192'];

  function submitLabel() {
    if (operation === 'cutout' && modelId.startsWith('ideogram/')) return 'Remove background';
    if (operation) return operations[operation].action;
    if (outputCount > 1) return editing ? `Save as ${outputCount} new images` : `Generate ${outputCount} images`;
    return editing ? 'Save as new image' : 'Generate image';
  }

  const usesPrompt = operation !== 'upscale' && !(operation === 'cutout' && modelId.startsWith('ideogram/'));
  const referenceError = (usesPrompt || editing) && references.error;
  const canGenerate = !sizeError && !referenceError && !references.uploads.uploading && outputCount > 0 &&
    (operation ? Boolean(sourceId) : Boolean(prompt.trim()));

  async function edit(signal: AbortSignal) {
    const params: EditImageParams = {
      model: modelId,
      prompt: prompt.trim(),
      inputMediaIds: references.items.map(item => item.id),
      ...(size && { size: size as EditImageParams['size'] }),
      ...(format && { outputFormat: format as EditImageParams['outputFormat'] }),
      ...(outputCount > 1 && { numberOfImages: outputCount }),
    };
    // Retrying the same edit after a network interruption should not bill twice.
    const signature = JSON.stringify(params);
    if (editRequest.current?.signature !== signature) {
      editRequest.current = { signature, key: crypto.randomUUID() };
    }
    const response = await imageService.editImage(params, editRequest.current.key, signal);
    return response.images?.length;
  }

  async function create(signal: AbortSignal) {
    const result = await mediaService.generateImage({
      model: modelId,
      prompt: usesPrompt ? prompt.trim() : operation === 'upscale' ? 'Upscale image' : '',
      ...(operation && { operation, sourceMediaId: sourceId }),
      ...((size || operation === 'upscale') && { size: size || upscaleSizes[0] }),
      ...(quality && { quality: quality as GenerateImageParams['quality'] }),
      ...(background && { background: background as GenerateImageParams['background'] }),
      ...(format && { outputFormat: format as GenerateImageParams['outputFormat'] }),
      ...(!operation && outputCount > 1 && { numberOfImages: outputCount }),
    }, signal);
    return result.media?.length;
  }

  async function generate() {
    if (active.current || !canGenerate) return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    setError('');
    try {
      const saved = await (editing ? edit(request.signal) : create(request.signal));
      if (!saved) throw new Error('The server returned no saved image. Check the library before retrying.');
      if (!request.signal.aborted) {
        onGenerated();
        onClose();
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Image generation failed.');
    } finally {
      active.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <Modal show centered scrollable dialogClassName="library-dialog library-composer-dialog" onHide={onClose} data-bs-theme={theme} aria-labelledby={id}>
      <Modal.Header closeButton><Modal.Title id={id}>Create image</Modal.Title></Modal.Header>
      <Modal.Body onPaste={references.uploads.paste}>
        <Form id={id + '-form'} onSubmit={event => { event.preventDefault(); void generate(); }}>
          <fieldset disabled={busy || references.uploads.uploading} className="video-composer-fields">
            <Form.Group controlId={id + '-model'}>
              <Form.Label>Model</Form.Label>
              <Form.Select value={modelId} onChange={event => chooseModel(event.target.value)}>
                {models.map(model => <option value={model.id} key={model.id}>{model.displayName.endsWith('(' + model.provider + ')') ? model.displayName : model.displayName + ' (' + model.provider + ')'}</option>)}
              </Form.Select>
            </Form.Group>
            {!!caps?.sourceOperations?.length && <Form.Group controlId={id + '-operation'}>
              <Form.Label>Operation</Form.Label>
              <Form.Select value={operation ?? ''} onChange={event => chooseOperation(event.target.value as GenerateImageParams['operation'] || undefined)}>
                <option value="">Generate image</option>
                {caps.sourceOperations.map(value => <option key={value} value={value}>{value === 'cutout' && modelId.startsWith('ideogram/') ? 'Remove background' : operations[value].label}</option>)}
              </Form.Select>
            </Form.Group>}
            {operation && <div>
              <SavedMediaPicker
                label="Source image"
                options={sources}
                loading={loadingSources}
                disabled={busy}
                selected={selectedSource}
                onSelect={source => setSourceId(source?.id ?? '')}
              />
              {selectedSource && (
                <img className="image-source-preview" src={selectedSource.signedUrl}
                  alt={selectedSource.fileName || 'Selected source image'} />
              )}
              {nextCursor && <Button variant="link" size="sm" disabled={loadingSources} onClick={() => void loadMoreSources()}>Load more images</Button>}
            </div>}
            {operation === 'upscale' && <Form.Group controlId={id + '-tier'}>
              <Form.Label>{caps?.upscaleSizes ? 'Scale factor' : 'Target resolution'}</Form.Label>
              <Form.Select value={size || upscaleSizes[0]} onChange={event => setSize(event.target.value)}>
                {upscaleSizes.map(value => (
                  <option key={value} value={value}>{caps?.upscaleSizes ? value.replace('x', '×') : Number(value.split('x')[0]) / 1024 + 'K'}</option>
                ))}
              </Form.Select>
            </Form.Group>}
            {usesPrompt && <Form.Group controlId={id + '-prompt'}>
              <Form.Label>{operation === 'cutout' ? 'Subject to keep (optional)' : operation === 'layers' ? 'Layer instructions (optional)' : 'Prompt'}</Form.Label>
              <Form.Control as="textarea" rows={3} ref={references.tags.field}
                placeholder={editing ? 'Describe what to change or how to combine the images…' : promptExample}
                required={!operation} value={prompt} onChange={event => setPrompt(event.target.value)} />
            </Form.Group>}
            <ImageReferences references={references} sources={sources}
              loadingSources={loadingSources} more={nextCursor ? () => void loadMoreSources() : undefined} />
            {referenceError && <div role="status" className="video-validation">{referenceError}</div>}
            <div className="image-output-settings">
              {!operation && !!caps?.sizes?.length && <Form.Group controlId={id + '-size'}>
                <Form.Label>Size</Form.Label>
                <Form.Control as={caps.customSize ? 'input' : 'select'} list={caps.customSize ? id + '-sizes' : undefined}
                  placeholder="Model default" value={size} isInvalid={!!sizeError}
                  onChange={event => setSize(event.target.value.replace(/[×X]/, 'x'))}>
                  {caps.customSize ? undefined : <><option value="">Model default</option>{caps.sizes.map(value => <option key={value}>{value}</option>)}</>}
                </Form.Control>
                {sizeError && <Form.Control.Feedback type="invalid" role="status">{sizeError}</Form.Control.Feedback>}
                {caps.customSize?.pixelRounding && !sizeError && <Form.Text>Choose a preset or enter exact pixels, e.g. 1280x720.</Form.Text>}
                {size === '8192x8192' && <Form.Text>An 8K PNG can exceed the server’s media limit. JPEG produces smaller opaque images.</Form.Text>}
                {caps.customSize && <datalist id={id + '-sizes'}>{caps.sizes.map(value => <option key={value} value={value} />)}</datalist>}
              </Form.Group>}
              {!operation && Boolean(caps?.qualities?.length) && <Form.Group controlId={id + '-quality'}>
                <Form.Label>Quality</Form.Label>
                <Form.Select value={quality} onChange={event => setQuality(event.target.value)}>
                  <option value="">Model default</option>
                  {caps?.qualities?.map(value => <option key={value} value={value}>{value}</option>)}
                </Form.Select>
              </Form.Group>}
              {!operation && !!caps?.backgrounds?.length && <Form.Group controlId={id + '-background'}>
                <Form.Label>Background</Form.Label>
                <Form.Select value={background} onChange={event => {
                  setBackground(event.target.value);
                  if (event.target.value === 'transparent' && format === 'jpeg') setFormat('png');
                }}>
                  <option value="">Model default</option>
                  {caps.backgrounds.map(value => <option key={value}>{value}</option>)}
                </Form.Select>
              </Form.Group>}
              {!operation && !!caps?.outputFormats?.length && <Form.Group controlId={id + '-format'}>
                <Form.Label>File format</Form.Label>
                <Form.Select value={format} onChange={event => setFormat(event.target.value)}>
                  <option value="">Model default</option>
                  {caps.outputFormats.filter(value => value !== 'jpeg' || background !== 'transparent').map(value =>
                    <option key={value} value={value}>{value.toUpperCase()}</option>)}
                </Form.Select>
              </Form.Group>}
              {!operation && maximum > 1 && <Form.Group controlId={id + '-count'} className="image-count">
                <Form.Label>Images</Form.Label>
                <Form.Select value={outputCount} onChange={event => setCount(Number(event.target.value))}>
                  {Array.from({ length: maximum }, (_, index) => <option key={index + 1}>{index + 1}</option>)}
                </Form.Select>
              </Form.Group>}
            </div>
          </fieldset>
          {busy && <p className="video-status mt-3 mb-0" role="status">Creating your image. Keep this dialog open until it’s saved.</p>}
          {error && <Alert variant="danger" className="mt-3 mb-0">{error}</Alert>}
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" form={id + '-form'} disabled={busy || !canGenerate}>
          {busy && <Spinner size="sm" className="me-2" />}{submitLabel()}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
