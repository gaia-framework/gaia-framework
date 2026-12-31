import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { DeskEntry, DeskInput, DeskItem, DeskSearch } from '@gaia-framework/core-sdk';
import { useServices } from '../../hooks/useServices';
import { providerSetupIssue } from './deskErrors';
import { addressValidity, splitAddresses, validDeskAddress } from './deskAddress';

export type Account = { id: string; label: string; provider: 'google' | 'microsoft'; permissions: string[] };

// A native select clips its value on narrow screens. Keep the full account
// readable before the user chooses recipients, files or scheduled checks.
export function AccountHint({ account }: Readonly<{ account?: Account }>) {
  if (!account) return null;

  return <small className="desk-selected-account" data-long={account.label.length > 28 || undefined}>
    {account.label}
  </small>;
}

type Kind = DeskInput['kind'];
export const labels: Record<Kind, string> = {
  contact: 'Save contact', draft: 'Save draft', send: 'Send email', organize: 'Organize mail',
  document: 'Create document', folder: 'Create folder', rename: 'Rename file', move: 'Move file',
  copy: 'Copy file', edit: 'Edit Google Doc', compare: 'Compare documents', summary: 'Review messages',
};

export function permitted(account: Account, kind: Kind) {
  const google = account.provider === 'google';
  const mail = google ? 'gmail.' : 'outlook.';
  const files = google ? 'drive.' : 'onedrive.';
  const scope = {
    draft: mail + 'drafts', send: mail + 'send', contact: 'contacts.write', summary: mail + 'read',
    organize: mail + 'organize', document: files + 'create', folder: files + 'create', edit: files + 'write',
    copy: files + 'write', rename: files + 'write', move: files + 'write', compare: files + 'read',
  };
  if (['edit', 'compare'].includes(kind) && !google) return false;
  if (['move', 'rename'].includes(kind) && google) return false;

  const has = (capability: string) => account.permissions.includes(capability);
  if (kind === 'organize' && !has(mail + 'read')) return false;
  if (['edit', 'move', 'rename', 'copy'].includes(kind) && !has(files + 'read')) return false;
  if ((kind === 'document' || kind === 'folder') && !google && canPickFolder(account)) return true;

  return has(scope[kind]);
}

function canPickFolder(account: Account) {
  const grants = account.permissions;
  return account.provider === 'google'
    ? grants.includes('drive.read')
    : grants.includes('onedrive.read') && grants.includes('onedrive.write');
}

export function hasReviewAccess(input: DeskInput, accounts: Account[]) {
  for (const source of input.recipientSources ?? []) {
    if (source.provider === 'local') continue;
    if (!accounts.some(account => account.provider === source.provider
      && account.id === source.providerAccountId && account.permissions.includes('contacts.read'))) return false;
  }
  if (input.provider === 'local') return true;
  const account = accounts.find(row => row.id === input.providerAccountId && row.provider === input.provider);
  if (!account || !permitted(account, input.kind)) return false;
  const google = account.provider === 'google';
  if (input.kind === 'document' || input.kind === 'folder')
    return input.destinationId ? canPickFolder(account) : account.permissions.includes(google ? 'drive.create' : 'onedrive.create');
  if (!input.resourceId) return true;
  if (input.kind === 'contact') return google && account.permissions.includes('contacts.read');
  if (input.kind === 'draft' || input.kind === 'send')
    return account.permissions.includes(google ? 'gmail.read' : 'outlook.read');

  return true;
}

function mailRestriction(input: DeskInput, entry: Pick<DeskEntry, 'mailState' | 'canReply'>) {
  const reply = input.kind === 'draft' || input.kind === 'send';
  if (reply && entry.mailState === 'draft') return 'Choose the original message to reply.';
  if (reply && entry.canReply === false) return 'Threaded reply unavailable. Start a new email instead.';
  if (input.kind !== 'organize') return;
  if (entry.mailState === 'draft') return 'Drafts cannot be organized.';
  if (input.action === 'read' && entry.mailState === 'read') return 'Already read.';
  if (input.action === 'unread' && entry.mailState === 'unread') return 'Already unread.';
}

type Selections = Record<string, Pick<DeskEntry, 'title' | 'mailState'>>;

function refreshSelections(selected: Selections, ids: string[], entries: DeskEntry[]) {
  const next = { ...selected };
  for (const { id, title, mailState } of entries) {
    if (ids.includes(id)) next[id] = { title, mailState };
  }

  return next;
}

