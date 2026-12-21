import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { FiFileText, FiInbox, FiUsers, FiMail, FiSearch, FiRefreshCw, FiChevronRight } from 'react-icons/fi';
import type { DeskInput, DeskItem, DeskEntry } from '@gaia-framework/core-sdk';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import DeskForm, { type Account, hasReviewAccess, labels, permitted } from './DeskForm';
import InboxBriefings from './InboxBriefings';
import MailFollowUps from './MailFollowUps';
import DeskReview, { canReview, statusLabels } from './DeskReview';
import { matchesAttachment, verifiedDownload } from './documentEvidence';
import { providerSetupIssue } from './deskErrors';
import './Desk.css';

const groups = [
  { title: 'People', summary: 'Save addresses and nicknames.', icon: FiUsers, actions: ['contact'] },
  { title: 'Mail', summary: 'Draft mail and track replies.', icon: FiInbox, actions: ['draft', 'summary', 'organize', 'send'] },
  { title: 'Files', summary: 'Create, compare or update files.', icon: FiFileText, actions: ['document', 'folder', 'compare', 'edit', 'copy', 'rename', 'move'] },
] as const;

type Editing = { input: DeskInput; id?: string; revision?: number };

function failureMessage(error: unknown) {
  const setup = providerSetupIssue(error);
  if (setup) return setup;
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  switch (status) {
    case 400: return 'Check the selected account, fields and addresses. Each recipient should appear only once.';
    case 403: return 'Check account permissions in Integrations. Your server may also restrict this action.';
    case 404: return 'This selection expired or is unavailable. Return to your desk and choose it again.';
    case 409: return 'A contact, source or review changed. Reload the item and verify your selection again.';
    case 422: return 'This change is unsupported. Check the original in the connected service.';
    case 429: return 'Too many recent requests. Wait a moment, then refresh to check the result.';
    default: return 'Could not confirm this action. Check the latest status before trying again.';
  }
}

