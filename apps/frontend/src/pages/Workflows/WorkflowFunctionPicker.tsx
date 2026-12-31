import { useMemo, useState } from 'react';
import type { WorkflowCapabilities } from '@gaia-framework/browser-sdk';
import { Field } from './WorkflowFields';

type Descriptor = WorkflowCapabilities['functions'][number];

export function WorkflowFunctionPicker({
  functions,
  value,
  change,
}: Readonly<{
  functions: Descriptor[];
  value: string;
  change: (id: string) => void;
}>) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(40);
  const candidates = useMemo(() => {
    const search = query.trim().toLowerCase();
    if (!search) return functions;
    return functions.filter((fn) =>
      [fn.name, fn.registrationId, fn.description].join(' ').toLowerCase().includes(search),
    );
  }, [functions, query]);
  const visible = candidates.slice(0, limit);
  const current = functions.find((fn) => fn.name === value);
  const includeSelection = value && !visible.some((fn) => fn.name === value);
  return (
    <>
      {functions.length > 12 && (
        <Field label="Find a function">
          <input
            type="search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setLimit(40);
            }}
          />
        </Field>
      )}
      <Field label="GAIA function">
        <select value={value} onChange={(event) => change(event.target.value)}>
          <option value="">Select a function</option>
          {includeSelection && (
            <option value={value}>
              {value}
              {current ? '' : ' (unavailable)'}
            </option>
          )}
          {visible.map((fn) => (
            <option key={fn.name}>{fn.name}</option>
          ))}
        </select>
      </Field>
      {query && !candidates.length && (
        <p className="wf-muted" role="status">
          No matching functions.
        </p>
      )}
      {visible.length < candidates.length && (
        <button type="button" className="wf-link-button" onClick={() => setLimit(limit + 40)}>
          Show more functions ({candidates.length - visible.length})
        </button>
      )}
      {current?.description && <p className="wf-muted">{current.description}</p>}
    </>
  );
}
