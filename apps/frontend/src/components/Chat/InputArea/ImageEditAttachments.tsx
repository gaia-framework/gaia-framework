import { useEffect, useState } from 'react';
import type { ImageEditingCapabilities, LLMInfo } from '@gaia-framework/browser-sdk';
import CloseIcon from '@mui/icons-material/Close';
import { useServices } from '../../../hooks/useServices';
import { availableMaskEditors } from '../../../services/ImageService';
import { paintedEditFileIssue } from '../../../utils/imageUtils';
import { buildSettingsHash } from '../../Modals/Settings/settingsRoute';
import type { PaintedArea, SelectedImageReference } from './ImageEditSelectionReceiver';
import PaintedAreaActions from './PaintedAreaActions';
import { selectionColor } from './imageMaskDrawing';
import './ImageEditAttachments.css';

type Availability = 'loading' | 'available' | 'unavailable' | 'error';

function useEditingAvailability(check: boolean) {
  const { imageService, toolService } = useServices();
  const [availability, setAvailability] = useState<Availability>('loading');
  const [capabilities, setCapabilities] = useState<ImageEditingCapabilities>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!check) return;
    const controller = new AbortController();
    let active = true;
    setAvailability('loading');
    setCapabilities(undefined);
    const timeout = window.setTimeout(() => {
      active = false;
      controller.abort();
      setAvailability('error');
    }, 10_000);
    void Promise.all([imageService.getEditingCapabilities(controller.signal), toolService.listTools()])
      .then(([capabilities, tools]) => {
        if (!active) return;
        const registered = tools.some(tool => tool.functions.some(fn => fn.name === 'edit_image'));
        if (registered && capabilities.enabled) setCapabilities(capabilities);
        setAvailability(capabilities.enabled && capabilities.models.length > 0 && registered ? 'available' : 'unavailable');
      })
      .catch(() => { if (active) setAvailability('error'); })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [check, attempt, imageService, toolService]);
  return { availability, capabilities, retry: () => setAttempt(current => current + 1) };
}

function EditingStatus({ model, enabled, availability, retry }: { model?: LLMInfo; enabled: boolean; availability: Availability; retry: () => void }) {
  const native = model?.supportsConversationalImageEditing === true;
  const check = !native && model?.supportsTools === true;
  if (native) return <><strong>Edit directly with {model.displayName}</strong><span>Describe your changes. No editing tool needed.</span></>;
  if (!model) return <><strong>Choose a model to edit</strong><span>Your selected image stays attached.</span></>;
  if (!check) return <><strong>This model does not support image-editing tools</strong><span>Choose Nano Banana or a tool-capable chat model to edit. You can still discuss this image.</span></>;
  if (availability === 'loading') return <><strong>Checking image editing…</strong><span>Your selected image stays attached.</span></>;
  if (availability === 'error') return <><strong>Could not check image editing</strong><span>Your image stays attached. <button type="button" className="image-edit-status__retry" onClick={retry}>Try again</button></span></>;
  if (availability === 'unavailable') return <><strong>Image Editing is unavailable on this server</strong><span>A configured image editor and the editing tool are required. Nano Banana can edit directly.</span></>;
  if (!enabled) return <><strong>Image Editing is off</strong><span>Enable Image Editing in <a href={buildSettingsHash('tools')}>Settings → Tools</a> to edit with {model.displayName}. You can still discuss this image.</span></>;
  return <><strong>Image Editing is on</strong><span>Describe your changes. {model.displayName} can request an edit using the tool; approval may be required.</span></>;
}

interface Props {
  images: SelectedImageReference[];
  additionalFiles?: ReadonlyArray<{ type: string }>;
  onRemove: (mediaId: string) => void;
  model?: LLMInfo;
  editingEnabled: boolean;
  busy?: boolean;
  allowPainting?: boolean;
  onPaintedAreaChange?: (sourceId: string, area?: PaintedArea) => void;
}

export default function ImageEditAttachments(props: Props) {
  return <AttachmentPanel key={props.model?.id} {...props} />;
}

function ImageThumbnail({ image, index, onRemove, busy }: Pick<Props, 'onRemove' | 'busy'> & {
  image: SelectedImageReference; index: number;
}) {
  const removeLabel = `Remove saved image ${index + 1}`;
  return <div className="image-edit-attachments__preview">
    <img src={image.url} alt={`Saved attachment ${index + 1}`} />
    {index === 0 && image.paintedArea && <SelectionHighlight mask={image.paintedArea.png} />}
    <button type="button" className="image-edit-attachments__remove" aria-label={removeLabel} title={removeLabel}
      disabled={busy} onClick={() => onRemove(image.mediaId)}><CloseIcon aria-hidden="true" /></button>
  </div>;
}

function SelectionHighlight({ mask }: { mask: Blob }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const objectUrl = URL.createObjectURL(mask);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [mask]);
  return url ? <span aria-hidden="true" className="image-edit-attachments__highlight"
    style={{ maskImage: `url("${url}")`, backgroundColor: selectionColor }} /> : null;
}

function AttachmentPanel({ images, additionalFiles = [], model, editingEnabled, onRemove, onPaintedAreaChange, busy, allowPainting = true }: Props) {
  const check = !model?.supportsConversationalImageEditing && model?.supportsTools === true;
  const { availability, capabilities, retry } = useEditingAvailability(check);
  const editors = check && editingEnabled && allowPainting && availability === 'available'
    ? availableMaskEditors(capabilities, images.length + additionalFiles.length) : [];
  const [source, ...references] = images;
  if (!source) return null;
  const canPaint = Boolean(onPaintedAreaChange && editors.length);
  const fileIssue = (source.paintedArea || canPaint) && paintedEditFileIssue(additionalFiles, !!source.paintedArea);
  return <section className="image-edit-attachments" aria-label="Selected saved images">
    <ImageThumbnail image={source} index={0} onRemove={onRemove} busy={busy} />
    <div className="image-edit-attachments__heading">{images.length === 1 ? '1 image selected' : `${images.length} images selected`}</div>
    {onPaintedAreaChange && (source.paintedArea || !fileIssue) && <PaintedAreaActions key={source.mediaId}
      image={source} editors={editors} defaultEditor={capabilities?.defaultModel} disabled={busy}
      multipleSources={references.length + additionalFiles.length > 0} maxInputPixels={capabilities?.limits?.maxInputPixels} onChange={onPaintedAreaChange} />}
    {references.length > 0 && <div className="image-edit-attachments__references" aria-label="Additional image references" role="group">
      {references.map((image, i) => <ImageThumbnail key={image.mediaId} image={image} index={i + 1} onRemove={onRemove} busy={busy} />)}
    </div>}
    {(fileIssue || !canPaint) && <div className="image-edit-status" role="status" aria-live="polite">
      {fileIssue || <EditingStatus model={model} enabled={editingEnabled} availability={availability} retry={retry} />}
    </div>}
  </section>;
}
