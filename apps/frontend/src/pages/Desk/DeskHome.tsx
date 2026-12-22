import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { FiCalendar, FiChevronRight, FiClock, FiFileText, FiMail, FiMessageCircle, FiPlus, FiSearch, FiUsers } from 'react-icons/fi';
import type { DeskEntry, DeskInput, DeskItem } from '@gaia-framework/core-sdk';
import { type Account, labels, permitted } from './DeskForm';
import { statusLabels } from './DeskReview';

const sections = {
  mail: {
    name: 'Mail', icon: FiMail, empty: 'No email to review',
    help: 'Ask GAIA to draft a reply, summarize your inbox or organize messages. You approve each send.',
  },
  people: {
    name: 'People', icon: FiUsers, empty: 'No saved contacts',
    help: 'Save an address or link a nickname to a connected address book.',
  },
  files: {
    name: 'Files', icon: FiFileText, empty: 'No documents yet',
    help: 'Ask GAIA to prepare a report or create a document here. Review changes before saving them.',
  },
};
type Section = keyof typeof sections;
type Kind = DeskInput['kind'];
type Props = {
  items: DeskItem[];
  contacts: DeskEntry[];
  accounts: Account[];
  edit: (input: DeskInput) => void;
  track: (destination: 'ask' | 'replies' | 'inbox') => void;
};

function sectionOf(kind: Kind): Section {
  if (kind === 'contact') return 'people';
  if (['draft', 'send', 'organize', 'summary'].includes(kind)) return 'mail';

  return 'files';
}

export function deskHome(item?: DeskItem) {
  const section = item && sectionOf(item.input.kind);
  return section && section !== 'mail' ? '/desk?view=' + section : '/desk';
}

