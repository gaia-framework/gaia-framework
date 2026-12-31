import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { FiInbox, FiRefreshCw } from 'react-icons/fi';
import type { DeskInput, DeskItem, DeskEntry } from '@gaia-framework/core-sdk';
import { useAuth } from '../../hooks/useAuth';
import { useServices } from '../../hooks/useServices';
import { useTheme } from '../../hooks/useTheme';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import AskDesk from './AskDesk';
import DeskHome, { deskHome } from './DeskHome';
import DeskForm, { type Account, hasReviewAccess, permitted } from './DeskForm';
import InboxBriefings from './InboxBriefings';
import MailFollowUps from './MailFollowUps';
import DeskReview, { canReview } from './DeskReview';
import DeskSession from './DeskSession';
import { matchesAttachment, verifiedDownload } from './documentEvidence';
import { providerSetupIssue } from './deskErrors';
import './Desk.css';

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
  const owner = useAuth().currentUser?.id;
  if (!owner) return <output>Checking your session…</output>;

  return <DeskSession key={owner} owner={owner}>{(hidden, verifyOwner) =>
    <DeskWorkspace owner={owner} hidden={hidden} verifyOwner={verifyOwner} />
  }</DeskSession>;
}

function DeskWorkspace({ owner, hidden, verifyOwner }: Readonly<{
  owner: string; hidden: boolean; verifyOwner: () => Promise<boolean>;
}>) {
  const { theme } = useTheme();
  const { integrationsService } = useServices();
  const desk = integrationsService.desk;
  const navigate = useNavigate();
  const { id } = useParams();
  const [items, setItems] = useState<DeskItem[]>([]);
  const [contacts, setContacts] = useState<DeskEntry[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [tracking, setTracking] = useState<'replies' | 'inbox' | 'ask'>();
  const [editing, setEditing] = useState<Editing>();
  const [item, setItem] = useState<DeskItem>();
  const [busy, setBusy] = useState(true);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [loadingAccounts, setLoadingAccounts] = useState(2);
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const lockedGeneration = useRef<number | null>(null);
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
    setError('');
    setAccounts([]);
    setUnavailable([]);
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
        if (current === generation.current) setUnavailable(previous => [...previous, name]);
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
      setError('Could not refresh your desk. Check your connection and try again.');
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

  // A chat or call may have revised the proposal while this review tab was hidden.
  // Listen before the actions become visible, including the first paint after loading.
  useLayoutEffect(() => {
    if (item?.status !== 'pending' || editing || busy) return;
    const recheck = () => {
      if (document.visibilityState !== 'visible' || lockedGeneration.current === generation.current) return;
      setItem(undefined);
      setReload(count => count + 1);
    };
    document.addEventListener('visibilitychange', recheck);

    return () => document.removeEventListener('visibilitychange', recheck);
  }, [item, editing, busy]);

  function home() {
    setEditing(undefined);
    setItem(undefined);
    void navigate(deskHome(item));
    setReload(count => count + 1);
  }

  async function perform(work: () => Promise<DeskItem>) {
    const current = generation.current;
    if (lockedGeneration.current === current) return;
    lockedGeneration.current = current;
    setBusy(true);
    setError('');
    try {
      // Check before sending private content. The server checks the same owner at write time.
      if (editing && (!await verifyOwner() || current !== generation.current)) return;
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
      setError(failureMessage(error));
    } finally {
      if (lockedGeneration.current === current) lockedGeneration.current = null;
      if (current === generation.current) setBusy(false);
    }
  }

  async function decide(record: DeskItem, decision: 'approve' | 'cancel') {
    if (decision === 'approve' && record.input.attachmentId) {
      const current = generation.current;
      const source = await desk.getDeskItem(record.input.attachmentId);
      if (current !== generation.current || !matchesAttachment(record, source)) {
        throw Object.assign(new Error('Attachment changed.'), { status: 409 });
      }
    }

    if (decision === 'approve' && (!canReview(record) || !hasReviewAccess(record.input, accounts)))
      throw Object.assign(new Error('Review changed.'), { status: 409 });

    return desk.decideDesk(record.id, { decision, digest: record.digest, revision: record.revision, reviewVersion: 1 });
  }

  async function download(record: DeskItem) {
    const current = generation.current;
    try {
      const response = await desk.downloadDeskDocument(record.id);
      const file = await verifiedDownload(record, response);
      if (current !== generation.current) return;
      const url = URL.createObjectURL(file);
      const anchor = document.createElement('a');
      const suffix = record.input.format === 'docx' ? '.docx' : record.input.format === 'markdown' ? '.md' : '.txt';
      const title = record.input.title;
      anchor.download = title.toLowerCase().endsWith(suffix) ? title : title + suffix;
      anchor.href = url;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch {
      if (current === generation.current) setError('Could not verify the download. Check the connection and reopen the document.');
    }
  }

  return <main hidden={hidden} ref={root} className={'desk-page workspace-page-scroll ' + theme} data-bs-theme={theme}>
    <div className="workspace-page-body">
      <WorkspacePageHeader title="Desk" icon={<FiInbox />}
        description="Review what GAIA prepared, track replies and manage contacts and files.">
        <Link to="/integrations">Integrations</Link>
        {!editing && !tracking && <button disabled={busy} onClick={() => setReload(count => count + 1)}>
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
          setError('');
          setEditing(undefined);
          if (editing.id) {
            setItem(undefined);
            setReload(count => count + 1);
          }
        }}
        submit={input => void perform(() => desk.prepareDesk({
          ...input, id: editing.id, revision: editing.revision, expectedOwnerId: owner,
        }))} />}
      {!editing && item && item.id === id && <DeskReview item={item} busy={busy} close={home} download={() => void download(item)}
        mailbox={accounts.find(account => account.id === item.input.providerAccountId && account.provider === item.input.provider)?.label}
        check={() => desk.checkDeskDraft(item.id)}
        accessIssue={hasReviewAccess(item.input, accounts) ? undefined : loadingAccounts > 0
          ? 'Verifying access…' : 'Check access to the selected account and contacts in Integrations, then reload this item.'}
        canCopyToCloud={accounts.some(account => permitted(account, 'document'))}
        edit={mode => {
          setError('');
          if (mode === 'edit') setEditing({ input: item.input, id: item.id, revision: item.revision });
          else if (item.status === 'pending' && (mode === 'send' || mode === 'draft'))
            setEditing({ input: { ...item.input, kind: mode }, id: item.id, revision: item.revision });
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
      {!id && tracking === 'ask' && <AskDesk close={() => setTracking(undefined)} />}
      {!id && tracking === 'inbox' && <InboxBriefings accountsReady={accountsReady} accounts={accounts} close={() => setTracking(undefined)} />}
      {!id && tracking === 'replies' && <MailFollowUps accountsReady={accountsReady} accounts={accounts} close={() => setTracking(undefined)} />}
      {!tracking && !editing && !id && !busy && <>
        <DeskHome items={items} accounts={accounts} contacts={contacts} edit={input => setEditing({ input })} track={setTracking} />
        {accountsReady && !accounts.length && !error && <p className="desk-connect">Using private storage. <Link to="/integrations">Connect Google or Microsoft</Link> for mailbox and cloud actions.</p>}
      </>}
    </div>
  </main>;
}
