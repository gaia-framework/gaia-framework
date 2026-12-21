import { ChecklistContext } from './useAnswerChoices';
import { useContext, useId, useState } from 'react';
import { FiArrowDown, FiCheck, FiChevronLeft, FiChevronRight, FiRotateCcw } from 'react-icons/fi';
import type { SectionProps } from './answerSchema';

export function Checklist({ heading, items, storageKey }: SectionProps & { storageKey: string }) {
  const context = useContext(ChecklistContext);
  const suffix = storageKey.slice(storageKey.lastIndexOf(':') + 1);
  const id = /^\d+$/.test(suffix) ? 'section' + suffix : suffix;
  const bits = context?.inputs.get(id);
  const checked = items.map((_, index) => bits?.[index] === '1');
  const count = checked.filter(Boolean).length;

  function update(next: boolean[]) {
    context?.change(id, next.map(Number).join(''));
  }

  return (
    <section className="answer-section" aria-label={heading}>
      <div className="answer-row">
        <h4>{heading}</h4>
        <output>{count} of {items.length} done</output>
        <button type="button" className="answer-icon" aria-label="Reset checklist" title="Reset checklist"
          disabled={!count} onClick={() => update(checked.map(() => false))}><FiRotateCcw /></button>
      </div>
      <progress aria-label="Checklist progress" value={count} max={items.length} />
      {items.map(({ label, detail }, index) => (
        <label className="answer-task" key={index}>
          <input type="checkbox" checked={checked[index]}
            onChange={() => update(checked.map((done, i) => i === index ? !done : done))} />
          <span className="answer-box" aria-hidden="true">{checked[index] && <FiCheck />}</span>
          <span><strong>{label}</strong>{detail && <small>{detail}</small>}</span>
        </label>
      ))}
    </section>
  );
}

export function Comparison({ heading, items }: SectionProps) {
  const [selection, setSelection] = useState<number[]>([]);
  const all = selection.length === 0;
  const toggle = (index: number) => setSelection(current => current.includes(index)
    ? current.filter(i => i !== index) : [...current, index]);

  return (
    <section className="answer-section" aria-label={heading}>
      <div className="answer-row">
        <h4>{heading}</h4>
        {!all && <button type="button" onClick={() => setSelection([])}>Show all</button>}
      </div>
      {items.length > 3 && (
        <div className="answer-filters" role="group" aria-label="Filter options">
          {items.map(({ label }, index) => (
            <button key={index} type="button" aria-pressed={selection.includes(index)}
              onClick={() => toggle(index)}>{label}</button>
          ))}
        </div>
      )}
      <div className="answer-grid">
        {items.map(({ label, detail, value }, index) => (all || selection.includes(index)) && (
          <div key={index} className="answer-option">
            <strong>{label}</strong>
            <span>{value}</span>
            <small>{detail}</small>
          </div>
        ))}
      </div>
    </section>
  );
}

export function Bars({ heading, items }: SectionProps) {
  const [sorted, setSorted] = useState(false);
  const data = sorted ? [...items].sort((a, b) => Number(b.value) - Number(a.value)) : items;
  const max = Math.max(...items.map(item => Number(item.value)));

  return (
    <section className="answer-section" aria-label={heading}>
      <div className="answer-row">
        <h4>{heading}</h4>
        <button type="button" aria-pressed={sorted} onClick={() => setSorted(!sorted)}>
          <FiArrowDown /> Highest first
        </button>
      </div>
      <div className="answer-series">
        {data.map(({ label, value, detail }, index) => (
          <div className="answer-stat" key={index}>
            <span>{label}</span>
            <div className="answer-track" aria-hidden="true">
              <div style={{ width: max ? (Number(value) / max * 100) + '%' : 0 }} />
            </div>
            <strong>{value}</strong>
            {detail && <small>{detail}</small>}
          </div>
        ))}
      </div>
    </section>
  );
}

export function Quiz({ heading, items }: SectionProps) {
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const answerId = useId();

  function goTo(next: number) {
    setIndex(next);
    setRevealed(false);
  }

  return (
    <section className="answer-section" aria-label={heading}>
      <div className="answer-row">
        <h4>{heading}</h4>
        <output>Card {index + 1} of {items.length}</output>
      </div>
      <div className="answer-flashcard" aria-live="polite">
        <strong>{items[index].label}</strong>
        <div id={answerId} hidden={!revealed}>
          {items[index].value && items[index].value !== items[index].detail && <strong>{items[index].value} · </strong>}
          {items[index].detail}</div>
      </div>
      <div className="answer-row">
        <button type="button" aria-expanded={revealed} aria-controls={answerId}
          onClick={() => setRevealed(!revealed)}>{revealed ? 'Hide answer' : 'Reveal answer'}</button>
        <button type="button" className="answer-icon" aria-label="Previous card" disabled={!index}
          onClick={() => goTo(index - 1)}><FiChevronLeft /></button>
        <button type="button" className="answer-icon" aria-label="Next card" disabled={index === items.length - 1}
          onClick={() => goTo(index + 1)}><FiChevronRight /></button>
      </div>
    </section>
  );
}
