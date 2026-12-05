import React, { useState } from 'react';
import './PhotoGallery.css';
import CancelIcon from '../Icons/CancelIcon';
import ImageModal from '../Modals/ImageModal';

interface PhotoGalleryProps {
  images: { type: string, data: string }[];
  onRemove: (index: number) => void;
}

const PhotoGallery: React.FC<PhotoGalleryProps> = ({ images, onRemove }) => {
  const [selectedImage, setSelectedImage] = useState<string | null>(null);

  const handleImageClick = (imageSrc: string) => {
    setSelectedImage(imageSrc);
  };

  const handleCloseModal = () => {
    setSelectedImage(null);
  };

  return (
    <div className="photo-gallery">
      {images.map((image, index) => (
        <div key={index} className="photo-item">
          <button type="button" className="remove-button" aria-label={`Remove attachment ${index + 1}`} onClick={() => onRemove(index)}>
            <CancelIcon />
          </button>
          {image.type === 'video/mp4'
            ? <video className="gallery-image" controls preload="metadata" aria-label={`Video attachment ${index + 1}`}
                src={`data:video/mp4;base64,${image.data}`} />
            : <button
            type="button"
            className="gallery-preview"
            aria-label={`Preview attachment ${index + 1}`}
            onClick={() => handleImageClick(`data:${image.type};base64,${image.data}`)}
          >
            <img
              src={`data:${image.type};base64,${image.data}`}
              alt={`Attachment ${index + 1}`}
              className="gallery-image"
            />
          </button>}
        </div>
      ))}
      <ImageModal show={!!selectedImage} onClose={handleCloseModal} imageSrc={selectedImage || ''} />
    </div>
  );
};

export default PhotoGallery;
