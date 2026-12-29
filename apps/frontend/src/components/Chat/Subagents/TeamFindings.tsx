import { useEffect, useId, useState } from 'react';
import { Button, Form } from 'react-bootstrap';
import type { MediaDto, TeamFinding } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';

export type DraftFinding = { key: string; text: string; files: MediaDto[]; artifactKeys?: string[] };
export const emptyFinding = (): DraftFinding => ({ key: '', text: '', files: [] });

export function prepareFindings(drafts: DraftFinding[]) {
  const findings: TeamFinding[] = [];
  const keys = new Set<string>();
  for (const [index, draft] of drafts.entries()) {
    const text = draft.text.trim();
    const label = draft.key.trim();
    if (!text && !label && !draft.files.length && !draft.artifactKeys?.length) continue;
    if (!text) return { error: 'Add a description to finding ' + (index + 1) + '.' };
    const key = label || 'finding' + (index + 1);
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(key))
      return { error: 'Start the finding key with a letter. Use letters, numbers, hyphens or underscores.' };
    if (keys.has(key)) return { error: 'Use a different key for each finding.' };
    keys.add(key);
    findings.push({ key, text, ...(draft.artifactKeys?.length && { artifactKeys: draft.artifactKeys }), ...(draft.files.length && { mediaIds: draft.files.map(item => item.id) }) });
  }
  return { findings };
}

export function FindingEditor({ required, artifacts, draft, index, update }: Readonly<{
  required?: boolean;
  artifacts: string[];
  draft: DraftFinding; index: number; update: (value: DraftFinding) => void;
}>) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <div className="team-record team-fields">
    <Form.Group controlId={id + '-text'}>
      <Form.Label>Finding {index + 1} · {required ? 'Required' : 'Optional'}</Form.Label>
      <Form.Control as="textarea" rows={2} value={draft.text} maxLength={2000} placeholder="What should the next worker know?"
        onChange={event => update({ ...draft, text: event.target.value })} />
    </Form.Group>
    <Form.Group controlId={id + '-key'}>
      <Form.Label>Finding key</Form.Label>
      <Form.Control readOnly={required} size="sm" placeholder={'finding' + (index + 1)} value={draft.key} maxLength={48}
        onChange={event => update({ ...draft, key: event.target.value })} />
    </Form.Group>
    {artifacts.map(key => <Form.Check key={key} label={'Include ' + key} id={id + key}
      checked={draft.artifactKeys?.includes(key) ?? false}
      disabled={!draft.artifactKeys?.includes(key) && draft.artifactKeys?.length === 4}
      onChange={event => update({ ...draft, artifactKeys: event.target.checked
        ? [...draft.artifactKeys ?? [], key] : draft.artifactKeys?.filter(item => item !== key) })} />)}
    {!!draft.files.length && <ul className="team-list">
      {draft.files.map(item => <li key={item.id} className="team-line">
        <span>{item.fileName}</span>
        <button className="team-open" type="button" aria-label={'Remove ' + item.fileName}
          onClick={() => update({ ...draft, files: draft.files.filter(file => file.id !== item.id) })}>Remove</button>
      </li>)}
    </ul>}
    <div>
      <button type="button" className="team-open" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide library' : 'Attach evidence'} · {draft.files.length} of 4
      </button>
      {open && <EvidencePicker selected={draft.files} add={item => update({ ...draft, files: [...draft.files, item] })} />}
    </div>
  </div>;
}

function EvidencePicker({ selected, add }: Readonly<{ selected: MediaDto[]; add: (file: MediaDto) => void }>) {
  const id = useId();
  const { mediaService } = useServices();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MediaDto[]>();
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setResults(undefined);
    const timer = setTimeout(() => {
      void mediaService.listMedia({ query: query.trim() || undefined, limit: 20 }).then(page => {
        if (active) setResults(page.items.filter(file => file.status === 'ready'));
      }).catch(() => { if (active) setFailed(true); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [query, mediaService, retry]);
  return <section aria-label="Evidence from Media Library">
    <p className="team-muted">Only the selected media references are saved with the finding.</p>
    <Form.Group controlId={id}>
      <Form.Label>Search Media Library</Form.Label>
      <Form.Control type="search" size="sm" value={query} onChange={event => setQuery(event.target.value)} />
    </Form.Group>
    {failed && <p role="alert">Couldn’t load media. <Button variant="link" size="sm" onClick={() => setRetry(retry + 1)}>Retry</Button></p>}
    {!failed && !results && <p role="status">Looking for media…</p>}
    {results?.length === 0 && <p role="status">No matching media.</p>}
    <ul className="team-list team-media">
      {results?.map(item => {
        const attached = selected.some(file => file.id === item.id);
        return <li key={item.id}>
          <button type="button" className="team-open" disabled={attached || selected.length >= 4} onClick={() => add(item)}>
            {item.fileName} · {item.type}{attached && ' · Attached'}
          </button>
        </li>;
      })}
    </ul>
  </section>;
}
