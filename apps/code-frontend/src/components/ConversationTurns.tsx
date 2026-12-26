import { memo, type RefObject } from 'react';
import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import { AnswerActions } from '../speech/AnswerActions';
import { TurnActivity, TurnText, RunInspector } from '@gaia-framework/code-preview-client/react';

type Props = Pick<CodeSession, 'id' | 'model' | 'message'> & {
  api: CodeClient;
  history: NonNullable<CodeSession['history']>;
  newestTurn: RefObject<HTMLDivElement | null>;
  openFile?: (path: string) => void;
};

// Changes in the editor and composer should not redraw completed turns.
export const ConversationTurns = memo(function ConversationTurns({
  api,
  history,
  id,
  model,
  message,
  newestTurn,
  openFile,
}: Props) {
  return (
    <>
      {history.map((turn, i) => (
        <div
          className="conversation-turn"
          key={id + ':' + i}
          ref={i === history.length - 1 ? newestTurn : undefined}
        >
          <div className="ask">{turn.prompt}</div>
          <TurnActivity
            api={api}
            sessionId={id}
            openFile={openFile}
            activity={turn.activity}
            model={turn.model ?? model}
            reasoningEffort={turn.reasoningEffort}
            actionsBelow={!!turn.summary}
            summary={turn.summary}
            message={i === history.length - 1 ? message : undefined}
          />
          {turn.clarifications?.map((item, index) => (
            <blockquote className="clarification" key={index}>
              <div>{item.question}</div>
              <strong>{item.answer ?? 'Skipped'}</strong>
            </blockquote>
          ))}
          {turn.summary && (
            <>
              <p className="agent-answer">
                <TurnText text={turn.summary} />
              </p>
              <div className="code-run answer-actions" role="group" aria-label="Assistant response">
                <AnswerActions id={id} turn={i} text={turn.summary} />
                <RunInspector
                  sessionId={id}
                  api={api}
                  activity={turn.activity}
                  model={turn.model ?? model}
                  reasoningEffort={turn.reasoningEffort}
                />
              </div>
            </>
          )}
        </div>
      ))}
    </>
  );
});
