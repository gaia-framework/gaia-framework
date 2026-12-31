import { useState, useEffect } from 'react';
import type { CodeClient } from '@gaia-framework/code-preview-client';

type Page = { id: string; files: string[]; next?: string; offset: number; key: string };

type Navigation = {
  id: string;
  revision?: string;
  query: string;
  previous: { cursor?: string; offset: number }[];
  cursor?: string;
  offset: number;
};

export function useFilePage(
  api: CodeClient,
  id: string,
  revision: string | undefined,
  active: boolean,
  initialQuery = '',
) {
  const [nav, setNav] = useState<Navigation>({ id, revision, query: initialQuery, previous: [], offset: 0 });
  const [page, setPage] = useState<Page>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const { query, cursor, offset } = nav;
  const key = JSON.stringify([id, revision, query, cursor, retry]);
  const current = nav.id === id && nav.revision === revision;
  const loading = page?.key !== key;
  useEffect(() => {
    if (!current) {
      setNav((old) => ({
        id,
        revision,
        query: id === old.id ? old.query : initialQuery,
        previous: [],
        offset: 0,
      }));
      setPage(undefined);
      setError('');
      return;
    }
    if (!active || !loading) return;
    const abort = new AbortController();
    const timer = setTimeout(
      () => {
        api
          .filePage(id, query, cursor, abort.signal)
          .then((data) => {
            if (abort.signal.aborted) return;
            setPage({ ...data, id, key, offset });
            setError('');
          })
          .catch((err) => {
            if (abort.signal.aborted) return;
            if (err?.status === 409 && cursor) {
              // The first page may already be cached from before the edit.
              setRetry((n) => n + 1);
              setNav({ id, revision, query, previous: [], offset: 0 });
              return;
            }
            setError('Could not load files.');
          });
      },
      query && !cursor ? 200 : 0,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [api, id, revision, active, query, cursor, offset, current, key, loading, initialQuery]);
  const visible = page && current && page.id === id ? page : undefined;
  return {
    files: visible?.files ?? [],
    find: current ? query : '',
    loading: loading && !error,
    offset: visible?.offset ?? 0,
    error,
    retry: () => {
      setError('');
      setRetry((n) => n + 1);
    },
    query: (value: string) => {
      setError('');
      setNav({ id, revision, query: value, previous: [], offset: 0 });
    },
    back: nav.previous.length
      ? () => {
          setError('');
          const prior = nav.previous.at(-1)!;
          setNav({ ...nav, previous: nav.previous.slice(0, -1), ...prior });
        }
      : undefined,
    next: visible?.next
      ? () => {
          setNav({
            ...nav,
            previous: [...nav.previous, { cursor, offset }],
            cursor: visible.next,
            offset: offset + visible.files.length,
          });
        }
      : undefined,
  };
}
