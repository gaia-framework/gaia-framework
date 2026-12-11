import { Button, Form } from 'react-bootstrap';
import ImageOutlined from '@mui/icons-material/ImageOutlined';
import VideocamOutlined from '@mui/icons-material/VideocamOutlined';
import AudioFileOutlined from '@mui/icons-material/AudioFileOutlined';
import type { MediaDto, VideoReference } from '@gaia-framework/browser-sdk';

type Role = VideoReference['role'];

export type VideoReferenceChoice = { media: MediaDto; role: Role; key: number };

const labels: Record<Role, string> = {
  reference: 'Reference',
  firstFrame: 'Start frame',
  lastFrame: 'End frame',
};

export function referenceTitle(media: MediaDto) {
  const hasStorageName = /^(?:\d+-)?[a-f\d]{40,}(?:\.[a-z\d]+)?$/i.test(media.fileName ?? '');
  const title = (media.origin === 'generated' && media.prompt?.trim())
    || (!hasStorageName && media.fileName) || `Saved ${media.type}`;

  return title.length > 56 ? `${title.slice(0, 55).trimEnd()}…` : title;
}

export function VideoReferenceList({
  items,
  imageRoles,
  onChangeRole,
  onRemove,
}: Readonly<{
  items: VideoReferenceChoice[];
  imageRoles: readonly Role[];
  onChangeRole: (key: number, role: Role) => void;
  onRemove: (key: number) => void;
}>) {
  if (!items.length) return null;

  return (
    <ul className="video-reference-list" role="list" aria-label="Selected media">
      {items.map(({ media, role, key }) => {
        const title = referenceTitle(media);
        const roleAvailable = imageRoles.includes(role);
        return (
          <li key={key} className="video-reference-row">
            <div className="video-reference-identity">
              <span className="video-reference-thumbnail" aria-hidden="true">
                {media.type === 'image' && media.signedUrl && <img src={media.signedUrl} alt="" />}
                {media.type === 'image' && !media.signedUrl && <ImageOutlined fontSize="small" />}
                {media.type === 'video' && <VideocamOutlined fontSize="small" />}
                {media.type === 'audio' && <AudioFileOutlined fontSize="small" />}
              </span>
              <span className="video-reference-name" title={media.fileName}>{title}</span>
            </div>
            <div className="video-reference-actions">
              {media.type === 'image' && (imageRoles.length > 1 || !roleAvailable) ? (
                <Form.Select
                  size="sm"
                  aria-label={`Role for ${title}`}
                  value={role}
                  onChange={(e) => onChangeRole(key, e.target.value as Role)}
                >
                  {!roleAvailable && <option value={role} disabled>{labels[role]}</option>}
                  {imageRoles.map(value => (
                    <option key={value} value={value}>{labels[value]}</option>
                  ))}
                </Form.Select>
              ) : <span className="video-reference-role">{labels[role]}</span>}
              <Button
                size="sm"
                variant="outline-secondary"
                aria-label={`Remove ${title}`}
                onClick={() => onRemove(key)}
              >
                Remove
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
