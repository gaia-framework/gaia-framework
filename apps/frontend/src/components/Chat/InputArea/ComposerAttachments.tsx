import type { LLMInfo } from '@gaia-framework/browser-sdk';
import PhotoGallery from '../../PhotoGallery/PhotoGallery';
import type { PaintedArea, SelectedImageReference } from './ImageEditSelectionReceiver';
import ImageEditAttachments from './ImageEditAttachments';

type ComposerAttachmentsProps = Readonly<{
  files: Array<{ type: string; data: string }>;
  images: SelectedImageReference[];
  model?: LLMInfo;
  editingEnabled: boolean;
  layeringEnabled?: boolean;
  onRemoveFile: (index: number) => void;
  onRemoveImage: (mediaId: string) => void;
  onPaintedAreaChange?: (sourceId: string, area?: PaintedArea) => void;
  busy?: boolean;
  allowPainting?: boolean;
}>;

export default function ComposerAttachments({ files, images, model, editingEnabled, layeringEnabled,
  onRemoveFile, onRemoveImage, onPaintedAreaChange, busy, allowPainting }: ComposerAttachmentsProps) {
  return (
    <div className={`attachments-container ${files.length === 0 && images.length === 0 ? 'empty' : ''}`}>
      {images.length > 0 && <ImageEditAttachments images={images} model={model}
        editingEnabled={editingEnabled} layeringEnabled={layeringEnabled} additionalFiles={files} onRemove={onRemoveImage}
        onPaintedAreaChange={onPaintedAreaChange} busy={busy} allowPainting={allowPainting} />}
      {files.length > 0 && <PhotoGallery disabled={busy} images={files} onRemove={onRemoveFile} />}
    </div>
  );
}
