import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { VoiceCaptionPreviews } from '../../../utils/voice/VoiceCaptionPreviews';
import './VoiceCaptionPreview.css';

/** Subscribe here so streaming words don't rerender the whole call or conversation. */
export function VoiceCaptionPreview({ previews }: Readonly<{ previews: VoiceCaptionPreviews }>) {
  const rows = useSyncExternalStore(previews.subscribe, previews.getSnapshot);
  const root = useRef<HTMLDivElement>(null);
  const previousHeight = useRef(0);

  useLayoutEffect(() => {
    const height = root.current?.offsetHeight ?? 0;
    const growth = height - previousHeight.current;
    previousHeight.current = height;

    // Follow new lines only while the caller is reading the latest captions.
    if (growth <= 0) return;
    const box = root.current?.closest<HTMLElement>('.messages-box, .chat-container');
    if (box && box.scrollHeight - box.clientHeight - box.scrollTop - growth < 32) {
      box.scrollTop = box.scrollHeight;
    }
  }, [rows]);

  if (!rows.length) return null;

  return <div ref={root} className="voice-caption-preview" aria-live="off">
    {rows.map(({ id, speaker, text }) => (
      <div key={speaker + id} className={`message-container voice-caption-container ${speaker}`}>
        <div className={`message voice-caption ${speaker}`}>
          <span className="visually-hidden">{speaker === 'user' ? 'You' : 'Assistant'}, live caption</span>
          <span className="message-content-item voice-caption-preview-text" dir="auto">{text}</span>
        </div>
      </div>
    ))}
  </div>;
}
