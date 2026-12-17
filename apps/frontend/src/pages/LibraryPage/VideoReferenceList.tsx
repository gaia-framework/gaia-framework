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
  tags,
  onInsert,
  imageRoles = ['reference'],
  onChangeRole,
  onRemove,
}: Readonly<{
  items: VideoReferenceChoice[];
  tags?: string[];
  onInsert?: (tag: string) => void;
  imageRoles?: readonly Role[];
  onChangeRole?: (key: number, role: Role) => void;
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
      {items.map(({ media, role, key }, index) => {
        const title = mediaTitle(media, 56);
        const roleAvailable = imageRoles.includes(role);
        const tag = tags?.[index];
        const insertTag = tag && onInsert && role === 'reference';
        const chooseRole = !insertTag && onChangeRole && media.type === 'image' && (imageRoles.length > 1 || !roleAvailable);
        return (
          <li key={key} className="video-reference-row">
            <div className="video-reference-identity">
              <MediaThumbnail media={media} />
              <span className="video-reference-name" title={media.fileName}>{title}</span>
            </div>
            <div className="video-reference-actions">
              {insertTag && (
                <Button type="button" variant="link" size="sm" className="reference-tag"
                  aria-label={`Insert ${tag} in prompt`} onClick={() => onInsert(tag)}>{tag}</Button>
              )}
              {chooseRole && (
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
              )}
              {!insertTag && !chooseRole && <span className="video-reference-role">{labels[role]}</span>}
              <Button
                type="button"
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
