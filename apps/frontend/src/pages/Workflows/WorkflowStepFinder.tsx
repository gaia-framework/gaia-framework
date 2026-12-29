import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { Button } from 'react-bootstrap';
import type { WorkflowNode } from '@gaia-framework/browser-sdk';
import { countLabel, matchesStep, stepKinds, stepTitle } from './workflowGraph';

const pageSize = 20;

interface Props {
  nodes: WorkflowNode[];
  choose: (id: string) => void;
}

export function WorkflowStepFinder({ nodes, choose }: Readonly<Props>) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" className="wf-link-button wf-find-step" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SearchRoundedIcon fontSize="inherit" />
        Find step
      </button>
      {open && <FinderDialog nodes={nodes} choose={choose} close={() => setOpen(false)} />}
    </>
  );
}

export function WorkflowDestination({ nodes, label, value, choose }: Props & { label: string; value: string }) {
  const [open, setOpen] = useState(false);
  const destination = nodes.find((node) => node.id === value);
  if (nodes.length < 12) {
    return (
      <label className="wf-field">
        <span>{label}</span>
        <select value={value} onChange={(event) => choose(event.target.value)}>
          <option value="">Choose next step</option>
          {value && !destination && <option disabled value={value}>Unavailable step · {value}</option>}
          {nodes.map((node) => (
            <option key={node.id} value={node.id}>{stepTitle(node)} · {node.id}</option>
          ))}
        </select>
      </label>
    );
  }

  const placeholder = value ? 'Unavailable step' : 'Choose next step';
  const caption = destination ? stepTitle(destination) : placeholder;
  return (
    <div className="wf-field">
      <span>{label}</span>
      <button
        type="button"
        className="wf-destination"
        aria-haspopup="dialog"
        aria-label={label + ': ' + caption + (value ? ' · ' + value : '')}
        onClick={() => setOpen(true)}
      >
        <span>{caption}{value && <small>{value}</small>}</span>
        <ExpandMoreRoundedIcon fontSize="small" />
      </button>
      {open && (
        <FinderDialog
          title={'Choose next step · ' + label}
          nodes={nodes}
          choose={choose}
          close={() => setOpen(false)}
          destinationId={value}
        />
      )}
    </div>
  );
}

interface FinderProps extends Props {
  close: () => void;
  title?: string;
  destinationId?: string;
}

function FinderDialog({ nodes, choose, close, title = 'Find step', destinationId }: Readonly<FinderProps>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const search = query.trim().toLowerCase();
  const matches = useMemo(() => {
    const filtered = nodes.filter((node) => matchesStep(node, search));
    const exact = filtered.findIndex((node) => node.id.toLowerCase() === search);
    if (exact > 0) filtered.unshift(...filtered.splice(exact, 1));
    return filtered;
  }, [nodes, search]);

  // Navigation can jump to the first match. Editing a connection requires an explicit destination.
  const exact = matches[0]?.id === query.trim();
  const canSubmit = matches.length > 0
    && (destinationId === undefined || (search.length > 0 && (matches.length === 1 || exact)));

  useLayoutEffect(() => {
    const element = dialog.current!;
    if (element.showModal) element.showModal();
    else element.setAttribute('open', '');
    input.current?.focus();
    return () => element.close?.();
  }, []);

  function select(id: string) {
    close();
    choose(id);
  }

  return (
    <dialog
      className="wf-finder"
      aria-labelledby={titleId}
      ref={dialog}
      onCancel={(event) => {
        event.stopPropagation();
        close();
      }}
    >
      <div className="wf-finder-heading">
        <h3 id={titleId}>{title}</h3>
        <Button size="sm" variant="outline-secondary" onClick={close}>Cancel</Button>
      </div>
      <form
        className="wf-field"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) select(matches[0].id);
        }}
      >
        <input
          type="search"
          aria-label="Search steps"
          placeholder="Search by name, type or ID"
          ref={input}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setLimit(pageSize);
          }}
        />
      </form>
      <p role="status">
        {matches.length ? countLabel(matches.length, 'step') : 'No matching steps.'}
        {matches.length > 0 && !canSubmit && ' · Select a destination'}
      </p>
      <div key={search} className="wf-finder-results" data-auto-select={canSubmit || undefined}>
        {matches.slice(0, limit).map((node) => (
          <button key={node.id} type="button" aria-current={node.id === destinationId || undefined} onClick={() => select(node.id)}>
            <strong>{stepTitle(node)}</strong>
            <small>{stepKinds[node.kind]} · {node.id}</small>
          </button>
        ))}
        {limit < matches.length && (
          <Button variant="outline-secondary" size="sm" onClick={() => setLimit(limit + pageSize)}>
            Show more steps
          </Button>
        )}
      </div>
      {destinationId && (
        <Button size="sm" variant="outline-danger" className="mt-2" onClick={() => select('')}>
          Disconnect step
        </Button>
      )}
    </dialog>
  );
}
