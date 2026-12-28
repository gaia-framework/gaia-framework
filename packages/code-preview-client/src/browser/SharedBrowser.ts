export interface BrowserTarget {
  id: string;
  label: string;
  kind: 'workspace' | 'private' | 'chrome' | 'computer';
  origins?: string[];
  hint?: string;
}

export interface BrowserActivity {
  target: string;
  controller: 'human' | 'agent';
  title: string;
  count: number;
}

export interface SharedBrowserView {
  id: string;
  targetId: string;
  label: string;
  kind: BrowserTarget['kind'];
  version: number;
  controller: BrowserActivity['controller'];
  address: string;
  width: number;
  height: number;
  jpeg?: string;
  agentAllowed: boolean;
  actions: string[];
  tabs: { id: string; title: string; active: boolean }[];
  events: { id: string; title: string; at: string; actor: string }[];
}

export interface BrowserPacket {
  op: string;
  id?: string;
  targetId?: string;
  version?: number;
  address?: string;
  tabId?: string;
  text?: string;
  key?: string;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  width?: number;
  height?: number;
}

export type BrowserResponse =
  SharedBrowserView | { targets: BrowserTarget[]; session?: SharedBrowserView } | { closed: true };