export function SearchPicker({ label, account, source, select, filter, selected, restriction, onResults }: Readonly<{
  label: string; account: Account; source: DeskSearch['source']; select: (entry: DeskEntry) => void;
  filter?: (entry: DeskEntry) => boolean; selected?: string[];
  restriction?: (entry: DeskEntry) => string | undefined;
  onResults?: (entries: DeskEntry[]) => void;
}>) {
  const { integrationsService } = useServices();
  const request = useRef(0);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<DeskEntry[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const reportResults = useEffectEvent((entries: DeskEntry[]) => onResults?.(entries));
  useEffect(() => {
    if (results) reportResults(results);
  }, [results]);

  function changeQuery(text: string) {
    // A late response must never replace results for the current query.
    ++request.current;
    setQuery(text);
    setResults(undefined);
    setStatus('');
    setBusy(false);
  }

  async function find() {
    const current = ++request.current;
    setBusy(true);
    setResults(undefined);
    setStatus('');
    try {
      const data = await integrationsService.desk.searchDesk({
        query, provider: account.provider, providerAccountId: account.id, source,
      });
      if (current !== request.current) return;
      const options = filter ? data.entries.filter(filter) : data.entries;
      setResults(source === 'contacts' && !filter ? options.flatMap(addressChoices) : options);
      const limited = source === 'files' && account.provider === 'microsoft'
        ? 'Some items are hidden or unavailable. Try a private folder or an exact path.'
        : 'Showing the first matches. Narrow your search if needed.';
      setStatus(data.partial ? limited : '');
    } catch (error) {
      if (current !== request.current) return;
      setStatus(providerSetupIssue(error) ?? 'Could not search this account. Check access in Integrations.');
    } finally {
      if (current === request.current) setBusy(false);
    }
  }

  return <div className="desk-picker">
    <div className="desk-line">
      <label>{label}
        <input type="search" value={query} onChange={e => changeQuery(e.target.value)}
          placeholder={source === 'mail' ? 'Try is:unread' : 'Name or keyword'}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!busy) void find();
            }
          }} />
      </label>
      <button type="button" onClick={() => void find()} disabled={busy}>{busy ? 'Searching…' : 'Search'}</button>
    </div>
    {source !== 'mail' && !(source === 'files' && account.provider === 'microsoft') &&
      <small>Leave blank to browse.</small>}
    {source === 'files' && account.provider === 'microsoft' && <small>
      Leave blank to browse My files. For a recent item, enter its exact path, like /Documents/Report.docx.
    </small>}
    <div role="status">{status || (results?.length === 0 && 'No matches')}</div>
    <div className="desk-results">{results?.map(entry => {
      const picked = selected?.includes(entry.id);
      const reason = restriction?.(entry);
      return <button type="button" key={JSON.stringify([entry.id, entry.email])} disabled={!!reason}
        aria-pressed={picked} onClick={() => select(entry)}>
        <strong>{entry.title}</strong><span>{entry.detail}</span>
        {reason && <small>{reason}</small>}
      </button>;
    })}</div>
  </div>;
}

function addressRestriction(entry: DeskEntry) {
  if (!entry.email || !entry.version) return 'No verified address';
  if (!validDeskAddress(entry.email)) return 'Unsupported email address';
}

function addressChoices(entry: DeskEntry): DeskEntry[] {
  if (!entry.otherEmails?.length) return [entry];

  return [entry.email, ...entry.otherEmails].flatMap(email => email ? [{ ...entry, email, detail: email }] : []);
}

// Keep the contact's exact address for verification. Only the domain is case-insensitive.
function addressKey(address: string) {
  const split = address.lastIndexOf('@');

  return split === -1 ? address : address.slice(0, split) + address.slice(split).toLowerCase();
}

function EmailField({ value, limit, ...props }: Readonly<React.ComponentPropsWithoutRef<'input'> & { value: string; limit: number }>) {
  const issue = addressValidity(value, limit);

  return <input {...props} type="email" value={value} multiple={limit > 1}
    ref={element => element?.setCustomValidity(issue)} />;
}

const recipientFields = ['to', 'cc', 'bcc'] as const;
type MailAddresses = Record<typeof recipientFields[number], string>;

