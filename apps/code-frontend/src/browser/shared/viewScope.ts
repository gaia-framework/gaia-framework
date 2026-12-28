import type { SharedBrowserView } from '@gaia-framework/code-preview-client';

// Keep focus on a tab button when switching pages. Draft input and handoff
// confirmation belong only to the page the user was looking at.
export function viewScope(session: Pick<SharedBrowserView, 'id' | 'version' | 'address' | 'tabs'>) {
  const activeTab = session.tabs.find((tab) => tab.active)?.id;
  return {
    activeTab,
    viewer: session.id,
    page: JSON.stringify([session.id, session.version, session.address, activeTab]),
  };
}
