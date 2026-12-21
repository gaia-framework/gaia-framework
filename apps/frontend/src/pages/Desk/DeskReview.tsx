import { useEffect, useState } from 'react';
import type { DeskItem } from '@gaia-framework/core-sdk';
import { labels } from './DeskForm';
import { documentEvidence } from './documentEvidence';

export const statusLabels: Record<DeskItem['status'], string> = {
  pending: 'Review', completed: 'Completed', cancelled: 'Canceled', dispatching: 'In progress',
  failed: 'Failed', unknown: 'Check provider',
};

const caption: Record<string, string> = {
  title: 'Title', to: 'To', cc: 'Cc', bcc: 'Bcc', email: 'Email', alias: 'Nickname', phone: 'Phone',
  otherEmails: 'Additional addresses', relationship: 'Relationship', importantDate: 'Important date',
  sourceDocumentId: 'Original document', replySubject: 'Suggested subject', replyBody: 'Suggested email',
  format: 'File format', body: 'Content', action: 'Action', providerAccountId: 'Account reference',
  recipientSources: 'Contact references', attachmentId: 'Attachment reference', resourceId: 'Source reference', version: 'Source version',
  destinationId: 'Destination reference', ids: 'Selected items',
};

const contactKeys = new Set(['id', 'provider', 'providerAccountId', 'version', 'email']);

function completeInput(item: DeskItem) {
  const { input } = item;
  if (!input.title?.trim() || (input.provider !== 'local' && !input.providerAccountId)) return false;
  if (input.kind === 'send' && (!input.to?.length || !input.body?.trim() || input.provider === 'local')) return false;
  if ((input.attachmentId || input.kind === 'document') && !documentEvidence(item)) return false;
  if (input.resourceId && !input.version) return false;

  return (input.recipientSources ?? []).every(source =>
    source.id && source.version && (input.kind === 'contact' ? source.email === input.email : input.to?.includes(source.email))
    && (source.provider === 'local' || (['google', 'microsoft'].includes(source.provider) && source.providerAccountId))
  );
}

function knownFields(item: DeskItem) {
  return Object.keys(item.input).every(key => key === 'kind' || key === 'provider' || Object.hasOwn(caption, key))
    && (item.input.recipientSources ?? []).every(source => Object.keys(source).every(key => contactKeys.has(key)));
}

export function canReview(item: DeskItem) {
  return item.status === 'pending' && Object.hasOwn(labels, item.input.kind) && ['google', 'microsoft', 'local'].includes(item.input.provider) && item.details.length > 0
    && item.details.every(line => typeof line === 'string') && item.details.some(line => line.trim()) && completeInput(item) && /^[a-f0-9]{64}$/.test(item.digest)
    && Number.isInteger(item.revision) && item.revision > 0 && Date.parse(item.expiresAt) > Date.now()
    && knownFields(item);
}

type DraftCheck = () => Promise<{ status: 'changed' | 'unchanged' | 'unavailable' }>;

function DraftStatus({ check }: Readonly<{ check: DraftCheck }>) {
  const [status, setStatus] = useState<'checking' | 'changed' | 'unchanged' | 'unavailable' | 'error'>();
  const messages = {
    checking: 'Checking the mailbox…',
    unchanged: 'The mailbox draft matched at the last check.',
    changed: 'The mailbox draft changed. Open it in your mailbox to see the latest text.',
    unavailable: 'GAIA couldn’t verify this version. Check the draft in your mailbox.',
    error: 'Could not check this draft. Verify your mailbox access and try again.',
  };

  return <div className="desk-selection">
    <span role="status">{status ? messages[status] : 'This is the copy saved by GAIA. Later changes in your mailbox are separate.'}</span>
    <button type="button" disabled={status === 'checking'} onClick={async () => {
      setStatus('checking');
      try {
        setStatus((await check()).status);
      } catch {
        setStatus('error');
      }
    }}>Check mailbox draft</button>
  </div>;
}

