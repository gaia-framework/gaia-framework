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

export function IdentityJournalFilters({
  value,
  update,
}: {
  value: JournalFilters;
  update: (value: JournalFilters) => void;
}) {
  return (
    <div className="mb-3">
      <Form.Control
        aria-label="Search identity journal"
        placeholder="Search journal"
        type="search"
        value={value.query}
        onChange={(event) => update({ ...value, query: event.target.value })}
        className="mb-2"
      />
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
