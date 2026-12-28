import { useState } from 'react';
import { FiChrome, FiChevronRight, FiCopy, FiExternalLink } from 'react-icons/fi';
import type { BrowserTarget } from '@gaia-framework/code-preview-client';
import { chromeListing } from './chrome';

const listing = chromeListing(import.meta.env.VITE_GAIA_CODE_CHROME_EXTENSION_ID);
const extensions = 'chrome://extensions';

export function ChromeSetup({ checked, desktops }: { checked: boolean; desktops?: BrowserTarget[] }) {
  const [feedback, setFeedback] = useState('');

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(extensions);
      setFeedback('Copied. Paste in the address bar in Chrome.');
    } catch {
      setFeedback('Select and copy the address above, then paste it in Chrome.');
    }
  }

  return (
    <details className="chrome-setup">
      <summary>
        <FiChrome aria-hidden />
        Connect Chrome
        <FiChevronRight aria-hidden />
      </summary>
      <div>
        <strong>Set up once on your desktop</strong>
        {listing ? (
          <a href={listing} target="_blank" rel="noopener noreferrer">
            Install from Chrome Web Store <FiExternalLink aria-hidden />
          </a>
        ) : (
          <>
            <p>
              In the Chrome profile you use, open <code>{extensions}</code>. Turn on Developer mode and choose{' '}
              <b>Load unpacked</b>. Select the GAIA Code extension folder from your desktop setup.
            </p>
            <button type="button" onClick={copyAddress}>
              <FiCopy aria-hidden /> Copy extensions address
            </button>
            <span role="status">{feedback}</span>
          </>
        )}
        <p>Pair the desktop bridge with your Code server. Keep the desktop awake.</p>
        <strong>Share tabs from Chrome</strong>
        <p>
          Click GAIA Code in the toolbar on each tab you want to share, or use Ctrl+Shift+Y (⌘+Shift+Y on
          Mac). Use one window and the same site. Then refresh connections and choose your desktop.
        </p>
        <strong>Or connect from chat</strong>
        <p>
          If available, enable <b>Connect from chat</b> in the extension options. For one turn, start your
          instructions with <code>@chrome youtube.com</code> or <code>@chrome "title phrase"</code>.
        </p>
        <p>
          To let the agent choose, use <code>@chrome tabs</code>. This shares eligible site names and tab
          titles with your model.
        </p>
        {checked && (
          <span role="status" className="chrome-availability">
            {!desktops?.length
              ? 'No shared Chrome tabs found. Check the desktop bridge and share a tab, then refresh.'
              : desktops.length === 1
                ? 'Chrome is ready. Choose ' + desktops[0].label + ' under Destination above.'
                : 'Chrome is ready. Choose your desktop under Destination above.'}
          </span>
        )}
      </div>
    </details>
  );
}