function DeskRecords({ heading, items }: Readonly<{ heading: string; items: DeskItem[] }>) {
  if (!items.length) return null;

  return <section className="desk-list">
    <h2>{heading} <span className="desk-count">{items.length}</span></h2>
    {items.map(record => <Link className="desk-row" key={record.id} to={'/desk/' + encodeURIComponent(record.id)}>
      <div>
        <strong>{record.input.title}</strong>
        <span>{labels[record.input.kind]} · {new Date(record.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>
        {!!record.input.to?.length && <span>To {record.input.to.join(', ')}</span>}
      </div>
      <span className="desk-state">
        <span data-status={record.status}>{statusLabels[record.status] ?? 'Check status'}</span>
        <FiChevronRight aria-hidden />
      </span>
    </Link>)}
  </section>;
}

function PrivateContacts({ contacts, items, edit }: Readonly<Pick<Props, 'contacts' | 'items' | 'edit'>>) {
  function writeTo(person: DeskEntry, email = person.email) {
    if (!email || !person.version) return;
    edit({
      kind: 'draft', provider: 'local', title: '', to: [email],
      recipientSources: [{ provider: 'local', id: person.id, email, version: person.version }],
    });
  }

  return <section className="desk-list"><h2>Private contacts <span className="desk-count">{contacts.length}</span></h2>
    {contacts.map(person => <div className="desk-row" key={person.id}>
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
        <button aria-label={'Edit ' + person.title} onClick={() => edit({
          kind: 'contact', provider: 'local', title: person.title, email: person.email, alias: person.alias,
          otherEmails: person.otherEmails, relationship: person.relationship, importantDate: person.importantDate,
          recipientSources: items.find(row => row.id === person.id)?.input.recipientSources,
          phone: person.phone, resourceId: person.id, version: person.version,
        })}>Edit</button>
      </span>
    </div>)}
  </section>;
}

function DeskActions({ section, accounts, edit, track }: Readonly<Pick<Props, 'accounts' | 'edit' | 'track'> & { section: Section }>) {
  function start(kind: Kind) {
    edit({ kind, title: kind === 'compare' ? labels[kind] : '', provider: 'local' });
  }
  if (section === 'people') return <button className="desk-primary" onClick={() => start('contact')}><FiPlus aria-hidden /> New contact</button>;
  if (section === 'mail') return <>
    <button onClick={() => track('replies')}><FiClock aria-hidden /> Follow-ups</button>
    <button onClick={() => track('inbox')}><FiCalendar aria-hidden /> Scheduled briefings</button>
    <button className="desk-primary" onClick={() => track('ask')}><FiMessageCircle aria-hidden /> Ask GAIA</button>
  </>;

  return <>
    <select aria-label="Files actions" value="" onChange={e => start(e.target.value as Kind)}>
      <option disabled value="">More actions</option>
      {(['folder', 'compare', 'edit', 'copy', 'rename', 'move'] as const)
        .filter(kind => kind === 'compare' || accounts.some(account => permitted(account, kind))).map(kind =>
          <option key={kind} value={kind}>{labels[kind]}</option>)}
    </select>
    <button className="desk-primary" onClick={() => start('document')}><FiPlus aria-hidden /> New document</button>
  </>;
}

export default function DeskHome({ items, contacts, accounts, edit, track }: Readonly<Props>) {
  const [params] = useSearchParams();
  const view = params.get('view');
  const section = view === 'people' || view === 'files' ? view : 'mail';
  const { icon: Icon, name, help, empty } = sections[section];

  return <>
    <nav className="desk-sections" aria-label="Personal desk sections">
      {Object.entries(sections).map(([key, { icon: SectionIcon, name: sectionName }]) => {
        const count = items.filter(item => item.status === 'pending' && sectionOf(item.input.kind) === key).length;
        return <Link key={key} to={key === 'mail' ? '/desk' : '/desk?view=' + key} aria-current={section === key ? 'page' : undefined}>
          <SectionIcon aria-hidden /> {sectionName}{count > 0 && <span className="desk-count">{count}<span className="visually-hidden"> awaiting review</span></span>}
        </Link>;
      })}
    </nav>
    <DeskSection key={section} {...{ section, name, items, contacts, accounts, edit, track }}>
      <div className="workspace-empty"><Icon aria-hidden /><h2>{empty}</h2><p>{help}</p></div>
    </DeskSection>
  </>;
}

function DeskSection({ section, name, items, contacts, accounts, edit, track, children }: Readonly<Props & {
  section: Section; name: string; children: React.ReactNode;
}>) {
  const [query, setQuery] = useState('');
  const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase().trim());
  const records = items.filter(record => sectionOf(record.input.kind) === section && (
    matches(record.input.title) || matches(labels[record.input.kind] ?? '') || matches(record.input.email ?? '') ||
    record.input.to?.some(matches) || matches(record.status) || matches(statusLabels[record.status] ?? '')));
  const people = section === 'people' ? contacts.filter(person =>
    [person.title, person.detail, person.alias, person.email, ...(person.otherEmails ?? [])].some(text => text && matches(text))) : [];
  const pending = records.filter(record => record.status === 'pending');
  const uncertain = records.filter(record => record.status === 'unknown');
  const isSaved = (record: DeskItem) => record.status === 'completed' && ['draft', 'document'].includes(record.input.kind);
  const saved = records.filter(isSaved);
  const recent = records.filter(record => record.status !== 'pending' && record.status !== 'unknown' && !isSaved(record));

  return <>
    <div className="desk-toolbar">
      <label className="desk-filter">
        <span className="visually-hidden">Find items or people</span>
        <span className="workspace-search">
          <FiSearch aria-hidden />
          <input type="search" placeholder={'Search ' + (section === 'mail' ? 'mail activity' : name.toLowerCase())}
            value={query} onChange={e => setQuery(e.target.value)} />
        </span>
      </label>
      <div className="desk-actions"><DeskActions section={section} accounts={accounts} edit={edit} track={track} /></div>
    </div>
    {!records.length && !people.length && (query ? <p role="status">No matches in {name.toLowerCase()}.</p> : children)}
    <DeskRecords heading="Awaiting your review" items={pending} />
    <DeskRecords heading="Check with the provider" items={uncertain} />
    {people.length > 0 && <PrivateContacts contacts={people} items={items} edit={edit} />}
    <DeskRecords heading={section === 'mail' ? 'Saved drafts' : 'Saved documents'} items={saved} />
    <DeskRecords heading="Recent activity" items={recent} />
  </>;
}
