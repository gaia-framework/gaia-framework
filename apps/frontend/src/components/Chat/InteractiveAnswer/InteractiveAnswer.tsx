import { Component, lazy, Suspense, useId, useMemo, useState, type ReactNode } from 'react';
import { FiAlignLeft, FiChevronDown, FiChevronUp, FiLayers } from 'react-icons/fi';
import { parseAnswer, type Answer } from './answerSchema';
import { parseComposition, resolveBlocks, type Block, type Inputs } from './composition';
import { ChecklistContext, useAnswerChoices, type Status } from './useAnswerChoices';
import type { Entry, Storage } from './AnswerHistory';
import './InteractiveAnswer.css';

const AnswerSurface = lazy(() => import('./AnswerSurface'));
const CompositionSurface = lazy(() => import('./CompositionSurface'));

function textValue({ kind, value }: Block) {
  if (kind === 'checkbox') return value === 'true' ? 'Checked' : 'Unchecked';
  if (['options', 'select', 'checklist', 'button'].includes(kind)) return '';
  return value;
}

function itemState(bits: string | undefined, index: number) {
  return bits?.[index] === '1' ? 'Done' : 'To do';
}

function TextComposition({ blocks, inputs }: Readonly<{ blocks: Block[]; inputs: Inputs }>) {
  return (
    <div className="answer-section answer-text">
      {blocks.filter(block => block.kind !== 'divider').map(block => (
        <section key={block.id}>
          {block.label && <h4>{block.label}</h4>}
          {textValue(block) && <p>{textValue(block)}</p>}
          {!!block.items.length && (
            <ul>
              {block.items.map(({ label, value, detail }, i) => {
                const selected = (block.kind === 'options' || block.kind === 'select') && value === block.value;
                const state = block.kind === 'checklist' ? itemState(inputs.get(block.id), i) : '';
                return (
                  <li key={i}>
                    {selected && <strong>Selected · </strong>}
                    {[state, label, value, detail].filter(Boolean).join(' · ')}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function TextAnswer({ answer, inputs }: Readonly<{ answer: Answer; inputs: Inputs }>) {
  return answer.sections.map(({ heading, items, kind }, index) => (
    <section className="answer-section answer-text" key={index}>
      <h4>{heading}</h4>
      <ul>
        {items.map(({ label, value, detail }, i) => (
          <li key={i}>
            {kind === 'checklist' && itemState(inputs.get('section' + index), i) + ' · '}
            <strong>{label}</strong>{value && ' · ' + value}{detail && ' — ' + detail}
          </li>
        ))}
      </ul>
    </section>
  ));
}

type Props = Readonly<{
  result: unknown;
  invocation: string;
  details?: ReactNode;
  entry?: Entry;
  storage?: Storage;
}>;

function jumpTo(anchor: string) {
  const title = document.getElementById(anchor);
  title?.scrollIntoView({ block: 'center' });
  title?.focus({ preventScroll: true });
}

function Versions({ entry }: Readonly<{ entry: Entry }>) {
  const { previous, newer } = entry;
  return (
    <div className="answer-version">
      {previous && <button type="button" onClick={() => jumpTo(previous.anchor)}>← Previous version</button>}
      {newer && <button type="button" onClick={() => jumpTo(newer)}>Updated version →</button>}
    </div>
  );
}

const statusLabels: Record<Status, string> = {
  local: '',
  loading: 'Loading choices…',
  saving: 'Saving choices…',
  ready: 'Choices save automatically',
  saved: 'Choices saved',
  error: 'Couldn’t sync choices',
  conflict: 'Choices changed elsewhere',
};

// Keep a deterministic text version outside the lazy renderer. The model's
// closing sentence alone may omit some or all of the answer.
class AnswerBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export default function InteractiveAnswer({ result, invocation, details, storage, entry }: Props) {
  const [expanded, setExpanded] = useState(true);
  const [plain, setPlain] = useState(false);
  const contentId = useId();
  const { inputs, change, status, reset, retry } = useAnswerChoices(storage, entry);
  const checklist = useMemo(() => ({ inputs, change }), [inputs, change]);
  const answer = useMemo(() => parseComposition(result) ?? parseAnswer(result), [result]);
  const blocks = useMemo(() => answer?.version === 2 ? resolveBlocks(answer, inputs) : [], [answer, inputs]);
  const diagnostics = details && (
    <details className="answer-details">
      <summary>Tool details</summary>
      {details}
    </details>
  );

  if (!answer) {
    return (
      <div className="answer-host">
        <small>This interactive answer is unavailable.</small>
        {diagnostics}
      </div>
    );
  }

  const text = answer.version === 1
    ? <TextAnswer answer={answer} inputs={inputs} />
    : <TextComposition blocks={blocks} inputs={inputs} />;
  return (
    <div className="answer-host">
      <AnswerBoundary fallback={
        <section className="interactive-answer" aria-label={answer.title}>
          <strong className="answer-title">{answer.title}</strong>
          {text}
        </section>
      }>
        <section className="interactive-answer" aria-label={answer.title}>
          <header className="answer-heading">
            <button type="button" className="answer-title" id={entry?.anchor} aria-expanded={expanded}
              aria-controls={contentId} onClick={() => setExpanded(!expanded)}>
              <FiLayers aria-hidden="true" />
              <span>{answer.title}</span>
              {expanded ? <FiChevronUp /> : <FiChevronDown />}
            </button>
            {expanded && (
              <button type="button" className="answer-mode" aria-label={plain ? 'Interactive view' : 'Text view'}
                title={plain ? 'Show interactive view' : 'Show text view'} onClick={() => setPlain(!plain)}>
                {plain ? <FiLayers /> : <FiAlignLeft />}
                <span>{plain ? 'Interactive' : 'Text view'}</span>
              </button>
            )}
          </header>
          {(entry?.previous || entry?.newer) && <Versions entry={entry} />}
          <div id={contentId} hidden={!expanded}>
            {!plain && blocks.some(block => block.kind === 'input' || block.kind === 'date') && (
              <p className="answer-guidance">AI-generated fields. Keep private information out of them. Text and dates stay in this view.</p>
            )}
            <div hidden={plain}>
              <ChecklistContext.Provider value={checklist}>
                <Suspense fallback={<div className="answer-section" role="status">Preparing interactive answer…</div>}>
                  {answer.version === 1
                    ? <AnswerSurface answer={answer} invocation={invocation} />
                    : <CompositionSurface answer={answer} blocks={blocks} onChange={change} invocation={invocation} />}
                </Suspense>
              </ChecklistContext.Provider>
              {status !== 'local' && (
                <div className="answer-sync">
                  <span>
                    <span role="status">{statusLabels[status]}</span>
                    {status === 'saved' && blocks.some(block => block.kind === 'metric') && (
                      <span> · Changes update this card only</span>
                    )}
                  </span>
                  {status === 'error' || status === 'conflict'
                    ? <button type="button" onClick={retry}>{status === 'error' ? 'Retry' : 'Load latest'}</button>
                    : entry?.parts.some(part => part.controls.some(control => inputs.has(control.id))) && status !== 'loading' && (
                      <button type="button" onClick={reset}>Reset choices</button>
                    )}
                </div>
              )}
            </div>
            {plain && text}
          </div>
        </section>
      </AnswerBoundary>
      {diagnostics}
    </div>
  );
}
