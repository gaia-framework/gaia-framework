import { useEffect, useRef } from 'react';
import { MediaThumbnail } from './SavedMediaPicker';
import { mediaTitle } from './mediaPresentation';
import { Button, Form } from 'react-bootstrap';
import type { MediaDto, VideoReference } from '@gaia-framework/browser-sdk';

type Role = VideoReference['role'];

export type VideoReferenceChoice = { media: MediaDto; role: Role; key: number };

const labels: Record<Role, string> = {
  reference: 'Reference',
  firstFrame: 'Start frame',
  lastFrame: 'End frame',
};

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
  const list = useRef<HTMLUListElement>(null);
  const previousCount = useRef(items.length);

  useEffect(() => {
    if (items.length > previousCount.current) {
      list.current?.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
    }
    previousCount.current = items.length;
  }, [items.length]);

  if (!items.length) return null;

  return (
    <ul ref={list} aria-live="polite" className="video-reference-list" aria-label="Selected media">
      {items.map(({ media, role, key }) => {
        const title = mediaTitle(media, 56);
        const roleAvailable = imageRoles.includes(role);
        return (
          <li key={key} className="video-reference-row">
            <div className="video-reference-identity">
              <MediaThumbnail media={media} />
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
