import { createElement, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import {
  FiActivity, FiCalendar, FiCheck, FiChevronDown, FiClock, FiCompass, FiHeart,
  FiInfo, FiMapPin, FiMusic, FiStar, FiSun, FiTrendingUp, FiZap,
} from 'react-icons/fi';
import { Checklist, Quiz } from './AnswerSections';
import { ConnectedBlock } from './ConnectedBlock';
import { VisualBlock } from './VisualBlock';
import { connected, controls, sliderSettings, visuals, type Block } from './composition';
import './ComposeBlocks.css';

type Child = { id: string; label: string; content: ReactNode };
type Layout = {
  kind: string;
  label: string;
  value: string;
  parts: Child[];
  items: Block['items'];
  figuresOnly: boolean;
};

function Tabs({ label, parts: children }: Readonly<Pick<Layout, 'label' | 'parts'>>) {
  const [current, setCurrent] = useState(0);
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  const index = Math.min(current, children.length - 1);

  function navigate(event: KeyboardEvent) {
    const count = children.length;
    const keys: Record<string, number> = {
      ArrowRight: (index + 1) % count,
      ArrowLeft: (index + count - 1) % count,
      Home: 0,
      End: count - 1,
    };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    const next = keys[event.key];
    setCurrent(next);
    bar.current?.querySelectorAll('button')[next]?.focus();
  }

  return (
    <div className="compose-tabs">
      <div ref={bar} role="tablist" tabIndex={-1} aria-label={label || 'Sections'} onKeyDown={navigate}>
        {children.map((part, i) => (
          <button role="tab" type="button" key={part.id} id={id + '-tab-' + i} aria-selected={index === i}
            aria-controls={id + '-panel-' + i} tabIndex={index === i ? 0 : -1} onClick={() => setCurrent(i)}>
            {part.label || 'Section ' + (i + 1)}
          </button>
        ))}
      </div>
      {children.map((part, i) => (
        <div key={part.id} role="tabpanel" id={id + '-panel-' + i} tabIndex={0}
          aria-labelledby={id + '-tab-' + i} hidden={index !== i}>
          {part.content}
        </div>
      ))}
    </div>
  );
}

export function LayoutBlock(props: Readonly<Layout>) {
  const { kind, label, value, parts, items } = props;
  const children = parts.length ? parts : items.map((item, i) => ({
    id: 'inline_' + i,
    label: item.label,
    content: (
      <div className="compose-copy">
        {kind !== 'tabs' && kind !== 'accordion' && <strong>{item.label}</strong>}
        {item.value && <span>{item.value}</span>}
        {item.detail && <small>{item.detail}</small>}
      </div>
    ),
  }));
  if (kind === 'tabs' && children.length) return <Tabs label={label} parts={children} />;
  if (kind === 'accordion' && !label && !value && parts.length === 1) return <>{parts[0].content}</>;
  const body = value && (kind === 'card' || kind === 'accordion' || !/^\d+$/.test(value)) && <span className="compose-note">{value}</span>;
  if (kind === 'accordion' && !children.length) {
    return <div className="compose-accordion"><details>
      <summary>{label || 'Details'}<FiChevronDown aria-hidden /></summary>
      <div>{body}</div>
    </details></div>;
  }

  return (
    <div className={'compose-group compose-' + kind + (kind === 'row' && props.figuresOnly ? ' compose-figures' : '')}>
      {label && <h4 className="compose-label">{label}</h4>}
      {body}
      {kind === 'accordion' ? children.map((part, i) => (
        <details key={part.id}>
          <summary>{part.label || 'Section ' + (i + 1)}<FiChevronDown aria-hidden /></summary>
          <div>{part.content}</div>
        </details>
      )) : children.map(part => <div className="compose-cell" key={part.id}>{part.content}</div>)}
    </div>
  );
}

type Content = Pick<Block, 'kind' | 'label' | 'value' | 'items'>;
type Props = Content & { change: (next: string) => void; config: string; storageKey: string; search?: string };

function includesValue(text: string, value: string) {
  return !value || text.split(/[^\p{L}\p{N}_.-]+/u).includes(value) || text.includes(value + '/');
}

function Choices({ items, label, value, change }: Readonly<Props>) {
  const group = useId();
  const compact = items.length === 3 && items.every(item =>
    item.label.length <= 12 && item.detail.length <= 16 && item.value.length <= 16);
  return (
    <fieldset className="compose-choices">
      <legend className="compose-label">{label}</legend>
      <div className={compact ? 'compact-options' : undefined}>
        {items.map(item => (
          <label key={item.value}>
            <input type="radio" name={group} value={item.value} checked={item.value === value}
              onChange={() => change(item.value)} />
            <strong>{item.label}</strong>
            {!includesValue(item.label + ' ' + item.detail, item.value) && item.value !== item.label && <span>{item.value}</span>}
            {item.detail && <small>{item.detail}</small>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function InputBlock(props: Readonly<Props>) {
  const { label, value, kind, items, config, change } = props;
  const id = useId();
  if (kind === 'options') return <Choices {...props} />;
  if (kind === 'checkbox') {
    return (
      <label className="compose-check">
        <input type="checkbox" checked={value === 'true'} onChange={e => change(String(e.target.checked))} />
        <span className="answer-box" aria-hidden>{value === 'true' && <FiCheck />}</span>
        <strong>{label}</strong>
      </label>
    );
  }

  if (kind === 'slider') {
    const { min, max, step } = sliderSettings(config);
    return (
      <div className="compose-slider">
        <label className="compose-label" htmlFor={id}>{label}</label>
        <output htmlFor={id}>{Number(value).toLocaleString()}</output>
        <input type="range" id={id} min={min} max={max} step={step} value={value}
          onChange={e => change(e.target.value)} />
        <small>{min.toLocaleString()}</small>
        <small>{max.toLocaleString()}</small>
      </div>
    );
  }

  const selected = items.find(item => item.value === value);
  return (
    <div className="compose-field">
      <label className="compose-label" htmlFor={id}>{label}</label>
      {kind === 'select' ? (
        <select id={id} value={value} onChange={e => change(e.target.value)}>
          {items.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      ) : (
        <input type={kind === 'date' ? 'date' : 'text'} autoComplete="off" maxLength={180}
          id={id} value={value} onChange={e => change(e.target.value)} />
      )}
      {kind === 'select' && selected?.detail && <small>{selected.detail}</small>}
    </div>
  );
}

const icons = new Map(Object.entries({
  activity: FiActivity, calendar: FiCalendar, check: FiCheck, clock: FiClock, compass: FiCompass,
  heart: FiHeart, info: FiInfo, location: FiMapPin, music: FiMusic, star: FiStar, sun: FiSun,
  trend: FiTrendingUp, zap: FiZap,
}));

const markdownTags = ['p', 'em', 'strong', 'ul', 'ol', 'li', 'code', 'br', 'blockquote'];

function ContentBlock({ kind, label, value, items }: Readonly<Content>) {
  if (kind === 'divider') return <hr />;
  if (kind === 'badge') return <span className="compose-badge">{[label, value].filter(Boolean).join(' · ')}</span>;
  if (kind === 'heading') return (
    <div className="compose-copy">
      <h4 className="compose-heading">{label || value}</h4>
      {label && value && value !== label && <small>{value}</small>}
    </div>
  );
  if (kind === 'icon') {
    const Icon = icons.get(value.toLowerCase()) ?? FiInfo;
    return <span className="compose-icon">{createElement(Icon, { 'aria-hidden': !!label, 'aria-label': label || value })}{label}</span>;
  }

  return (
    <div className="compose-copy">
      {label && <h4 className="compose-label">{label}</h4>}
      {kind === 'markdown'
        ? <Markdown skipHtml allowedElements={markdownTags} unwrapDisallowed>{value.replaceAll('\\n', '\n')}</Markdown>
        : <span>{value}</span>}
      {items.map((item, i) => <div key={i}>
        <strong>{item.label}</strong> {[item.value, item.detail].filter(Boolean).join(' · ')}
      </div>)}
    </div>
  );
}

export function ComposeBlock(props: Readonly<Props>) {
  const { kind, label, items, storageKey, value } = props;
  if (controls.some(control => control === kind)) return <InputBlock {...props} />;
  if (visuals.some(visual => visual === kind)) {
    return <>
      <VisualBlock kind={kind} label={label} items={items} value={value} search={props.search} />
      {props.config === 'fixed-chart' && <small>Fixed chart · Adjusting the controls leaves these values unchanged.</small>}
    </>;
  }
  if (connected.some(action => action === kind)) {
    return <ConnectedBlock kind={kind} label={label} items={items} value={value}
      action={props.config === 'create_tasks' ? 'reminder' : 'draft'} />;
  }
  if (kind === 'checklist') return <Checklist heading={label} items={items} storageKey={storageKey} />;
  if (kind === 'quiz') return <Quiz heading={label} items={items} />;
  return <ContentBlock {...props} />;
}
