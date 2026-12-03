import type { LLMInfo } from '@gaia-framework/browser-sdk';
import PhotoGallery from '../../PhotoGallery/PhotoGallery';
import type { SelectedImageReference } from './ImageEditSelectionReceiver';
import ImageEditAttachments from './ImageEditAttachments';

type ComposerAttachmentsProps = Readonly<{
  files: Array<{ type: string; data: string }>;
  images: SelectedImageReference[];
  model?: LLMInfo;
  editingEnabled: boolean;
  onRemoveFile: (index: number) => void;
  onRemoveImage: (mediaId: string) => void;
}>;

export default function ComposerAttachments({ files, images, model, editingEnabled,
  onRemoveFile, onRemoveImage }: ComposerAttachmentsProps) {
  return (
    <div className={`attachments-container ${files.length === 0 && images.length === 0 ? 'empty' : ''}`}>
      {images.length > 0 && <ImageEditAttachments images={images} model={model}
        editingEnabled={editingEnabled} onRemove={onRemoveImage} />}
      {files.length > 0 && <PhotoGallery images={files} onRemove={onRemoveFile} />}
    </div>
  );
}