function resolveRecipients(recipients: MailAddresses, sources: DeskInput['recipientSources']) {
  const linked = new Map(sources?.map(source => [addressKey(source.email), source.email]));
  const resolve = (field: keyof MailAddresses) =>
    splitAddresses(recipients[field]).map(email => linked.get(addressKey(email)) ?? email);
  const fields = { to: resolve('to'), cc: resolve('cc'), bcc: resolve('bcc') };
  const selected = new Set(Object.values(fields).flat());
  const active = sources?.filter(source => selected.has(source.email));

  return { ...fields, recipientSources: active?.length ? active : undefined };
}

function LinkedRecipients({ selection, contacts }: Readonly<{
  selection: ReturnType<typeof resolveRecipients>; contacts: DeskEntry[];
}>) {
  const linked = selection.recipientSources;
  if (!linked?.length) return null;

  return <div className="desk-context" role="status">
    <strong>Linked contacts</strong>
    {linked.map(source => {
      const person = source.provider === 'local'
        ? contacts.find(contact => contact.id === source.id && contact.version === source.version)
        : undefined;
      const name = person?.title ?? (source.provider === 'local' ? 'Private contact' : 'Connected contact');

      const role = recipientFields.find(field => selection[field].includes(source.email));

      return <div key={source.email}>{role?.toUpperCase()} · <bdi>{name}</bdi> · <bdi>{source.email}</bdi></div>;
    })}
    {linked.length > 25 ? <span role="alert">Use up to 25 linked contacts across To, Cc and Bcc.</span>
      : <small>GAIA will recheck these addresses before saving or sending.</small>}
  </div>;
}

