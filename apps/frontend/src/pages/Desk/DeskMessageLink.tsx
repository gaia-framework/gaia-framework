import { useEffect, useRef, useState } from 'react';
import { FiExternalLink } from 'react-icons/fi';
import { useServices } from '../../hooks/useServices';

type Source = { provider: 'google' | 'microsoft'; providerAccountId: string; messageId: string };

const hosts = {
  google: ['mail.google.com'],
  microsoft: ['outlook.office.com', 'outlook.office365.com', 'outlook.live.com'],
};

function isReadView(url: URL, source: Source) {
  if (source.provider === 'google')
    return url.pathname === '/mail/u/' && /^\?authuser=[^&]+$/.test(url.search)
      && /^[a-f\d]{1,64}$/i.test(source.messageId) && url.hash === '#all/' + source.messageId;

  if (url.hash) return false;
  if (/^\/mail\/deeplink\/read\/[A-Za-z0-9_+%=-]+\/?$/i.test(url.pathname)) return !url.search;

  return url.pathname === '/owa/' && url.searchParams.size === 2 && !!url.searchParams.get('ItemID')
    && url.searchParams.get('viewmodel') === 'ReadMessageItem';
}

function validateLink(raw: string, source: Source) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts[source.provider].includes(url.hostname) || !isReadView(url, source))
    throw new Error('Unexpected mailbox link');

  return url.href;
}

export default function DeskMessageLink({ source, position }: Readonly<{ source: Source; position?: number }>) {
  const { integrationsService } = useServices();
  const browser = useRef<Window | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const provider = source.provider === 'google' ? 'Gmail' : 'Outlook';

  useEffect(() => () => {
    browser.current?.close();
    browser.current = null;
  }, [integrationsService, source.provider, source.providerAccountId, source.messageId]);

  async function open() {
    if (browser.current) return;
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
      setError('Allow pop-ups to open the original message.');
      return;
    }
    tab.opener = null;
    browser.current = tab;
    setLoading(true);
    setError('');
    try {
      const { url } = await integrationsService.desk.getDeskMessageLink(source);
      if (browser.current === tab && !tab.closed) tab.location.replace(validateLink(url, source));
    } catch {
      tab.close();
      if (browser.current === tab) setError('The original message is unavailable. Check your mailbox and its permissions.');
    } finally {
      if (browser.current === tab) {
        browser.current = null;
        setLoading(false);
      }
    }
  }

  return <div className="desk-message-link">
    <button type="button" disabled={loading} onClick={() => void open()}>
      <FiExternalLink aria-hidden /> {loading ? 'Checking message…' : 'Open ' + (position ? 'message ' + position : 'original') + ' in ' + provider}
    </button>
    {error && <small role="status">{error}</small>}
  </div>;
}
