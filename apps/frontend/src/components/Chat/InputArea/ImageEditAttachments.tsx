import { useEffect, useState } from 'react';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import CloseIcon from '@mui/icons-material/Close';
import { useServices } from '../../../hooks/useServices';
import { buildSettingsHash } from '../../Modals/Settings/settingsRoute';
import type { SelectedImageReference } from './ImageEditSelectionReceiver';
import './ImageEditAttachments.css';

type Availability = 'loading' | 'available' | 'unavailable' | 'error';

function useEditingAvailability(check: boolean) {
  const { imageService, toolService } = useServices();
  const [availability, setAvailability] = useState<Availability>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!check) return;
    const controller = new AbortController();
    let active = true;
    setAvailability('loading');
    const timeout = window.setTimeout(() => {
      active = false;
      controller.abort();
      setAvailability('error');
    }, 10_000);
    void Promise.all([imageService.getEditingCapabilities(controller.signal), toolService.listTools()])
      .then(([capabilities, tools]) => {
        if (!active) return;
        const registered = tools.some(tool => tool.functions.some(fn => fn.name === 'edit_image'));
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
  return { availability, retry: () => setAttempt(current => current + 1) };
}

function EditingStatus({ model, enabled }: { model?: LLMInfo; enabled: boolean }) {
  const native = model?.supportsConversationalImageEditing === true;
  const check = !native && model?.supportsTools === true;
  const { availability, retry } = useEditingAvailability(check);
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
  onRemove: (mediaId: string) => void;
  model?: LLMInfo;
  editingEnabled: boolean;
}

export default function ImageEditAttachments({ images, onRemove, model, editingEnabled }: Props) {
  return <section className="image-edit-attachments" aria-label="Selected saved images">
    <div className="image-edit-attachments__heading">{images.length === 1 ? '1 image selected' : `${images.length} images selected`}<span>Up to 4</span></div>
    <div className="image-edit-attachments__items">{images.map((image, index) => <div className="image-edit-attachments__preview" key={image.mediaId}>
      <img src={image.url} alt={`Saved attachment ${index + 1}`} />
      <button type="button" className="image-edit-attachments__remove" aria-label={`Remove saved image ${index + 1}`}
        onClick={() => onRemove(image.mediaId)}><CloseIcon fontSize="inherit" aria-hidden="true" /></button>
    </div>)}</div>
    <div className="image-edit-status" role="status" aria-live="polite">
      <EditingStatus key={model?.id} model={model} enabled={editingEnabled} />
    </div>
  </section>;
}
