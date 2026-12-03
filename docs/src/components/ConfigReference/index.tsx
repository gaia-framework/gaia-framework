import React, {useRef, useState} from 'react';
import Link from '@docusaurus/Link';
import {useLocation} from '@docusaurus/router';
import useIsBrowser from '@docusaurus/useIsBrowser';
import rows from '../../../static/config-reference.json';
import styles from './styles.module.css';

type Entry = {
  path: string;
  type: string;
  presence: string;
  description?: string;
  core?: unknown;
  emptyConfig?: unknown;
  stock?: unknown;
  stockItems?: unknown[];
  conditions?: string[];
};

const entries: Entry[] = rows;
const topLevel = 'Top-level settings';
const pageSizes = [10, 25, 50, 100];
const sections = new Map<string, Entry[]>([[topLevel, []]]);
const rootOf = (path: string) => path.split('.', 1)[0].split('[', 1)[0];

// A scalar or scalar array belongs with the other top-level settings. Keep the
// object itself and all its children together when it has named settings.
for (const {path} of entries) {
  if (path.includes('.') && !sections.has(rootOf(path))) sections.set(rootOf(path), []);
}
for (const entry of entries) {
  (sections.get(rootOf(entry.path)) ?? sections.get(topLevel))!.push(entry);
}

function Value({value, absent}: Readonly<{value: unknown; absent: string}>) {
  if (value === undefined) return <span className={styles.muted}>{absent}</span>;
  if (value !== null && typeof value === 'object' && Object.keys(value).length > 0) {
    const count = Object.keys(value).length;
    const label = Array.isArray(value) ? 'item' : 'key';
    return <details><summary>{count} {label}{count === 1 ? '' : 's'}</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre></details>;
  }
  const display = typeof value === 'string' && value.includes('${') ? value : JSON.stringify(value);
  return <code>{display}</code>;
}

function Setting({row}: Readonly<{row: Entry}>) {
  const {pathname} = useLocation();
  const href = pathname + '?' + new URLSearchParams({setting: row.path}).toString();
  const [notice, setNotice] = useState('');
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(new URL(href, window.location.origin).href);
      setNotice('Link copied.');
    } catch {
      setNotice('Use the setting name’s link menu to copy its address.');
    }
  }
  return <li className={styles.entry}>
    <div className={styles.entryHeading}>
      <strong><Link to={href}><code>{row.path}</code></Link></strong>
      <button type="button" onClick={copyLink} aria-label={`Copy link to ${row.path}`}>Copy link</button>
    </div>
    <output className={styles.copyNotice}>{notice}</output>
    <div className={styles.metadata}>{row.type} · {row.presence === 'Stock only' ? 'Bundled YAML only' : row.presence}{row.conditions?.length ? ' · Conditional rules apply' : ''}</div>
    {row.description && <p>{row.description}</p>}
    <dl className={styles.values}>
      <div><dt>Core default</dt><dd><Value value={row.core} absent={row.presence === 'Stock only' ? 'Outside the typed schema' : 'No field default'}/></dd></div>
      <div><dt>Bundled backend YAML</dt><dd><Value value={row.stockItems ?? row.stock} absent="Omitted"/></dd></div>
    </dl>
    {row.emptyConfig !== undefined && <div>With an empty config, the parent supplies <Value value={row.emptyConfig} absent=""/>.</div>}
    {row.conditions && <details className={styles.rules}><summary>Conditional validation</summary>
      <ul>{row.conditions.map(note => <li key={note}>{note}</li>)}</ul></details>}
  </li>;
}

function matchRank(row: Entry, query: string, words: string[]): number {
  const path = row.path.toLowerCase();
  if (path === query) return 0;
  if (words.every(word => path.includes(word))) return 1;
  const values = row.stockItems ?? [row.stock];
  if (values.some(value => typeof value === 'string' && words.every(word => value.toLowerCase().includes(word)))) return 2;
  if ([row.description, ...(row.conditions ?? [])].some(value => value?.toLowerCase().includes(query))) return 3;
  return -1;
}

