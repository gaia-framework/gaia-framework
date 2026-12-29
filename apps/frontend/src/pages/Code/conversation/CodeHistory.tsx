import { useEffectEvent, useLayoutEffect, useRef } from 'react';
import { Button } from 'react-bootstrap';
import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import {
  occurrenceKeys,
  TurnActivity,
  TurnText,
  useTurnPages,
  useScrollRegion,
} from '@gaia-framework/code-preview-client/react';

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
      aria-label="Task conversation"
      aria-busy={pages.loading}
      ref={attachViewport}
      style={{ maxHeight: 'min(60dvh, 42rem)', overflowY: 'auto', overflowAnchor: 'none' }}
    >
      {pages.failed === 'earlier' && (
        <Button variant="link" onClick={pages.retry}>
          Couldn’t load earlier messages · Retry
        </Button>
      )}
      {turns.map((turn, i, turns) => (
        <details
          data-turn={start + i}
          key={selected.id + ':' + (start + i)}
          open={latest && i === turns.length - 1}
        >
          <summary>
            {latest && i === turns.length - 1
              ? 'Current turn'
              : turn.prompt.length > 80
                ? turn.prompt.slice(0, 80) + '…'
                : turn.prompt}
          </summary>
          <p>{turn.prompt}</p>
          <TurnActivity
            api={api}
            sessionId={selected.id}
            activity={turn.activity}
            summary={turn.summary}
            model={turn.model ?? selected.model}
            reasoningEffort={turn.reasoningEffort}
            message={latest && i === turns.length - 1 ? selected.message : undefined}
          />
          {turn.summary && (
            <p>
              <TurnText text={turn.summary} />
            </p>
          )}
          {turn.clarifications?.map((item) => (
            <blockquote key={clarificationKey(item.question)} className="border-start ps-3">
              {item.question}
              <div>{item.answer ?? 'Skipped'}</div>
            </blockquote>
          ))}
        </details>
      ))}
      {pages.failed === 'later' && (
        <Button variant="link" onClick={pages.retry}>
          Couldn’t load newer messages · Retry
        </Button>
      )}
    </section>
  );
}
