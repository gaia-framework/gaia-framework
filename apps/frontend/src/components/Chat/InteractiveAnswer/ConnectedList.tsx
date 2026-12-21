import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { FiArrowUpRight, FiRefreshCw, FiX } from 'react-icons/fi';
import { useServices } from '../../../hooks/useServices';
import { destinations, loadResources, type Resource, type ResourceKind, type ResourcePage } from './ConnectedResources';

type ListProps = Readonly<{ kind: ResourceKind; label: string; filter: string }>;

export function ConnectedList({ kind, label, filter }: ListProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const { name, link, page } = destinations[kind];
  const library = kind === 'image' || kind === 'media';
  const title = label || page;
  return (
    <section className="answer-connected" aria-label={title}>
      <div className="connected-row">
        <h4>{title}</h4>
        <button type="button" className="connected-primary" aria-expanded={open} aria-controls={id}
          onClick={() => setOpen(!open)}>
          {open ? 'Hide' : (library ? 'Choose ' : 'Show ') + name}
        </button>
        <Link to={link}>{page} <FiArrowUpRight aria-hidden /></Link>
      </div>
      <div id={id}>
        {open && <Results kind={kind} filter={library ? '' : filter.trim()} />}
      </div>
    </section>
  );
}

function Results({ kind, filter }: Readonly<{ kind: ResourceKind; filter: string }>) {
  const services = useServices();
  const { name } = destinations[kind];
  const [page, setPage] = useState<ResourcePage>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  const [selected, setSelected] = useState<Resource>();
  const [paginated, setPaginated] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async (cursor?: string, background = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(false);
    setBusy(true);
    if (!cursor && !background) {
      setPage(undefined);
      setSelected(undefined);
    }
    try {
      const result = await loadResources(services, kind, controller.signal, cursor);
      if (controller.signal.aborted) return;
      setPaginated(!!cursor);
      setPage(previous => {
        if (!cursor || !previous) return result;
        const rows = new Map([...previous.rows, ...result.rows].map(row => [row.id, row]));
        return { ...result, rows: [...rows.values()], partial: previous.partial || result.partial };
      });
    } catch {
      if (!controller.signal.aborted) {
        setPage(undefined);
        setSelected(undefined);
        setPaginated(false);
        setError(true);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [services, kind]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  // Only refresh an explicitly opened status panel while it is on screen.
  // Never disturb manual pagination or media playback.
  const live = kind !== 'media' && kind !== 'image' && !paginated && !error;
  useEffect(() => {
    if (!live || busy) return;
    const timer = window.setInterval(() => {
      if (document.hidden || !panel.current || panel.current.closest('[hidden]')) return;
      const { top, bottom } = panel.current.getBoundingClientRect();
      if (bottom > 0 && top < window.innerHeight) void load(undefined, true);
    }, 60000);
    return () => window.clearInterval(timer);
  }, [live, busy, load]);

  const needle = filter.toLocaleLowerCase();
  const visible = page?.rows.filter(row =>
    [row.title, row.detail, row.status].join(' ').toLocaleLowerCase().includes(needle));
  return (
    <div className="connected-results" aria-busy={busy} ref={panel}>
      <div className="connected-row">
        <small>{filter ? 'Filter · ' + filter : 'From your GAIA account'}{live && ' · Updates every minute'}</small>
        <button type="button" onClick={() => void load()} disabled={busy}>
          <FiRefreshCw aria-hidden /> Refresh
        </button>
      </div>
      {error && <p role="alert">Couldn’t load {name}. Refresh to try again.</p>}
      {page?.partial && <p role="status">Some activity is unavailable. Refresh to check again.</p>}
      {!busy && !error && visible?.length === 0 && !page?.partial && (
        <p role="status">No {filter && 'matching '}{name}{page?.cursor ? ' on these pages' : ''}.</p>
      )}
      {selected && <SelectedMedia key={selected.id} item={selected} close={() => setSelected(undefined)} />}
      {!!visible?.length && (
        <ul className="connected-items">
          {visible.map(row => (
            <li key={row.id} className="connected-row">
              <div>
                {row.media
                  ? <button type="button" aria-pressed={selected?.id === row.id}
                    onClick={() => setSelected(row)}>{row.title}</button>
                  : row.link ? <Link to={row.link}>{row.title}</Link> : <span>{row.title}</span>}
                {row.detail && <small>{row.detail}</small>}
              </div>
              <span className="connected-status">{row.status}</span>
            </li>
          ))}
        </ul>
      )}
      {busy ? <p role="status">Loading {name}…</p> : page?.cursor &&
        <button type="button" onClick={() => void load(page.cursor ?? undefined)}>Load more</button>}
    </div>
  );
}

function SelectedMedia({ item, close }: Readonly<{ item: Resource; close: () => void }>) {
  const [failed, setFailed] = useState(false);
  const { media, title } = item;
  if (!media) return null;
  const playback = { src: media.signedUrl, onError: () => setFailed(true) };
  return (
    <figure className="connected-preview">
      <figcaption className="connected-row">
        <strong>{title}</strong>
        <button type="button" aria-label="Close preview" onClick={close}><FiX aria-hidden /></button>
      </figcaption>
      {failed ? <p role="alert">Preview unavailable. Refresh and select the file again.</p> : <>
        {media.type === 'image' && <img alt={title} referrerPolicy="no-referrer" {...playback} />}
        {media.type === 'audio' && <audio aria-label={title} controls preload="none" {...playback} />}
        {media.type === 'video' && <video aria-label={title} controls playsInline preload="metadata" {...playback} />}
      </>}
    </figure>
  );
}
