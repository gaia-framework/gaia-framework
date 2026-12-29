import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import { Button } from 'react-bootstrap';
import { FiPaperclip } from 'react-icons/fi';
import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import {
  occurrenceKeys,
  RunInspector,
  TurnActivity,
  TurnText,
  useTurnPages,
  useScrollRegion,
} from '@gaia-framework/code-preview-client/react';

function guidanceLabel(status: string) {
  if (status === 'applied') return 'Guidance delivered';
  return status === 'pending' ? 'Waiting for the next step…' : 'Guidance not delivered';
}

export function CodeHistory({ api, selected }: Readonly<{ api: CodeClient; selected: CodeSession }>) {
  const viewport = useRef<HTMLElement>(null);
  const attachViewport = useScrollRegion(viewport);
  const pages = useTurnPages(api, selected, viewport);
  const { historyStart: start, history: turns } = pages.page;
  const { latest, total } = pages;

  // Entering the last page by scrolling must preserve the reader's position.
  // Only a new session or turn should bring the latest response into view.
  const showCurrent = useEffectEvent(() => {
    const view = viewport.current;
    if (view && latest) view.scrollTop = view.scrollHeight;
  });

  useLayoutEffect(() => {
    showCurrent();
  }, [selected.id, total]);

  if (!turns.length) return null;
  const clarificationKey = occurrenceKeys();

  return (
    <section
      className="code-timeline"
      data-message-viewport=""
      aria-label="Task conversation"
      aria-busy={pages.loading}
      ref={attachViewport}
    >
      {pages.failed === 'earlier' && (
        <Button variant="link" onClick={pages.retry}>
          Couldn’t load earlier messages · Retry
        </Button>
      )}
      {turns.map((turn, i) => (
        <article
          className="code-exchange"
          key={selected.id + ':' + (start + i)}
          data-turn={start + i}
          aria-current={latest && i === turns.length - 1 ? 'true' : undefined}
        >
          {turn.attachments?.map((file) => (
            <div className="code-filename" key={file.id}>
              <FiPaperclip aria-label="Attachment" /> {file.name}
            </div>
          ))}
          {turn.prompt && <p className="code-instruction">{turn.prompt}</p>}
          <TurnActivity
            api={api}
            sessionId={selected.id}
            activity={turn.activity}
            actionsBelow={!!turn.summary}
            model={turn.model ?? selected.model}
            reasoningEffort={turn.reasoningEffort}
            message={latest && i === turns.length - 1 ? selected.message : undefined}
          />
          {turn.steering?.map((note) => (
            <div className="code-instruction" key={note.id}>
              <small>{guidanceLabel(note.status)}</small>
              {note.prompt}
            </div>
          ))}
          {turn.clarifications?.map((item) => (
            <blockquote key={clarificationKey(item.question)} className="border-start ps-3">
              {item.question}
              <div>{item.answer ?? 'Skipped'}</div>
            </blockquote>
          ))}
          {turn.summary && (
            <>
              <div className="code-response">
                <TurnText text={turn.summary} />
              </div>
              <div className="code-run code-response-actions">
                <RunInspector
                  api={api}
                  sessionId={selected.id}
                  activity={turn.activity}
                  summary={turn.summary}
                  model={turn.model ?? selected.model}
                  reasoningEffort={turn.reasoningEffort}
                />
              </div>
            </>
          )}
        </article>
      ))}
      {pages.failed === 'later' && (
        <Button variant="link" onClick={pages.retry}>
          Couldn’t load newer messages · Retry
        </Button>
      )}
    </section>
  );
}
