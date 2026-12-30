import { memo, type RefObject } from 'react';
import type { CodeClient, CodeSession } from '@gaia-framework/code-preview-client';
import { AnswerActions, PromptActions } from '../../speech/AnswerActions';
import type { InsertTurn } from './turnDraft';
import { CopyText } from '../../preview/CopyText';
import { SavedFiles } from '../../attachments/Attachments';
import { AgentGroup } from '../../agents/Agents';
import { occurrenceKeys, TurnActivity, TurnText, RunInspector, scrollRegion } from '@gaia-framework/code-preview-client/react';

type Props = Pick<CodeSession, 'id' | 'model' | 'message'> & {
  api: CodeClient;
  history: NonNullable<CodeSession['history']>;
  start: number;
  latest: boolean;
  newestTurn: RefObject<HTMLDivElement | null>;
  insertTurn?: InsertTurn;
  inspectAgents?: (activity: NonNullable<Props['history'][number]['activity']>) => void;
  openFile?: (path: string) => void;
};

// Changes in the editor and composer should not redraw completed turns.
export const ConversationTurns = memo(function ConversationTurns({
  api,
  history,
  start,
  latest,
  id,
  model,
  message,
  newestTurn,
  insertTurn,
  inspectAgents,
  openFile,
}: Readonly<Props>) {
  return (
    <>
      {history.map((turn, i) => (
        <TurnRow
          key={id + ':' + (start + i)}
          id={id}
          index={start + i}
          turn={turn}
          model={model}
          api={api}
          message={latest && i === history.length - 1 ? message : undefined}
          openFile={openFile}
          insertTurn={insertTurn}
          inspectAgents={inspectAgents}
          newestTurn={latest && i === history.length - 1 ? newestTurn : undefined}
        />
      ))}
    </>
  );
});

type RowProps = Pick<Props, 'id' | 'model' | 'api' | 'message' | 'openFile' | 'insertTurn' | 'inspectAgents'> & {
  index: number;
  turn: Props['history'][number];
  newestTurn?: Props['newestTurn'];
};

// Reuse the retained rows, including expanded tool panels, when the window slides.
const TurnRow = memo(function TurnRow({
  api,
  id,
  turn,
  index,
  model,
  message,
  newestTurn,
  insertTurn,
  inspectAgents,
  openFile,
}: Readonly<RowProps>) {
  const clarificationKey = occurrenceKeys();
  return (
    <div className="conversation-turn" data-turn={index} ref={newestTurn}>
      <SavedFiles api={api} session={id} files={turn.attachments} />
      <div className="ask">{turn.prompt}</div>
      <PromptActions text={turn.prompt} insertTurn={insertTurn} />
      <AgentGroup agents={turn.activity?.agents} open={() => turn.activity && inspectAgents?.(turn.activity)} />
      <TurnActivity
        api={api}
        sessionId={id}
        openFile={openFile}
        activity={turn.activity}
        model={turn.model ?? model}
        reasoningEffort={turn.reasoningEffort}
        actionsBelow={!!turn.summary}
        summary={turn.summary}
        message={message}
      />
      {turn.steering?.map((note) => {
        const guidanceStatus = () => {
          if (note.status === 'applied') return 'Guidance delivered';
          if (note.status === 'pending') return 'Waiting for the next step…';
          return 'Not delivered · The turn ended before the next step';
        };

        return (
          <div key={note.id} className="steering-update">
            <div className="ask">{note.prompt}</div>
            <small><output>{guidanceStatus()}</output></small>
            <PromptActions text={note.prompt} insertTurn={insertTurn} />
          </div>
        );
      })}
      {turn.clarifications?.map((item) => (
        <blockquote className="clarification" key={clarificationKey(item.question)}>
          <div>{item.question}</div>
          <strong>{item.answer ?? 'Skipped'}</strong>
        </blockquote>
      ))}
      {turn.summary && (
        <>
          <div className="agent-answer">
            <TurnText text={turn.summary} renderCode={snippet} />
          </div>
          <fieldset className="code-run answer-actions" aria-label="Assistant response">
            <AnswerActions id={id} turn={index} text={turn.summary} insertTurn={insertTurn} />
            <RunInspector
              sessionId={id}
              api={api}
              activity={turn.activity}
              model={turn.model ?? model}
              reasoningEffort={turn.reasoningEffort}
            />
          </fieldset>
        </>
      )}
    </div>
  );
});

function snippet(text: string, language: string) {
  return (
    <section className="answer-snippet markdown-code" aria-label={language ? language + ' code' : 'Code'}>
      <span className="code-caption">
        <span>{language || 'Code'}</span>
        {text && <CopyText text={text} label="Copy code" detail={language} />}
      </span>
      <code ref={scrollRegion}>{text}</code>
    </section>
  );
}
