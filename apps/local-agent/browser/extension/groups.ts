// Chrome's visual groups are organizational only. The shared set always
// comes from separate user gestures, even if another tab joins the group.
const label = 'GAIA Code';

export class TabGroup {
  id?: number;
  title?: string;
  relinquished = false;
  updates = Promise.resolve();

  async include(entry: { tabId: number }) {
    if (!chrome.tabGroups || this.relinquished) return;
    const tab = await chrome.tabs.get(entry.tabId);
    if (tab.pinned || tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) return;
    if (this.id === undefined) {
      this.id = await chrome.tabs.group({
        createProperties: { windowId: tab.windowId },
        tabIds: entry.tabId,
      });
      this.title = label;
      await chrome.tabGroups.update(this.id, { title: label, color: 'blue' });
    } else if (await this.owned()) {
      await chrome.tabs.group({ groupId: this.id, tabIds: entry.tabId });
    }
  }

  async owned() {
    if (this.id === undefined || this.relinquished) return false;
    const group = await chrome.tabGroups.get(this.id);
    if (group.title !== this.title || group.color !== 'blue') this.relinquished = true;
    return !this.relinquished;
  }

  indicate(selected: number, agent: boolean, position: number, count: number) {
    this.updates = this.updates
      .then(async () => {
        if (this.id === undefined || !(await this.owned())) return;
        const current = await chrome.tabs.get(selected);
        const title =
          agent && current.groupId === this.id
            ? '↖ GAIA · Agent' + (count > 1 ? ' ' + position + '/' + count : '')
            : label;
        if (title === this.title) return;
        await chrome.tabGroups.update(this.id, { title });
        this.title = title;
      })
      .catch(() => {});
  }

  async restore(tabs: Pick<ReadonlyMap<number, { tabId: number }>, 'values'>) {
    await this.updates;
    if (this.id === undefined || !(await this.owned())) return;
    // The user may have added tabs, renamed this group or moved an original.
    // Leave customizations alone. Remove only our own grouping.
    if (this.title !== label) await chrome.tabGroups.update(this.id, { title: label });
    for (const { tabId } of tabs.values()) {
      const tab = await chrome.tabs.get(tabId).catch(() => undefined);
      if (tab?.groupId === this.id) await chrome.tabs.ungroup(tabId).catch(() => {});
    }
  }
}
