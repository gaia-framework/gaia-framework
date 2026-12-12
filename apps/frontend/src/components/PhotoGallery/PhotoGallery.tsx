import React, { useEffect, useState } from 'react';
import type { Base64File } from '../../types';
import { chatAttachmentKind } from '../../utils/chatAttachments';
import './PhotoGallery.css';
import CancelIcon from '../Icons/CancelIcon';
import ImageModal from '../Modals/ImageModal';

interface PhotoGalleryProps {
  images: Base64File[];
  disabled?: boolean;
  onRemove: (index: number) => void;
}

function MediaPreview({ file, fallback, number, audio }: Readonly<{ audio?: boolean; file?: File; fallback: string; number: number }>) {
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  if (audio) return <audio aria-label={`Audio attachment ${number}`} controls preload="metadata" src={file ? preview : fallback} />;
  return <video className="gallery-image" playsInline controls preload="metadata"
    aria-label={`Video attachment ${number}`} src={file ? preview : fallback} />;
}

const PhotoGallery: React.FC<PhotoGalleryProps> = ({ images, onRemove, disabled }) => {
  const [selectedImage, setSelectedImage] = useState<string | null>(null);

  function preview(file: Base64File, number: number) {
    const src = `data:${file.type};base64,${file.data}`;
    const kind = chatAttachmentKind(file.type);
    if (kind === 'audio' || kind === 'video') {
      const name = file.name || file.sourceFile?.name || `${kind === 'audio' ? 'Audio' : 'Video'} ${number}`;
      return (
        <>
          <span className="attachment-file-name" title={name}>{name}</span>
          <MediaPreview audio={kind === 'audio'} file={file.sourceFile} fallback={src} number={number} />
        </>
      );
    }

    return (
      <button type="button" className="gallery-preview" aria-label={`Preview attachment ${number}`}
        onClick={() => setSelectedImage(src)}>
        <img src={src} alt={`Attachment ${number}`} className="gallery-image" />
      </button>
    );
  }

  return (
    <div className="photo-gallery">
      {images.map((file, index) => (
        <div key={index} className={`photo-item photo-item--${chatAttachmentKind(file.type)}`}>
          <button type="button" className="remove-button" disabled={disabled} aria-label={`Remove attachment ${index + 1}`}
            onClick={() => onRemove(index)}>
            <CancelIcon />
          </button>
          {preview(file, index + 1)}
        </div>
      ))}
      <ImageModal show={!!selectedImage} onClose={() => setSelectedImage(null)} imageSrc={selectedImage || ''} />
    </div>
  );
};

export default PhotoGallery;
