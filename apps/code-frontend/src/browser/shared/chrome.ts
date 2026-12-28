import type { BrowserTarget } from '@gaia-framework/code-preview-client';

export function chromeListing(extensionId?: string) {
  if (!extensionId || !/^[a-p]{32}$/.test(extensionId)) return undefined;
  return 'https://chromewebstore.google.com/detail/' + extensionId;
}

// A Chrome destination represents one share. Stopping consumes it, even
// though the desktop remains paired and Chrome keeps the tabs open.
export function forgetShare(targets: BrowserTarget[] | undefined, targetId?: string) {
  if (!targets?.some((target) => target.kind === 'chrome' && target.id === targetId)) return targets;
  return targets.filter((target) => target.id !== targetId);
}
