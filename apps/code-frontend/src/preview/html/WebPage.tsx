import { useEffect, useMemo, useState } from 'react';
import { FiGlobe } from 'react-icons/fi';
import type { CodeClient } from '@gaia-framework/code-preview-client';
import type { EditBuffer } from '../../state/drafts';
import type { FileLink } from '../FileDocument';
import { destination } from '../links';
import type { staticPage } from './staticHtml';
import { sectionUrl, styledPage } from './staticStyles';
import { usePreview } from '../usePreview';

const worker = () => new Worker(new URL('./html.worker.ts', import.meta.url), { type: 'module' });

type Props = {
  path: string;
  text: string;
  open: FileLink;
  fragment?: string;
  onNavigated: () => void;
  buffers: EditBuffer[];
  api: CodeClient;
  session: string;
  revision?: string;
  ready: boolean;
  debug?: () => void;
};

export default function WebPage({
  path,
  text,
  open,
  fragment,
  onNavigated,
  buffers,
  api,
  session,
  revision,
  ready,
  debug,
}: Readonly<Props>) {
  const input = useMemo(() => ({ path, text }), [path, text]);
  const page = usePreview<ReturnType<typeof staticPage>>(worker, input);
  const [showStatic, setShowStatic] = useState(false);
  const [result, setResult] = useState<{
    page: typeof page;
    html: string;
    skipped: number;
    revision?: string;
  }>();
  useEffect(() => {
    if (!page?.sheets.length) return;
    const cancel = new AbortController();
    const load = async (file: string, signal: AbortSignal) => {
      const item = buffers.find((b) => b.file.path === file);
      if (item) return item.value;
      const read = await api.file(session, file, signal);
      if (read.path !== file) throw new Error('Stylesheet path mismatch');
      return read.content;
    };
    void styledPage(page, load, cancel.signal)
      .then((value) => {
        if (!cancel.signal.aborted) setResult({ page, revision, ...value });
      })
      .catch(() => {
        if (!cancel.signal.aborted)
          setResult({ page, revision, html: page.html, skipped: page.skipped + page.sheets.length });
      });
    return () => cancel.abort();
  }, [api, session, revision, page, buffers]);
  if (page === undefined) return <small><output>Rendering HTML…</output></small>;
  if (!page) {
    return <p><output>This document could not be rendered. Open Source to read it.</output></p>;
  }
  const previewPage = () => {
    if (!page.sheets.length) return page;
    if (result?.page === page && result.revision === revision) return result;
    return undefined;
  };

  const display = previewPage();
  const section = fragment && page.anchors.includes(fragment) ? fragment : undefined;
  function follow(key: string) {
    const href = page?.links.find(([file]) => file === key)?.[1];
    const target = destination(path, href);
    if (target?.kind === 'workspace') open(target.path, target.fragment);
  }
  const launchText = () => {
    if (debug && path.endsWith('.html')) {
      if (ready) return 'Choose Run app to open it in isolated Chromium.';
      return 'Save edits before using Run app.';
    }
    return 'Open Source to inspect the page.';
  };

  return (
    <>
      <div className="webpage-tools">
        <small>
          Static preview · Scripts and network off{display?.skipped ? ' · Some styles unavailable' : ''}
        </small>
        {page.links.length > 0 && (
          <select aria-label="Linked files" value="" onChange={(event) => follow(event.target.value)}>
            <option value="" disabled>
              Linked files
            </option>
            {page.links.map(([file]) => (
              <option key={file} value={file}>
                {file}
              </option>
            ))}
          </select>
        )}
        {debug && path.endsWith('.html') && (
          <button
            className="browser-launch"
            onClick={debug}
            disabled={!ready}
            title={
              ready
                ? 'Choose whether to run this page in isolated Chromium'
                : 'Save edits before running this page'
            }
          >
            <FiGlobe />
            Run app
          </button>
        )}
      </div>
      {page.scriptOnly && !showStatic && (
        <div className="script-page">
          <FiGlobe />
          <strong>No static content</strong>
          <span>
            This page may need JavaScript to display content.{' '}
            {launchText()}
          </span>
          <button type="button" onClick={() => setShowStatic(true)}>
            Show static layout
          </button>
        </div>
      )}
      {fragment && !section && (
        <small className="section-notice">
          <output>Section unavailable in this preview.</output>
        </small>
      )}
      {display ? (
        <iframe
          title={'Static preview of ' + path}
          hidden={page.scriptOnly && !showStatic}
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={display.html}
          onLoad={(event) => {
            if (section) {
              event.currentTarget.contentWindow?.location.replace(sectionUrl(section));
              onNavigated();
            }
          }}
        />
      ) : (
        <small><output>Opening local stylesheets…</output></small>
      )}
    </>
  );
}