export default function DeskForm({ value, items, accounts, contacts, pending, submit, cancel, accountsReady = true }: Readonly<{
  value: DeskInput; items: DeskItem[]; accounts: Account[]; contacts: DeskEntry[]; pending: boolean; accountsReady?: boolean;
  submit: (value: DeskInput) => void; cancel: () => void;
}>) {
  const [input, setInput] = useState(value);
  const [extras, setExtras] = useState(value.otherEmails?.join(', ') ?? '');
  const [directory, setDirectory] = useState('');
  const addressBook = accounts.find((account, index) => String(index) === directory && account.permissions.includes('contacts.read'));
  const linked = input.kind === 'contact' && !!input.recipientSources?.length;
  const cloudCopy = !!value.sourceDocumentId && value.provider !== 'local';
  const addresses = contacts.flatMap(addressChoices).filter(entry => !addressRestriction(entry));
  const [selected, setSelected] = useState<Selections>({});
  const patch = (fields: Partial<DeskInput>) => setInput(current => ({ ...current, ...fields }));
  const [recipients, setRecipients] = useState({
    to: value.to?.join(', ') ?? '', cc: value.cc?.join(', ') ?? '', bcc: value.bcc?.join(', ') ?? '',
  });
  const { kind, provider } = input;
  const mail = kind === 'draft' || kind === 'send';
  const selection = resolveRecipients(recipients, input.recipientSources);
  const tooManyContacts = (selection.recipientSources?.length ?? 0) > 25;
  const local = ['contact', 'draft', 'document', 'compare'].includes(kind);
  const sourceKind = ['summary', 'organize', 'compare'].includes(kind);
  const file = ['move', 'copy', 'rename', 'edit'].includes(kind);
  const account = accounts.find(item => item.id === input.providerAccountId && item.provider === provider && permitted(item, kind));
  const reply = mail && !!input.resourceId;
  const outlookReply = reply && provider === 'microsoft';
  const missingAccount = !account && (!local || provider !== 'local');
  const canReadMail = account?.permissions.includes(provider === 'google' ? 'gmail.read' : 'outlook.read');
  const canReadContact = provider === 'google' && account?.permissions.includes('contacts.read');
  const createFile = kind === 'document' || kind === 'folder';
  const needsFolder = createFile && provider === 'microsoft' && !account?.permissions.includes('onedrive.create');
  const attachments = items.filter(item => item.input.kind === 'document' && item.input.provider === 'local' && item.status === 'completed');
  const missingAttachment = !!input.attachmentId && !attachments.some(item => item.id === input.attachmentId);
  const requiresSource = file && !input.resourceId;
  const invalidReply = outlookReply && (splitAddresses(recipients.to).length !== 1 || !!recipients.cc || !!recipients.bcc);
  const incompatible = kind === 'organize'
    ? input.ids?.filter(id => selected[id] && mailRestriction(input, selected[id])) ?? []
    : [];
  const invalidAction = kind === 'organize' && (!input.action || incompatible.length > 0);
  const blocked = invalidAction || invalidReply || missingAccount || missingAttachment || requiresSource || tooManyContacts ||
    ((needsFolder || kind === 'copy' || kind === 'move') && !input.destinationId)
    || (sourceKind && !input.ids?.length) || (kind === 'compare' && input.ids?.length !== 2)
    || (kind === 'organize' && ['move', 'label', 'unlabel'].includes(input.action ?? '') && !input.destinationId)
    || (mail && !!input.resourceId && !canReadMail)
    || (kind === 'contact' && provider !== 'local' && !!input.resourceId && !canReadContact);
  const addRecipient = (contact: DeskEntry, origin?: Account) => {
    if (!contact.email || !contact.version) return;
    const source = {
      id: contact.id, provider: origin?.provider ?? 'local' as const, providerAccountId: origin?.id,
      email: contact.email, version: contact.version,
    };
    patch({ recipientSources: [...(input.recipientSources ?? []).filter(item => addressKey(item.email) !== addressKey(source.email)), source] });
    // Refresh the proof in place. A hidden recipient must never become visible in To.
    const matches = (email: string) => addressKey(email) === addressKey(source.email);
    const field = recipientFields.find(key => splitAddresses(recipients[key]).some(matches)) ?? 'to';
    const list = splitAddresses(recipients[field]);
    const index = list.findIndex(matches);
    if (index < 0) list.push(source.email);
    else list[index] = source.email;
    setRecipients({ ...recipients, [field]: list.join(', ') });
  };
  function selectSource(entry: DeskEntry) {
    setSelected(previous => ({ ...previous, [entry.id]: { title: entry.title, mailState: entry.mailState } }));
    if (sourceKind) {
      const ids = input.ids ?? [];
      patch({ ids: ids.includes(entry.id) ? ids.filter(id => id !== entry.id) : [...ids, entry.id] });
    } else if (mail) {
      // resolveRecipients keeps only the proofs for addresses still on the reply.
      patch({ resourceId: entry.id, version: entry.version, title: entry.title });
      setRecipients({ to: entry.email ?? '', cc: '', bcc: '' });
    } else {
      if (kind === 'contact') setExtras(entry.otherEmails?.join(', ') ?? '');
      patch({ resourceId: entry.id, version: entry.version, title: entry.title,
        ...(kind === 'contact' ? { email: entry.email, phone: entry.phone } : {}) });
    }
  }
  function clearSource() {
    patch({ resourceId: undefined, version: undefined, recipientSources: undefined });
    if (mail) setRecipients({ to: '', cc: '', bcc: '' });
  }

  function sourceFilter(entry: DeskEntry) {
    if (kind === 'compare' || kind === 'edit') return entry.kind === 'googleDoc';
    if (file) return entry.kind !== 'folder';

    return true;
  }

  function sourceRestriction(entry: DeskEntry) {
    if (kind === 'compare' && input.ids && input.ids.length >= 2 && !input.ids.includes(entry.id))
      return 'Remove a document to select another.';

    if ((kind === 'summary' || kind === 'organize') && input.ids && input.ids.length >= 10 && !input.ids.includes(entry.id))
      return 'Choose up to 10 messages at a time.';

    return mailRestriction(input, entry);
  }

  function chooseAccount(index: string) {
    if (kind === 'contact' && value.resourceId) return;
    const next = accounts[Number(index)];
    const linked = input.recipientSources ?? [];
    const retained = provider === 'local' ? linked : linked.filter(source => source.provider === 'local');
    if (mail && input.resourceId) {
      setRecipients({ to: '', cc: '', bcc: '' });
    } else if (mail && provider !== 'local') {
      const providerAddresses = new Set(linked.filter(source => source.provider !== 'local').map(source => addressKey(source.email)));
      const remaining = splitAddresses(recipients.to).filter(email => !providerAddresses.has(addressKey(email)));
      setRecipients({ to: remaining.join(', '), cc: '', bcc: '' });
    }
    setSelected({});
    setInput({
      kind, title: input.title, provider: next?.provider ?? 'local', providerAccountId: next?.id,
      body: input.body, email: input.email, phone: input.phone,
      sourceDocumentId: input.sourceDocumentId,
      format: input.format === 'googleDoc' && next?.provider !== 'google' ? undefined : input.format,
      attachmentId: input.attachmentId, recipientSources: !input.resourceId && retained.length ? retained : undefined,
    });
  }

  return <form className="desk-form" onSubmit={event => {
    event.preventDefault();
    if (blocked) return;
    if (kind === 'contact') {
      const otherEmails = splitAddresses(extras);
      return submit({ ...input, otherEmails: otherEmails.length ? otherEmails : undefined });
    }
    submit(mail ? { ...input, ...selection } : input);
  }}>
    <h2 tabIndex={-1}>{labels[kind]}</h2>
    {mail && <p>{kind === 'send'
      ? 'Review the recipients and message next. Sending requires your approval.'
      : 'Saving a draft won’t send an email.'}</p>}
    {mail && <LinkedRecipients selection={selection} contacts={contacts} />}
    <fieldset disabled={pending}>
      <label>{"Account"}
        <select title={account?.label} disabled={linked || (kind === 'contact' && !!value.resourceId) || !!input.replySubject}
          value={account ? accounts.indexOf(account) : missingAccount ? -2 : -1} onChange={e => chooseAccount(e.target.value)}>
          {missingAccount && <option value={-2} disabled>Choose an account</option>}
          {local && !cloudCopy && <option value={-1}>Private in GAIA</option>}
          {accounts.map((item, index) => (!input.sourceDocumentId || cloudCopy) && permitted(item, kind) &&
            <option key={item.provider + item.id} value={index}>{item.label}</option>)}
        </select>
      </label>
      <AccountHint account={account} />
      {missingAccount && accountsReady && <p>{input.providerAccountId
        ? 'The previous account is unavailable for this action. Choose an account before continuing.'
        : 'Choose an account with access to this action. Manage permissions in Integrations.'}</p>}
      {needsFolder && account && <p>Select a destination folder in OneDrive.</p>}
      {createFile && account?.provider === 'microsoft' && !needsFolder && !input.destinationId && <p>
        OneDrive will use the GAIA app folder. {canPickFolder(account) && 'Choose a private destination below if that folder is shared.'}
      </p>}
      {kind === 'organize' && <label>{"Action"}
        <select required value={input.action ?? ''} onChange={e => patch({ action: e.target.value as DeskInput['action'], destinationId: undefined })}>
          <option value="" disabled>Choose an action</option>
          <option value="read">Mark as read</option><option value="unread">Mark as unread</option>
          <option value="archive">Archive</option>
          {provider === 'google' ? <><option value="label">Add label</option><option value="unlabel">Remove label</option></> : <option value="move">Move to folder</option>}
        </select>
      </label>}
      {kind === 'compare' && account && <p>Select two Google Docs to compare their text.</p>}
      {account && (sourceKind || file || (mail && canReadMail) || (kind === 'contact' && canReadContact)) &&
        <SearchPicker key={account.provider + account.id + kind} label={mail ? 'Reply to a message (optional)' : kind === 'contact'
          ? 'Update a contact (optional)' : 'Select source'}
          account={account} source={kind === 'contact' ? 'contacts' : file || kind === 'compare' ? 'files' : 'mail'}
          restriction={sourceRestriction}
          onResults={kind === 'organize' ? entries => setSelected(previous => refreshSelections(previous, input.ids ?? [], entries)) : undefined}
          select={selectSource} filter={sourceFilter} selected={input.ids ?? (input.resourceId ? [input.resourceId] : [])} />}
      {kind === 'compare' && provider === 'local' && <div className="desk-results">
        <p>Select two private documents. Only their saved text will be compared.</p>
        {items.filter(item => item.input.kind === 'document' && item.input.provider === 'local' && item.status === 'completed')
          .map(item => <button key={item.id} type="button" aria-pressed={input.ids?.includes(item.id) ?? false}
            disabled={input.ids?.length === 2 && !input.ids.includes(item.id)}
            onClick={() => selectSource({ id: item.id, title: item.input.title, detail: '' })}>
            {item.input.title} · {new Date(item.createdAt).toLocaleString()}
          </button>)}
      </div>}
      {input.resourceId && <div className="desk-selection">
        <span>{reply ? 'Replying to' : 'Selected'} · {selected[input.resourceId]?.title || input.title}</span>
        {(mail || (!file && !value.resourceId)) &&
          <button type="button" onClick={clearSource}>{mail ? 'Clear reply and recipients' : 'Clear'}</button>}
      </div>}
      {outlookReply && <p>Outlook replies go to the original sender only. Start a new email to add other recipients.</p>}
      {invalidReply && <p role="alert">Select the original message again to reset its recipients.</p>}
      {!!input.ids?.length && <div className="desk-selected">
        <span className="desk-caption" role="status">
          {input.ids.length} of {kind === 'compare' ? 2 : 10} selected
        </span>
        {input.ids.map((id, index) => {
          const title = selected[id]?.title ?? items.find(row => row.id === id)?.input.title ?? id;
          return <div key={id} className="desk-selection">
            <span>{title}</span>
            <button type="button" aria-label={'Remove ' + title + ' from selection, item ' + (index + 1)}
              onClick={() => patch({ ids: input.ids?.filter(value => value !== id) })}>Remove</button>
          </div>;
        })}
      </div>}
      {incompatible.length > 0 && <div className="desk-selection">
        <span role="alert">This action doesn’t apply to {incompatible.map(id => selected[id].title).join(', ')}.</span>
        <button type="button" onClick={() => patch({ ids: input.ids?.filter(id => !incompatible.includes(id)) })}>
          Deselect unavailable messages
        </button>
      </div>}
      {!sourceKind && <label>{mail ? 'Subject' : kind === 'contact' ? 'Name' : 'Name or title'}
        <input required readOnly={reply || kind === 'move' || cloudCopy} maxLength={200} value={input.title} onChange={e => patch({ title: e.target.value })} />
      </label>}
      {kind === 'contact' && <>
        {provider === 'local' && (!input.resourceId || linked) && accounts.some(row => row.permissions.includes('contacts.read')) &&
          <details className="desk-source">
            <summary>Link a nickname to an address book</summary>
            <p>GAIA checks that address again before using it. The nickname stays private.</p>
            <label>{"Address book"}
              <select title={addressBook?.label} value={directory} onChange={event => setDirectory(event.target.value)}>
                <option value="">Choose an account</option>
                {accounts.map((row, index) => row.permissions.includes('contacts.read') &&
                  <option key={row.provider + row.id} value={index}>{row.label}</option>)}
              </select>
            </label>
            <AccountHint account={addressBook} />
            {addressBook && <SearchPicker key={directory} label="Find a contact" account={addressBook} source="contacts"
              restriction={addressRestriction}
              select={({ id, email, title, version }) => {
                if (!email || !version) return;
                setExtras('');
                patch({ title, email, recipientSources: [{ id, email, version, provider: addressBook.provider, providerAccountId: addressBook.id }] });
              }} />}
          </details>}
        {linked && <div className="desk-selection">
          <span>Linked address · {input.recipientSources?.[0].provider === 'google' ? 'Google' : 'Microsoft'}</span>
          {!input.resourceId && <button type="button" onClick={() => patch({ recipientSources: undefined, email: undefined })}>Clear link</button>}
        </div>}
        <label>Email<EmailField limit={1} readOnly={linked} required={!!extras || linked} value={input.email ?? ''} onChange={e => patch({ email: e.target.value || undefined })} /></label>
        {!linked && <label>Additional email addresses (optional)
          <EmailField limit={provider === 'microsoft' ? 2 : 9} value={extras} placeholder="Separate addresses with commas" onChange={event => setExtras(event.target.value)} />
        </label>}
        <label>Phone<input type="tel" value={input.phone ?? ''} onChange={e => patch({ phone: e.target.value || undefined })} /></label>
        {provider === 'local' && <div className="desk-private-fields">
          <label>Relationship (optional)<input value={input.relationship ?? ''} maxLength={200}
            onChange={event => patch({ relationship: event.target.value || undefined })} /></label>
          <label>Important date (optional)<input type="date" value={input.importantDate ?? ''}
            onChange={event => patch({ importantDate: event.target.value || undefined })} /></label>
        </div>}
        {provider === 'local' && <label>{linked ? 'Nickname' : 'Nickname (optional)'}<input required={linked} value={input.alias ?? ''} onChange={e => patch({ alias: e.target.value || undefined })} /></label>}
      </>}
      {mail && <>
        {!outlookReply && addresses.length > 0 && <label>{"Choose a saved contact"}
          <select value="" onChange={e => addRecipient(addresses[Number(e.target.value)])}>
            <option value="" disabled>Add a recipient</option>
            {addresses.map((c, index) => c.email && <option key={JSON.stringify([c.id, c.email])} value={index}>{c.title} · {c.email}</option>)}
          </select>
        </label>}
        {!outlookReply && account?.permissions.includes('contacts.read') &&
          <SearchPicker key={account.provider + account.id} label="Find a connected contact" source="contacts"
            account={account} restriction={addressRestriction} select={entry => addRecipient(entry, account)} />}
        {(outlookReply ? ['to'] as const : recipientFields).map(field => <label key={field}>{field === 'to' ? 'To' : field.toUpperCase()}
          <EmailField limit={25} readOnly={outlookReply} required={field === 'to' && kind === 'send'}
            value={recipients[field]} onChange={e => setRecipients({ ...recipients, [field]: e.target.value })} />
        </label>)}
        <label>{"Attachment"}
          <select value={input.attachmentId ?? ''} onChange={e => patch({ attachmentId: e.target.value || undefined })}>
            <option value="">No attachment</option>
            {missingAttachment && <option value={input.attachmentId} disabled>Attachment unavailable · remove or replace it</option>}
            {attachments.map(item => <option key={item.id} value={item.id}>
              {item.input.title} · {item.input.format ?? 'text'} · {new Date(item.createdAt).toLocaleString()}
            </option>)}
          </select>
        </label>
      </>}
      {kind === 'document' && <label>{"File format"}
        <select disabled={cloudCopy} value={input.format ?? 'text'} onChange={e => patch({ format: e.target.value as DeskInput['format'] })}>
          <option value="text">Plain text</option><option value="markdown">Markdown</option>
          <option value="docx">Word document</option>
          {provider === 'google' && <option value="googleDoc">Google Doc</option>}
        </select>
      </label>}
      {(mail || kind === 'document' || kind === 'edit') && <label>{mail ? 'Message' : kind === 'edit' ? 'Full text after editing' : 'Contents'}
        {kind === 'edit' && <small>Include the text you want to keep. Review the changed range before saving.</small>}
        {kind === 'document' && provider === 'local' && input.format === 'docx' && <small>
          Start with “# ” for report formatting. Use “- ” for bullets and Markdown tables with up to eight columns.
        </small>}
        {cloudCopy && <small>The saved file is copied unchanged. To make edits, revise a private copy first.</small>}
        <textarea readOnly={cloudCopy} rows={7} required={kind !== 'draft'} maxLength={32000} value={input.body ?? ''} onChange={e => patch({ body: e.target.value })} />
      </label>}
      {input.replySubject !== undefined && <>
        <h3>Suggested email</h3>
        <p>Save this document first, then choose recipients in a separate draft.</p>
        <label>Email subject<input required value={input.replySubject} onChange={event => patch({ replySubject: event.target.value })} /></label>
        <label>Email message<textarea required rows={4} value={input.replyBody} onChange={event => patch({ replyBody: event.target.value })} /></label>
      </>}
      {account && (((createFile || file) && canPickFolder(account) && !['edit', 'rename'].includes(kind)) || ['move', 'label', 'unlabel'].includes(input.action ?? '')) &&
        <SearchPicker key={'target' + account.provider + account.id} label="Destination" account={account}
          source={kind === 'organize' ? 'destinations' : 'files'} filter={entry => ['folder', 'label'].includes(entry.kind ?? '')}
          selected={input.destinationId ? [input.destinationId] : []}
          select={entry => { patch({ destinationId: entry.id }); setSelected({ ...selected, [entry.id]: { title: entry.title } }); }} />}
      {input.destinationId && <div className="desk-selection">
        <span>Destination · {selected[input.destinationId]?.title ?? input.destinationId}</span>
        <button type="button" onClick={() => patch({ destinationId: undefined })}>Clear destination</button>
      </div>}
      <div className="desk-actions">
        <button type="button" onClick={cancel}>Cancel</button>
        <button className="desk-primary" disabled={blocked} type="submit">{pending ? 'Preparing…' : 'Review'}</button>
      </div>
    </fieldset>
  </form>;
}
