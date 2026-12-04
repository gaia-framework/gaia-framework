import { useEffect } from 'react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useServices } from '../../../hooks/useServices';
import { isImageEditInputType } from '../../../utils/imageUtils';

export interface PaintedArea { png: Blob; model: string }
export interface SelectedImageReference { mediaId: string; url: string; urlExpiresAt?: string; paintedArea?: PaintedArea }

export default function ImageEditSelectionReceiver({ onSelect }: { onSelect: (image: SelectedImageReference) => void }) {
  return useInRouterContext() ? <Receiver onSelect={onSelect} /> : null;
}

function Receiver({ onSelect }: { onSelect: (image: SelectedImageReference) => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { mediaService } = useServices();
  useEffect(() => {
    const mediaId: unknown = location.state?.imageEditMediaId;
    if (typeof mediaId !== 'string' || !mediaId) return;
    let active = true;
    const consume = () => {
      const state = { ...location.state };
      delete state.imageEditMediaId;
      delete state.imageEditRequestId;
      navigate(location.pathname + location.search + location.hash, { replace: true, state });
    };
    void mediaService.getMedia(mediaId).then(media => {
      if (!active) return;
      if (media.type !== 'image' || !isImageEditInputType(media.mimeType)) {
        toast.error('Select a saved PNG, JPEG, or WebP image.');
      } else onSelect({ mediaId: media.id, url: media.signedUrl,
        ...(media.signedUrlExpiresAt ? { urlExpiresAt: media.signedUrlExpiresAt } : {}) });
      consume();
    }).catch(() => {
      if (!active) return;
      toast.error('This saved image is no longer available.');
      consume();
    });
    return () => { active = false; };
  }, [location.key, location.pathname, location.search, location.hash, location.state, mediaService, navigate, onSelect]);
  return null;
}
