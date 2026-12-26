import { useEffect, useRef, useState } from 'react';
import { Button } from 'react-bootstrap';
import type { CodeClient, CodeHistoryPage, CodeSession } from '@gaia-framework/code-preview-client';
import { TurnActivity, TurnText } from '@gaia-framework/code-preview-client/react';

export function CodeHistory({ api, selected }: { api: CodeClient; selected: CodeSession }) {
  const [page, setPage] = useState<CodeHistoryPage>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  const start = page?.historyStart ?? selected.historyStart ?? 0;
  const turns = page?.history ?? selected.history ?? [];
  const total = selected.historyTotal ?? turns.length;
  const end = start + turns.length;
  const latest = end === total;

  useEffect(() => () => pending.current?.abort(), []);

  async function navigate(position?: { start: number } | { before: number }) {
    pending.current?.abort();
    setError(false);
    if (!position) {
      setPage(undefined);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      const result = await api.history(selected.id, position, { signal: controller.signal });
      if (!controller.signal.aborted)
        setPage(result.historyStart >= (selected.historyStart ?? 0) ? undefined : result);
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return (
    <>
      {!!selected.historyStart && (
        <nav
          className="d-flex flex-wrap align-items-center gap-2 my-2"
          aria-label="Conversation history"
          aria-busy={loading}
        >
          <small>
            Turns {(start + 1).toLocaleString()}–{end.toLocaleString()} of {total.toLocaleString()}
          </small>
          <Button
            variant="outline-secondary"
            size="sm"
            disabled={!start || loading}
            onClick={() => void navigate({ start: 0 })}
          >
            First
          </Button>
          <Button
            variant="outline-secondary"
            size="sm"
            disabled={!start || loading}
            onClick={() => void navigate({ before: start })}
          >
            Earlier
          </Button>
          <Button
            variant="outline-secondary"
            size="sm"
            disabled={latest || loading}
            onClick={() => void navigate({ start: end })}
          >
            Newer
          </Button>
          <Button
            variant="outline-secondary"
            size="sm"
            disabled={latest && !loading}
            onClick={() => void navigate()}
          >
            Latest
          </Button>
        </nav>
      )}
      {error && <p role="alert">Couldn’t load those turns. Try again.</p>}
      {turns.map((turn, i, turns) => (
        <details key={selected.id + ':' + (start + i)} open={latest && i === turns.length - 1}>
          <summary>{latest && i === turns.length - 1 ? 'Current turn' : turn.prompt.slice(0, 80)}</summary>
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
          {turn.clarifications?.map((item, index) => (
            <blockquote key={index} className="border-start ps-3">
              {item.question}
              <div>{item.answer ?? 'Skipped'}</div>
            </blockquote>
          ))}
        </details>
      ))}
    </>
  );
}
