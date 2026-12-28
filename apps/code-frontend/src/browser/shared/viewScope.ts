import type { SharedBrowserView } from '@gaia-framework/code-preview-client';

// Keep focus on a tab button when switching pages. Draft input and handoff
// confirmation belong only to the page the user was looking at.
export function viewScope(
  session: Pick<SharedBrowserView, 'id' | 'kind' | 'version' | 'controller' | 'address' | 'tabs'>,
) {
  const activeTab = session.tabs.find((tab) => tab.active)?.id;
  // Chrome hands off every shared tab, including tabs that aren't selected.
  const sharedTabs = session.kind === 'chrome' ? session.tabs.map((tab) => tab.id) : undefined;
  return {
    activeTab,
    viewer: session.id,
    page: JSON.stringify([session.id, session.version, session.controller, session.address, activeTab, sharedTabs]),
  };
}
