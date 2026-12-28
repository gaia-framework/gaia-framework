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
      await navigator.clipboard.writeText(listing ?? extensions);
      setFeedback('Copied. Paste in Chrome on your paired desktop.');
    } catch {
      setFeedback(
        listing ? 'Use the link above to copy the store address.' : 'Select and copy the address above.',
      );
    }
  }

  return (
    <details className="chrome-setup">
      <summary>
        <FiChrome aria-hidden />
        Install Chrome extension
        <FiChevronRight aria-hidden />
      </summary>
      <div>
        <strong>Set up Chrome on your paired desktop</strong>
        <p>
          Sharing sends sites, tab titles, screenshots, controls and page text, including off-screen text,
          to GAIA Code. Your model may receive this data and it may be saved with the run.
        </p>
        {listing ? (
          <>
            <a href={listing} target="_blank" rel="noopener noreferrer">
              Install from Chrome Web Store <FiExternalLink aria-hidden />
            </a>
            <p>Open the listing in your Chrome profile. Review the permissions and confirm there.</p>
          </>
        ) : (
          <p>
            For a development build, open <code>{extensions}</code>, turn on Developer mode and choose{' '}
            <b>Load unpacked</b>. For toolbar sharing only, select{' '}
            <code>apps/local-agent/browser/extension</code> from a trusted framework checkout. For{' '}
            <b>Connect from chat</b>, prepare a folder using <code>apps/local-agent/docs/chrome.md</code>.
          </p>
        )}
        <button type="button" onClick={copyAddress}>
          <FiCopy aria-hidden /> {listing ? 'Copy Chrome Web Store link' : 'Copy extensions address'}
        </button>
        <span role="status">{feedback}</span>
        <p>Register the extension ID with the desktop bridge and pair it with your Code server.</p>
        <strong>Share tabs from Chrome</strong>
        <p>
          If prompted, enable <b>Toolbar sharing</b> in Chrome access. Click GAIA Code on each tab or use
          Ctrl+Shift+Y (⌘+Shift+Y on Mac). Use one window and the same site. Then refresh connections and
          choose your desktop.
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
