import { useState } from 'react';
import { Form } from 'react-bootstrap';
import type { InsightSource } from '@gaia-framework/browser-sdk';

type Props = {
  sources: InsightSource[];
  selected: string[];
  toggle: (id: string) => void;
};

const destinations = ['project', 'assistant'];
function group(kind: string) {
  if (destinations.includes(kind)) return 2;
  if (kind === 'unavailable') return 3;
  return ['memory', 'activity', 'recall', 'identity'].includes(kind) ? 0 : 1;
}

const headings = ['GAIA sources', 'Connected accounts', 'Projects and assistants', 'Unavailable grants'];

export default function InsightSources({ sources, selected, toggle }: Readonly<Props>) {
  const [query, setQuery] = useState('');
  const [granted, setGranted] = useState(false);
  const filterable = sources.length > 8;
  const filtered = filterable
    ? sources.filter(
        (s) =>
          (!granted || selected.includes(s.id)) &&
          (s.label + ' ' + s.kind).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
      )
    : sources;
  return (
    <>
      {filterable && (
        <div className="insight-source-filter">
          <input
            type="search"
            placeholder="Find a source, project or assistant"
            aria-label="Find a source, project or assistant"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
          <button type="button" aria-pressed={granted} onClick={() => setGranted(!granted)}>
            Selected only ({selected.length})
          </button>
        </div>
      )}
      {filterable && !filtered.length && <p role="status">No sources match this filter.</p>}
      {headings.map((heading, index) => {
        const list = filtered.filter((s) => group(s.kind) === index);
        if (!list.length) return null;
        return (
          <div key={heading} className="insight-source-group">
            {index !== 0 && <h3>{heading}</h3>}
            <div className="insight-options">
              {list.map((s) => (
                <Form.Check
                  key={s.id}
                  type="checkbox"
                  id={'grant-' + s.id}
                  checked={selected.includes(s.id)}
                  disabled={s.kind === 'unavailable' && !selected.includes(s.id)}
                  onChange={() => toggle(s.id)}
                  label={
                    <>
                      <strong>{s.label}</strong>
                      <small>{s.description}</small>
                    </>
                  }
                />
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}