function Pagination({page, count, onChange, label}: Readonly<{
  page: number; count: number; onChange: (index: number) => void; label: string;
}>) {
  return <nav className={styles.pages} aria-label={label}>
    <button type="button" disabled={page === 0} onClick={() => onChange(page - 1)}>Previous</button>
    <span>Page {page + 1} of {count}</span>
    <button type="button" disabled={page + 1 === count} onClick={() => onChange(page + 1)}>Next</button>
  </nav>;
}

export default function ConfigReference() {
  const [term, setTerm] = useState('');
  const [group, setGroup] = useState('');
  const [pageSize, setPageSize] = useState(25);
  const [page, setPage] = useState(0);
  const resultsStart = useRef<HTMLElement>(null);
  const {pathname, search} = useLocation();
  const linkedPath = useIsBrowser() ? new URLSearchParams(search).get('setting') : null;
  if (linkedPath !== null) {
    const entry = entries.find(row => row.path === linkedPath);
    return <section aria-label="Configuration option">
      <Link to={pathname}>Browse all settings</Link>
      {entry
        ? <ul className={styles.list}><Setting key={entry.path} row={entry}/></ul>
        : <p>This version of the reference has no setting named <code>{linkedPath}</code>.</p>}
    </section>;
  }
  const query = term.trim().toLowerCase();
  const words = query.split(/\s+/);
  const groups = group ? [[group, sections.get(group)!] as const] : [...sections];
  const candidates = groups.flatMap(([, settings]) => settings);
  const result = query ? candidates.map(row => ({row, rank: matchRank(row, query, words)}))
    .filter(hit => hit.rank >= 0).sort((a, b) => a.rank - b.rank).map(hit => hit.row) : candidates;
  const offset = page * pageSize;
  const visible = result.slice(offset, offset + pageSize);
  const visibleGroups = new Map<string, Entry[]>();
  for (const row of visible) {
    const root = rootOf(row.path);
    const section = sections.has(root) ? root : topLevel;
    const name = query ? '' : section;
    if (!visibleGroups.has(name)) visibleGroups.set(name, []);
    visibleGroups.get(name)!.push(row);
  }
  const pageCount = Math.ceil(result.length / pageSize);
  function pageFromBottom(next: number) {
    setPage(next);
    resultsStart.current?.focus({preventScroll: true});
    resultsStart.current?.scrollIntoView({block: 'start'});
  }

  return <section aria-label="Configuration options">
    <div className={styles.filters}>
      <label>Search settings<input type="search" placeholder="Path or environment variable" value={term}
        onChange={event => {setTerm(event.target.value); setPage(0);}}/></label>
      <label>Section<select value={group} onChange={event => {setGroup(event.target.value); setPage(0);}}>
        <option value="">All sections</option>
        {[...sections].map(([name, items]) => <option key={name} value={name}>{name} ({items.length})</option>)}
      </select></label>
      <label>Per page<select value={pageSize} onChange={event => {setPageSize(Number(event.target.value)); setPage(0);}}>
        {pageSizes.map(size => <option key={size}>{size}</option>)}
      </select></label>
    </div>
    <section className={styles.resultBar} ref={resultsStart} tabIndex={-1} aria-label="Settings results">
      <output className={styles.metadata}>{result.length
        ? `Showing ${offset + 1}–${offset + visible.length} of ${result.length} settings`
        : 'No matching settings. Try a shorter path or another section.'}</output>
      {pageCount > 1 && <Pagination page={page} count={pageCount} onChange={setPage} label="Pagination above settings"/>}
    </section>
    {[...visibleGroups].map(([name, items]) => <React.Fragment key={name}>
      {name && <h2 className={styles.sectionTitle}>{name}</h2>}
      <ul className={styles.list}>{items.map(row => <Setting key={row.path} row={row}/>)}</ul>
    </React.Fragment>)}
    {pageCount > 1 && <Pagination page={page} count={pageCount} onChange={pageFromBottom} label="Pagination below settings"/>}
  </section>;
}
