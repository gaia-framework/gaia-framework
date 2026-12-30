import { useState } from 'react';
import { FiChrome, FiChevronRight, FiCopy, FiExternalLink } from 'react-icons/fi';
import type { BrowserTarget } from '@gaia-framework/code-preview-client';
import { chromeListing } from './chrome';

const listing = chromeListing(import.meta.env.VITE_GAIA_CODE_CHROME_EXTENSION_ID);
const extensions = 'chrome://extensions';

export function ChromeSetup({ checked, desktops }: Readonly<{ checked: boolean; desktops?: BrowserTarget[] }>) {
  const [feedback, setFeedback] = useState('');

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(listing ?? extensions);
      setFeedback('Copied. Paste in Chrome on your paired desktop.');
    } catch {
      setFeedback(listing ? 'Copy the Store link above.' : 'Select and copy the address above.');
    }
  }

  const desktopStatus = () => {
    if (!desktops?.length) {
      return 'No shared Chrome tabs found. Check the desktop bridge and share a tab, then refresh.';
    }
    if (desktops.length === 1) {
      return 'Chrome is ready. Choose ' + desktops[0].label + ' under Destination above.';
    }
    return 'Chrome is ready. Choose your desktop under Destination above.';
  };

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
            <p>In desktop Chrome, choose Add to Chrome, review permissions and confirm.</p>
          </>
        ) : (
          <p>
            Follow <code>apps/local-agent/docs/chrome.md</code> to build the extension. Open{' '}
            <code>{extensions}</code>, enable Developer mode and choose <b>Load unpacked</b>.
            Select the prepared folder for <b>Connect from chat</b> or{' '}
            <code>apps/local-agent/dist/browser/extension</code> for toolbar sharing only.
          </p>
        )}
        <button type="button" onClick={copyAddress}>
          <FiCopy aria-hidden /> {listing ? 'Copy Chrome Web Store link' : 'Copy extensions address'}
        </button>
        <output>{feedback}</output>
        <p>Register the extension ID with your desktop bridge. Pair GAIA Code with your server.</p>
        <strong>Connect from chat</strong>
        <p>
          If available, enable <b>Connect from chat</b> in the extension. Try “Use my open
          YouTube tab and summarize it” or <code>@chrome youtube.com Summarize this page</code>.
          This shares one tab for the turn. Chrome may ask for permission.
        </p>
        <p>
          “List my open Chrome tabs” or <code>@chrome tabs</code> shares eligible tab titles and sites
          with your model.
        </p>
        <strong>Or share tabs manually</strong>
        <p>
          Enable <b>Toolbar sharing</b> if prompted. Click GAIA Code on each tab or use Ctrl+Shift+Y
          (⌘+Shift+Y on Mac). Use one site in one window. Refresh connections and choose your desktop.
        </p>
        {checked && (
          <output className="chrome-availability">{desktopStatus()}</output>
        )}
      </div>
    </details>
  );
}