export default function DeskPage() {
  const { theme } = useTheme();
  const { integrationsService } = useServices();
  const desk = integrationsService.desk;
  const navigate = useNavigate();
  const { id } = useParams();
  const [items, setItems] = useState<DeskItem[]>([]);
  const [contacts, setContacts] = useState<DeskEntry[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [tracking, setTracking] = useState<'replies' | 'inbox'>();
  const [editing, setEditing] = useState<Editing>();
  const [item, setItem] = useState<DeskItem>();
  const [busy, setBusy] = useState(true);
  const [query, setQuery] = useState('');
  const [reload, refresh] = useState(0);
  const [error, report] = useState('');
  const [loadingAccounts, setLoadingAccounts] = useState(2);
  const [unavailable, warn] = useState<string[]>([]);
  const lock = useRef(false);
  const generation = useRef(0);
  const root = useRef<HTMLElement>(null);
  const errorAlert = useRef<HTMLDivElement>(null);
  const accountsReady = loadingAccounts === 0 && unavailable.length === 0;

  useEffect(() => {
    const current = ++generation.current;
    setBusy(true);
    setTracking(undefined);
    setItem(undefined);
    setEditing(undefined);
    report('');
    setAccounts([]);
    warn([]);
    setLoadingAccounts(2);

    // Private reviews never wait for a mailbox. Append successful providers so a
    // slow response cannot change the account selected in an open form.
    async function loadProvider(name: 'Google' | 'Microsoft') {
      try {
        const response = name === 'Google'
          ? await integrationsService.listGoogleAccounts() : await integrationsService.listMicrosoftAccounts();
        if (current !== generation.current) return;
        const rows = response.accounts.filter(account => account.status === 'connected').map(account => ({
          provider: account.provider,
          id: account.providerAccountId,
          label: name + ' · ' + (account.email ?? account.providerAccountUsername),
          permissions: account.enabledCapabilities.filter(permission => (account.grantedCapabilities as string[]).includes(permission)),
        }));
        setAccounts(previous => [...previous, ...rows]);
      } catch {
        if (current === generation.current) warn(previous => [...previous, name]);
      } finally {
        if (current === generation.current) setLoadingAccounts(count => count - 1);
      }
    }
    void loadProvider('Google');
    void loadProvider('Microsoft');

    const list = async () => {
      const [content, review] = await Promise.all([desk.listDesk(), id ? desk.getDeskItem(id) : undefined]);
      if (current !== generation.current) return;
      setItems(review ? [review, ...content.items.filter(row => row.id !== review.id)] : content.items);
      setContacts(content.contacts);
      setItem(review);
    };
    void list().catch(() => {
      if (current !== generation.current) return;
      setItems([]);
      setContacts([]);
      report('Could not refresh your desk. Check your connection and try again.');
    }).finally(() => {
      if (current === generation.current) setBusy(false);
    });

    return () => { generation.current = current + 1; };
  }, [desk, integrationsService, id, reload]);

  useEffect(() => {
    root.current?.scrollTo?.(0, 0);
    if (editing || tracking || item) {
      root.current?.querySelector<HTMLElement>('.desk-form h2, .desk-review h2')?.focus({ preventScroll: true });
    }
  }, [id, editing, tracking, item]);

  useEffect(() => {
    if (!error) return;
    errorAlert.current?.focus();
    errorAlert.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  function home() {
    setEditing(undefined);
    setItem(undefined);
    void navigate('/desk');
    refresh(count => count + 1);
  }

  async function perform(work: () => Promise<DeskItem>) {
    if (lock.current) return;
    const current = generation.current;
    lock.current = true;
    setBusy(true);
    report('');
    try {
      const response = await work();
      if (current !== generation.current) return;
      setEditing(undefined);
      if (id !== response.id) {
        setItem(undefined);
        void navigate('/desk/' + encodeURIComponent(response.id));
      } else {
        setItem(response);
        setItems(previous => [response, ...previous.filter(row => row.id !== response.id)]);
      }
    } catch (error) {
      if (current !== generation.current) return;
      // A lost decision response can mean the provider already completed the action.
      // Only a new read may enable the decision again. Preserve unsaved form edits.
      if (!editing) setItem(undefined);
      report(failureMessage(error));
    } finally {
      lock.current = false;
      if (current === generation.current) setBusy(false);
    }
  }

  async function decide(record: DeskItem, decision: 'approve' | 'cancel') {
    if (decision === 'approve' && record.input.attachmentId) {
      const source = await desk.getDeskItem(record.input.attachmentId);
      if (!matchesAttachment(record, source)) {
        throw Object.assign(new Error('Attachment changed.'), { status: 409 });
      }
    }

    if (decision === 'approve' && (!canReview(record) || !hasReviewAccess(record.input, accounts)))
      throw Object.assign(new Error('Review changed.'), { status: 409 });

    return desk.decideDesk(record.id, { decision, digest: record.digest, revision: record.revision, reviewVersion: 1 });
  }

  async function download(record: DeskItem) {
    try {
      const response = await desk.downloadDeskDocument(record.id);
      const url = URL.createObjectURL(await verifiedDownload(record, response));
      const anchor = document.createElement('a');
      const suffix = record.input.format === 'docx' ? '.docx' : record.input.format === 'markdown' ? '.md' : '.txt';
      const title = record.input.title;
      anchor.download = title.toLowerCase().endsWith(suffix) ? title : title + suffix;
      anchor.href = url;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      report('Could not verify the download. Check the connection and reopen the document.');
    }
  }

  function start(kind: DeskInput['kind']) {
    setEditing({ input: { kind, title: ['compare', 'organize', 'summary'].includes(kind) ? labels[kind] : '', provider: 'local' } });
  }

  function writeTo(person: DeskEntry, email = person.email) {
    const { id, version } = person;
    if (!email || !version) return;
    setEditing({ input: {
      kind: 'draft', provider: 'local', title: '', to: [email],
      recipientSources: [{ provider: 'local', id, email, version }],
    } });
  }

  const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase().trim());
  const records = items.filter(record =>
    matches(record.input.title) || matches(labels[record.input.kind] ?? '') || matches(record.input.email ?? '') ||
    record.input.to?.some(matches) || matches(record.status) || matches(statusLabels[record.status] ?? ''))
    .sort((left, right) => Number(right.status === 'pending') - Number(left.status === 'pending'));
  const people = contacts.filter(person =>
    [person.title, person.detail, person.alias, person.email, ...(person.otherEmails ?? [])].some(text => text && matches(text)));

  return <main ref={root} className={'desk-page workspace-page-scroll ' + theme} data-bs-theme={theme}>
    <div className="workspace-page-body">
      <WorkspacePageHeader title="Personal desk" icon={<FiInbox />}
        description="Manage contacts, draft replies and review files before saving.">
        <Link to="/integrations">Integrations</Link>
        {!editing && !tracking && <button disabled={busy} onClick={() => refresh(count => count + 1)}>
          <FiRefreshCw aria-hidden /> {id ? 'Reload item' : 'Refresh'}
        </button>}
        {id && !item && <button onClick={home} disabled={busy}>All items</button>}
      </WorkspacePageHeader>
      {error && <div ref={errorAlert} tabIndex={-1} role="alert" className="desk-selection">{error}</div>}
      {busy && <div role="status">Checking your desk…</div>}
      {!busy && loadingAccounts > 0 && <p role="status">Checking connected accounts… Private items are available.</p>}
      {unavailable.length > 0 && <p role="status">
        Couldn’t load {unavailable.join(' or ')} accounts. {editing || tracking ? 'Return to your desk to refresh.' : 'Refresh to try again.'}
      </p>}
      {editing && <DeskForm accountsReady={accountsReady} value={editing.input} accounts={accounts} contacts={contacts} items={items}
        pending={busy} cancel={() => {
          report('');
          setEditing(undefined);
        }}
        submit={input => void perform(() => desk.prepareDesk({ ...input, id: editing.id, revision: editing.revision }))} />}
      {!editing && item && item.id === id && <DeskReview item={item} busy={busy} close={home} download={() => void download(item)}
        check={() => desk.checkDeskDraft(item.id)}
        accessIssue={hasReviewAccess(item.input, accounts) ? undefined : loadingAccounts > 0
          ? 'Verifying access…' : 'Check access to the selected account and contacts in Integrations, then reload this item.'}
        canCopyToCloud={accounts.some(account => permitted(account, 'document'))}
        edit={mode => {
          report('');
          if (mode === 'edit') setEditing({ input: item.input, id: item.id, revision: item.revision });
          else if (mode === 'attach') setEditing({ input: {
            kind: 'draft', provider: 'local', attachmentId: item.id,
            title: item.input.replySubject ?? item.input.title, body: item.input.replyBody ?? '',
          } });
          else if (mode === 'cloud') setEditing({ input: {
            kind: 'document', title: item.input.title, format: item.input.format, body: item.input.body,
            provider: accounts.find(row => permitted(row, 'document'))!.provider, sourceDocumentId: item.id,
          } });
          else if (item.input.kind === 'document' && (item.input.provider === 'local' || item.input.sourceDocumentId))
            setEditing({ input: {
              ...item.input, provider: 'local', providerAccountId: undefined, destinationId: undefined,
              sourceDocumentId: item.input.provider === 'local' ? item.id : item.input.sourceDocumentId,
            } });
          else setEditing({ input: { ...item.input, kind: mode === 'send' ? 'send' : item.input.kind } });
        }}
        choose={decision => void perform(() => decide(item, decision))} />}
      {!id && tracking === 'inbox' && <InboxBriefings accountsReady={accountsReady} accounts={accounts} close={() => setTracking(undefined)} />}
      {!id && tracking === 'replies' && <MailFollowUps accountsReady={accountsReady} accounts={accounts} close={() => setTracking(undefined)} />}
      {!tracking && !editing && !id && !busy && <>
        <div className="desk-groups">{groups.map(group => <section key={group.title}>
          <h2><group.icon aria-hidden /> {group.title}</h2>
          <p>{group.summary}</p>
          <div className="desk-actions">
            <button onClick={() => start(group.actions[0])}>
              {group.title === 'People' ? 'New contact' : group.title === 'Mail' ? 'New draft' : 'New document'}
            </button>
            {(group.title === 'Mail' || group.actions.slice(1).some(kind =>
              kind === 'compare' || accounts.some(account => permitted(account, kind)))) &&
              <select aria-label={group.title + ' actions'} value="" onChange={event => {
                const action = event.target.value;
                if (action === 'replies' || action === 'inbox') setTracking(action);
                else start(action as DeskInput['kind']);
              }}>
                <option value="" disabled>More actions</option>
                {group.title === 'Mail' && <>
                  <option value="replies">Follow-ups</option>
                  <option value="inbox">Inbox briefings</option>
                </>}
                {group.actions.slice(1).filter(kind => kind === 'compare' || accounts.some(account => permitted(account, kind))).map(kind =>
                  <option key={kind} value={kind}>{labels[kind]}</option>)}
              </select>}
          </div>
        </section>)}</div>
        {accountsReady && !accounts.length && !error && <p>Using private storage. Connect Google or Microsoft for mailbox and cloud actions.</p>}
        <label className="desk-filter">Find items or people
          <span className="workspace-search">
            <FiSearch aria-hidden />
            <input type="search" placeholder="Name, address or status" value={query} onChange={e => setQuery(e.target.value)} />
          </span>
        </label>
        <div className="desk-columns">
          <section><h2>Reviews and recent items</h2>
            {records.length === 0 && <p>{query ? 'No matching items.' : 'Drafts and requests from GAIA will appear here.'}</p>}
            {records.map(record => <Link className="desk-row" key={record.id} to={'/desk/' + encodeURIComponent(record.id)}>
              <div><strong>{record.input.title}</strong>
                <span>{labels[record.input.kind]} · {new Date(record.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span></div>
              <span className="desk-state">
                <span data-status={record.status}>{statusLabels[record.status] ?? 'Check status'}</span>
                <FiChevronRight aria-hidden />
              </span>
            </Link>)}
          </section>
          <section><h2>Private contacts</h2>
            {people.length === 0 && <p>{query ? 'No matching contacts.' : 'Save a contact to use it in a draft.'}</p>}
            {people.map(person => <div className="desk-row" key={person.id}>
              <div>
                <strong>{person.title}</strong>
                {person.email && person.version && person.otherEmails?.length ? <>
                  <span>{[person.alias, person.phone, person.relationship, person.importantDate].filter(Boolean).join(' · ')}</span>
                  <div className="desk-addresses">
                    {[person.email, ...person.otherEmails].map(email =>
                      <button key={email} onClick={() => writeTo(person, email)}
                        aria-label={'Draft email to ' + person.title + ' at ' + email}>
                        <FiMail aria-hidden /> {email}
                      </button>)}
                  </div>
                </> : <span>{person.detail}</span>}
              </div>
              <span className="desk-person-actions">
                {person.email && person.version && !person.otherEmails?.length && <button onClick={() => writeTo(person)}
                  aria-label={'Draft email to ' + person.title + ' at ' + person.email}>
                  <FiMail aria-hidden /> Draft
                </button>}
                <button aria-label={'Edit ' + person.title} onClick={() => setEditing({ input: {
                  kind: 'contact', provider: 'local', title: person.title, email: person.email, alias: person.alias,
                  otherEmails: person.otherEmails, relationship: person.relationship, importantDate: person.importantDate,
                  recipientSources: items.find(row => row.id === person.id)?.input.recipientSources,
                  phone: person.phone, resourceId: person.id, version: person.version,
                } })}>Edit</button>
              </span>
            </div>)}
          </section>
        </div>
      </>}
    </div>
  </main>;
}
