import React, {useEffect, useRef, useState} from 'react';
import {useLocation} from '@docusaurus/router';
import DocBreadcrumbs from '@theme-original/DocBreadcrumbs';
import IconCopy from '@theme/Icon/Copy';
import IconSuccess from '@theme/Icon/Success';
import styles from './styles.module.css';

async function loadMarkdown(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, {signal, mode: 'same-origin'});
  if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
    throw new Error('Markdown unavailable');
  }
  const text = await response.text();
  if (!text.trim() || /^\s*<(?:!doctype\s+html|html\b)/i.test(text)) {
    throw new Error('Markdown unavailable');
  }
  return text;
}

function CopyPage({url}: Readonly<{url: string}>) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (status === 'copied') {
      const timer = window.setTimeout(() => setStatus('idle'), 2500);
      return () => window.clearTimeout(timer);
    }
  }, [status]);

  async function copy() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus('copying');
    try {
      const clipboard = navigator.clipboard;
      if (clipboard?.write && typeof ClipboardItem !== 'undefined') {
        // Start the clipboard write in the click event so WebKit retains user activation.
        const blob = loadMarkdown(url, controller.signal).then(text => new Blob([text], {type: 'text/plain'}));
        await Promise.all([blob, clipboard.write([new ClipboardItem({'text/plain': blob})])]);
      } else if (clipboard?.writeText) {
        const text = await loadMarkdown(url, controller.signal);
        await clipboard.writeText(text);
      } else {
        setStatus('failed');
        return;
      }
      if (!controller.signal.aborted) setStatus('copied');
    } catch {
      if (!controller.signal.aborted) setStatus('failed');
    } finally {
      request.current = null;
    }
  }

  const Icon = status === 'copied' ? IconSuccess : IconCopy;
  return (
    <div className={styles.action}>
      <button type="button" className={styles.button} onClick={copy}
        aria-disabled={status === 'copying'} aria-label="Copy page" title="Copy page as Markdown">
        <Icon width="16" height="16" aria-hidden="true" />
        {status === 'copied' ? 'Copied' : status === 'copying' ? 'Copying…' : 'Copy page'}
      </button>
      <span role="status" className={status === 'failed' ? styles.notice : styles.visuallyHidden}>
        {status === 'copied' && 'Page copied as Markdown.'}
        {status === 'failed' && <>Couldn’t copy. <a href={url}>Open Markdown</a></>}
      </span>
    </div>
  );
}

export default function DocBreadcrumbsWithCopy() {
  const {pathname} = useLocation();
  const url = pathname.replace(/\/$/, '') + '/index.md';
  return (
    <div className={styles.row}>
      <DocBreadcrumbs />
      <CopyPage key={url} url={url} />
    </div>
  );
}
