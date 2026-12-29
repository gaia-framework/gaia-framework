import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import BrushOutlined from '@mui/icons-material/BrushOutlined';
import { useServices } from '../../../hooks/useServices';
import { readOriginalImage } from '../../../utils/downloadOriginalImage';
import type { PaintedArea, SelectedImageReference } from './ImageEditSelectionReceiver';

const ImageMaskEditor = lazy(() => import('./ImageMaskEditor'));

interface Props {
  image: SelectedImageReference;
  editors: Array<{ id: string; displayName: string; provider: string }>;
  defaultEditor?: string;
  maxInputPixels?: number;
  multipleSources?: boolean;
  disabled?: boolean;
  onChange: (sourceId: string, area?: PaintedArea) => void;
}

export default function PaintedAreaActions({ image, editors, defaultEditor, disabled, multipleSources, maxInputPixels, onChange }: Readonly<Props>) {
  const [open, setOpen] = useState(false);
  const paintButton = useRef<HTMLButtonElement>(null);
  const area = image.paintedArea;
  const editor = area ? editors.find(option => option.id === area.model)
    : editors.find(option => option.id === defaultEditor) ?? editors[0];
  const selectionHint = editor?.provider === 'openai' ? 'GPT Image may change unpainted areas.' : undefined;
  const canOpen = !!editor && !disabled;
  useEffect(() => {
    if (!canOpen) setOpen(false);
  }, [canOpen]);
  if (!area && !editor) return null;
  const selectLabel = multipleSources ? 'Select area on first image' : 'Select area';
  return <div className="image-edit-selection">
    <div className="image-edit-selection__actions">
      {editor && <button type="button" ref={paintButton} className="image-edit-selection__paint" disabled={disabled}
        aria-haspopup="dialog" onClick={() => setOpen(true)}><BrushOutlined aria-hidden="true" />
        {area ? 'Edit selection' : selectLabel}</button>}
      {area && <button type="button" className="image-edit-selection__clear" aria-label="Clear selection" disabled={disabled || open}
        onClick={() => {
          onChange(image.mediaId);
          paintButton.current?.focus();
        }}>Clear<span className="image-edit-selection__clear-qualifier"> selection</span></button>}
    </div>
    {area && editors.length > 0 && <div className="image-edit-selection__model">
      {editors.length === 1 && editor ? <span>Image editor <strong>{editor.displayName}</strong></span>
        : <label>Image editor <select disabled={disabled || open} value={editor?.id ?? ''}
          onChange={event => onChange(image.mediaId, { ...area, model: event.target.value })}>
          {!editor && <option value="" disabled>Choose an editor</option>}
          {editors.map(option => <option key={option.id} value={option.id}>{option.displayName}</option>)}
        </select></label>}
    </div>}
    {area && selectionHint && <small className="image-edit-mask-hint">{selectionHint}</small>}
    {area && !editor && <span role="status">Your selection needs a compatible image editor.</span>}
    {open && editor && !disabled && <LoadOriginal sourceId={image.mediaId} initialMask={area?.png} maxInputPixels={maxInputPixels}
      selectionHint={selectionHint} onCancel={() => setOpen(false)} onApply={png => {
        onChange(image.mediaId, { png, model: editor.id });
        setOpen(false);
      }} />}
  </div>;
}

function LoadOriginal({ sourceId, initialMask, onCancel, onApply, maxInputPixels, selectionHint }: {
  sourceId: string; initialMask?: Blob; maxInputPixels?: number; onCancel: () => void; onApply: (mask: Blob) => void;
  selectionHint?: string;
}) {
  const { mediaService } = useServices();
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void mediaService.downloadImage(sourceId, controller.signal)
      .then(response => readOriginalImage(response, 'image', controller.signal))
      .then(({ blob }) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [mediaService, sourceId]);
  const loading = <div className="image-edit-selection__loading">
    <span role="status">{failed ? 'Could not load the original image.' : 'Loading original image…'}</span>
    <button type="button" className="image-edit-selection__clear" onClick={onCancel}>{failed ? 'Close' : 'Cancel'}</button>
  </div>;
  return url ? <Suspense fallback={loading}>
    <ImageMaskEditor sourceUrl={url} initialMask={initialMask} maxInputPixels={maxInputPixels} selectionHint={selectionHint} onApply={onApply} onCancel={onCancel} />
  </Suspense> : loading;
}