export default function DeskReview({ item, busy, choose, edit, download, close, check, canCopyToCloud, accessIssue }: Readonly<{
  item: DeskItem; busy: boolean; choose: (action: 'approve' | 'cancel') => void;
  check?: DraftCheck; canCopyToCloud?: boolean; accessIssue?: string;
  edit: (mode: 'edit' | 'send' | 'copy' | 'attach' | 'cloud') => void; download: () => void; close: () => void;
}>) {
  const { input } = item;
  const privateItem = input.provider === 'local';
  const pending = item.status === 'pending';
  const saved = item.status === 'completed';
  const email = input.kind === 'draft' || input.kind === 'send';
  const fieldLabels = email ? { ...caption, title: 'Subject', body: 'Message' } : caption;
  const reviewLabel = input.kind === 'send' ? 'Review before sending' : 'Review changes';
  const action = privateItem ? 'Save privately' : labels[input.kind];
  const copyable = saved && knownFields(item) && ['draft', 'document'].includes(input.kind);
  const [, refresh] = useState(0);
  useEffect(() => {
    const delay = Date.parse(item.expiresAt) - Date.now();
    if (!pending || !(delay > 0)) return;
    const timer = window.setTimeout(() => refresh(count => count + 1), delay);

    return () => window.clearTimeout(timer);
  }, [pending, item.expiresAt]);

  const valid = canReview(item);
  const blocked = busy || !valid || !!accessIssue;
  const entries = Object.entries(input).filter(([field]) => field !== 'provider' && field !== 'kind');
  const fields = ['to', 'cc', 'bcc', 'title', 'email', 'phone', 'alias', 'otherEmails', 'relationship', 'importantDate', 'format', 'action', 'body', 'replySubject', 'replyBody'];
  const details = entries.filter(([key, value]) => fields.includes(key)
    && !(Array.isArray(value) && value.length === 0)).sort(([a], [b]) => fields.indexOf(a) - fields.indexOf(b));
  const references = entries.filter(([key]) => !fields.includes(key) && key !== 'recipientSources');
  for (const source of input.recipientSources ?? []) {
    references.push(['recipientSources', [source.email, source.provider, source.providerAccountId, source.id, source.version].filter(Boolean).join(' · ')]);
  }
  const fileInfo = documentEvidence(item);

  return <section className="desk-review" aria-label="Item details">
    <div className="desk-line">
      <div>
        <span className="desk-caption">{pending ? reviewLabel : statusLabels[item.status]} · Revision {item.revision}</span>
        <h2 tabIndex={-1}>{labels[input.kind] ?? 'Unsupported action'}</h2>
      </div>
      <button type="button" onClick={close} disabled={busy}>Close</button>
    </div>
    {item.result && <p className="desk-outcome" role="status">{item.result}</p>}
    <div className="desk-context">
      {item.details.map((line, index) => <div className="desk-detail" key={index}>
        {fileInfo && line === fileInfo.line ? fileInfo.name + ' · ' + fileInfo.bytes + ' bytes' : line}
      </div>)}
    </div>
    <dl>
      {details.map(([key, value]) => <div key={key}>
        <dt>{fieldLabels[key] ?? key}</dt>
        <dd>{Array.isArray(value) ? value.join(', ') || 'None' : value}</dd>
      </div>)}
    </dl>
    {(references.length > 0 || fileInfo) && <details className="desk-detail">
      <summary>Verification details</summary>
      {fileInfo && <div>SHA-256 · {fileInfo.hash}</div>}
      {references.map(([field, value], index) => <div key={field + index}>{caption[field] ?? field} · {String(value)}</div>)}
    </details>}
    {pending && valid && accessIssue && <p role="status">{accessIssue}</p>}
    {pending && !valid && <p role="alert">This review is incomplete or expired. Refresh before continuing.</p>}
    {saved && !privateItem && input.kind === 'draft' && check && <DraftStatus key={item.id} check={check} />}
    <div className="desk-actions">
      {pending && <>
        <button disabled={busy} type="button" onClick={() => choose('cancel')}>Discard</button>
        <button disabled={busy || !valid} type="button" onClick={() => canReview(item) && edit('edit')}>Edit</button>
        <button className="desk-primary" disabled={blocked} type="button" onClick={() => canReview(item) && choose('approve')}>{action}</button>
      </>}
      {copyable && <button type="button" onClick={() => edit('copy')}>Revise a copy</button>}
      {copyable && input.kind === 'draft' && <button type="button" onClick={() => edit('send')}>Prepare a separate send</button>}
      {copyable && privateItem && input.kind === 'document' && <>
        <button type="button" onClick={download}>Download</button>
        {canCopyToCloud && <button type="button" onClick={() => edit('cloud')}>Save to cloud</button>}
        <button type="button" onClick={() => edit('attach')}>Attach to new draft</button>
      </>}
    </div>
  </section>;
}
