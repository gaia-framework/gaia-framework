import { useLayoutEffect, useRef } from 'react';
import { Alert, Modal } from 'react-bootstrap';
import { FiArrowLeft, FiChevronRight, FiExternalLink } from 'react-icons/fi';
import type { IdentityEntryDetail, IdentityJournalRecord } from '@gaia-framework/browser-sdk';
import { IdentityDialogHeader } from './IdentityDialogHeader';

export type InspectedEntry = IdentityEntryDetail & { revisions: IdentityJournalRecord[] };

const relationships: Record<string, string> = {
  derived_from: 'Based on this entry',
  same_experience: 'From the same experience',
  supports: 'Supporting evidence',
  contradicts: 'Contradictory evidence',
  supersedes: 'Replaces this entry',
};

const authors: Record<IdentityJournalRecord['author'], string> = {
  owner: 'Edited by you',
  identity: 'Recorded by the assistant',
  shared: 'Shared from an assistant',
};

const actionLabels: Record<string, string> = {
  propose_self_memory: 'Propose journal entry',
  get_adaptive_identity: 'Read identity profile',
  get_self_memory: 'Read journal entry',
  search_self_memories: 'Search journal',
};

function readable(value: string) {
  return value.replace(/[_-]+/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
}

function revisionChanges(record: IdentityJournalRecord, previous?: IdentityJournalRecord) {
  if (!previous) return record.revision === 1 ? 'First recorded version' : undefined;
  const changes = [];
  if (record.content !== previous.content) changes.push('Wording changed');
  if (record.pinned !== previous.pinned) changes.push(record.pinned ? 'Pinned' : 'Unpinned');
  if (record.retired !== previous.retired) changes.push(record.retired ? 'Retired' : 'Restored');
  return changes.join(' · ');
}

function Revision({
  record,
  entry,
  previous,
}: Readonly<{
  record: IdentityJournalRecord;
  entry: IdentityJournalRecord;
  previous?: IdentityJournalRecord;
}>) {
  const changes = revisionChanges(record, previous);
  const current = record.revision === entry.revision;
  const source =
    '/conversations/' +
    encodeURIComponent(record.conversationId) +
    '?messageId=' +
    encodeURIComponent(record.messageId);
  return (
    <li className="identity-revision">
      <div className="identity-revision-heading">
        <strong>Revision {record.revision}</strong>
        {current && <span className="identity-state-label">Current</span>}
      </div>
      <div className="identity-record-meta">
        {authors[record.author]} ·{' '}
        <time dateTime={record.recordedAt}>
          {new Date(record.recordedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
        </time>
      </div>
      {changes && <div className="identity-record-meta">{changes}</div>}
      {(!current || record.content !== entry.content) && <p>{record.content}</p>}
      {record.evidence && (
        <blockquote>
          <span className="identity-record-meta">Source excerpt</span>
          {record.evidence}
        </blockquote>
      )}
      <a className="identity-source-link" href={source} target="_blank" rel="noreferrer">
        Open source message <FiExternalLink aria-hidden="true" />
        <span className="visually-hidden">(opens in a new tab)</span>
      </a>
    </li>
  );
}

export function IdentityEvidenceDialog({
  detail,
  busy,
  canGoBack,
  error,
  onBack,
  onInspect,
  onClose,
}: Readonly<{
  detail: InspectedEntry | undefined;
  busy: boolean;
  canGoBack: boolean;
  error: string;
  onBack: () => void;
  onInspect: (id: string) => void;
  onClose: () => void;
}>) {
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const returningFrom = useRef<string | undefined>(undefined);
  const previous = useRef<string | undefined>(undefined);
  const id = detail?.entry.id;
  useLayoutEffect(() => {
    if (id && previous.current && previous.current !== id) {
      const row = Array.from(
        body.current?.querySelectorAll<HTMLButtonElement>('[data-related-id]') ?? [],
      ).find((item) => item.dataset.relatedId === returningFrom.current);
      if (row) row.focus();
      else {
        if (body.current) body.current.scrollTop = 0;
        heading.current?.focus({ preventScroll: true });
      }
    }
    returningFrom.current = undefined;
    previous.current = id;
  }, [id]);
  return (
    <Modal
      className="identity-dialog identity-evidence-dialog"
      show={!!detail}
      onHide={onClose}
      aria-labelledby="identity-evidence-title"
      centered
      scrollable
    >
      <IdentityDialogHeader id="identity-evidence-title" title="Evidence and changes" onClose={onClose} />
      <Modal.Body ref={body}>
        {error && (
          <Alert variant="danger" role="alert">
            {error}
          </Alert>
        )}
        {detail && (
          <>
            {canGoBack && (
              <button
                type="button"
                className="identity-entry-back"
                onClick={() => {
                  returningFrom.current = id;
                  onBack();
                }}
              >
                <FiArrowLeft aria-hidden="true" /> Back to previous entry
              </button>
            )}
            <div className="identity-entry-summary">
              <span className="identity-record-meta">{readable(detail.entry.kind)}</span>
              <h3 ref={heading} tabIndex={-1}>
                {detail.entry.content}
              </h3>
            </div>
            {!!detail.related.length && (
              <section aria-labelledby="identity-related-title">
                <h3 id="identity-related-title">Related journal entries</h3>
                <ul className="identity-record-list">
                  {detail.related.map(({ relation, entry }) => (
                    <li key={relation + ':' + entry.id}>
                      <button
                        type="button"
                        data-related-id={entry.id}
                        aria-disabled={busy}
                        onClick={() => !busy && onInspect(entry.id)}
                        className="identity-related-row"
                      >
                        <span>
                          <span className="identity-record-meta">
                            {relationships[relation] ?? readable(relation)}
                          </span>
                          <span className="identity-related-content">{entry.content}</span>
                        </span>
                        <FiChevronRight aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {!!detail.actions.length && (
              <section aria-labelledby="identity-actions-title">
                <h3 id="identity-actions-title">Action receipts</h3>
                <ul className="identity-record-list">
                  {detail.actions.map((action, index) => (
                    <li className="identity-action-row" key={action.functionName + index}>
                      <span title={action.functionName}>
                        {actionLabels[action.functionName] ?? readable(action.functionName)}
                      </span>
                      <span className="identity-state-label">{readable(action.status)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <section aria-labelledby="identity-revisions-title">
              <h3 id="identity-revisions-title">Revisions</h3>
              {detail.revisions.length ? (
                <ol className="identity-record-list">
                  {detail.revisions.map((record, index) => (
                    <Revision
                      key={record.revision}
                      record={record}
                      entry={detail.entry}
                      previous={
                        detail.revisions[index + 1]?.revision === record.revision - 1
                          ? detail.revisions[index + 1]
                          : undefined
                      }
                    />
                  ))}
                </ol>
              ) : (
                <p className="identity-record-meta">No revisions available.</p>
              )}
            </section>
          </>
        )}
      </Modal.Body>
    </Modal>
  );
}
