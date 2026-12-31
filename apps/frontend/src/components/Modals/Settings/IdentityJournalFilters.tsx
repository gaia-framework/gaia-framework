import { useEffect, useMemo, useRef, useState } from 'react';
import { FiSearch, FiX } from 'react-icons/fi';
import { Form } from 'react-bootstrap';
import { IdentityChoicePicker } from './IdentityChoicePicker';
import type {
  IdentityJournalFilter,
  IdentityJournalKind,
  IdentityJournalRecord,
} from '@gaia-framework/browser-sdk';

const kinds: IdentityJournalKind[] = ['experience', 'reflection', 'preference', 'lesson'];

export interface JournalFilters {
  query: string;
  kind: IdentityJournalKind | '';
  author: IdentityJournalRecord['author'] | '';
  status: 'active' | 'retired' | '';
  from: string;
  through: string;
}

export const initialFilters: JournalFilters = {
  query: '',
  kind: '',
  author: '',
  status: '',
  from: '',
  through: '',
};

function dayBoundary(value: string, nextDay = false): string | undefined {
  if (!value) return undefined;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day + (nextDay ? 1 : 0)).toISOString();
}

export function journalFilter(fields: JournalFilters, destination: string): IdentityJournalFilter {
  return {
    query: fields.query.trim() || undefined,
    kind: fields.kind || undefined,
    author: fields.author || undefined,
    from: dayBoundary(fields.from),
    to: dayBoundary(fields.through, true),
    status: fields.status || undefined,
    projectId: destination === 'personal' ? null : destination || undefined,
  };
}

// Typing updates the field immediately. Wait for a pause before refreshing remote results.
export function useJournalFilter(
  { query, kind, author, status, from, through }: JournalFilters,
  destination: string,
) {
  const [settledQuery, setSettledQuery] = useState(query);
  useEffect(() => {
    if (!query.trim()) {
      setSettledQuery('');
      return;
    }
    const timer = window.setTimeout(() => setSettledQuery(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  return useMemo(
    () => journalFilter({ query: settledQuery, kind, author, status, from, through }, destination),
    [settledQuery, kind, author, status, from, through, destination],
  );
}

export function IdentityJournalFilters({
  value,
  update,
}: Readonly<{
  value: JournalFilters;
  update: (value: JournalFilters) => void;
}>) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="identity-journal-filters mb-3">
      <div className="identity-journal-search">
        <FiSearch aria-hidden="true" />
        <Form.Control
          ref={input}
          aria-label="Search identity journal"
          placeholder="Search journal"
          type="search"
          value={value.query}
          onChange={(event) => update({ ...value, query: event.target.value })}
        />
        {value.query && (
          <button
            type="button"
            aria-label="Clear journal search"
            onClick={() => {
              update({ ...value, query: '' });
              input.current?.focus();
            }}
          >
            <FiX aria-hidden="true" />
          </button>
        )}
      </div>
      <details>
        <summary>Journal filters</summary>
        <div className="row g-2 mt-1">
          <Form.Group className="col-sm-6" controlId="identity-entry-kind">
            <IdentityChoicePicker
              id="identity-choice-kind"
              label="Entry type"
              value={value.kind}
              choices={[
                { value: '', label: 'All entry types' },
                ...kinds.map((kind) => ({ value: kind, label: kind })),
              ]}
              onChange={(next) => update({ ...value, kind: next as JournalFilters['kind'] })}
            />
          </Form.Group>
          <Form.Group className="col-sm-6" controlId="identity-entry-author">
            <IdentityChoicePicker
              id="identity-choice-author"
              label="Author"
              value={value.author}
              choices={[
                { value: '', label: 'All authors' },
                { value: 'identity', label: 'Identity' },
                { value: 'owner', label: 'Owner' },
                { value: 'shared', label: 'Shared lesson' },
              ]}
              onChange={(next) => update({ ...value, author: next as JournalFilters['author'] })}
            />
          </Form.Group>
          <Form.Group className="col-sm-6" controlId="identity-entry-status">
            <IdentityChoicePicker
              id="identity-choice-status"
              label="Status"
              value={value.status}
              choices={[
                { value: '', label: 'All statuses' },
                { value: 'active', label: 'Active' },
                { value: 'retired', label: 'Retired' },
              ]}
              onChange={(next) => update({ ...value, status: next as JournalFilters['status'] })}
            />
          </Form.Group>
          <Form.Group className="col-sm-6" controlId="identity-filter-from">
            <Form.Label>From date</Form.Label>
            <Form.Control
              type="date"
              value={value.from}
              max={value.through || undefined}
              onChange={(event) => update({ ...value, from: event.target.value })}
            />
          </Form.Group>
          <Form.Group className="col-sm-6" controlId="identity-filter-through">
            <Form.Label>Through date</Form.Label>
            <Form.Control
              type="date"
              value={value.through}
              min={value.from || undefined}
              onChange={(event) => update({ ...value, through: event.target.value })}
            />
          </Form.Group>
        </div>
      </details>
    </div>
  );
}
