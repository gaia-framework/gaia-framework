import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TabGroup } from '../../extension/groups.ts';

function fixture(t: import('node:test').TestContext) {
  const previous = globalThis.chrome;
  const tabs = new Map([
    [1, { groupId: -1, windowId: 5 }],
    [2, { groupId: -1, windowId: 5 }],
    [3, { groupId: 9, windowId: 5 }],
    [4, { groupId: -1, pinned: true, windowId: 5 }],
    [5, { groupId: -1, windowId: 5 }],
  ]);
  const group: { title?: string; color?: string } = {};
  Reflect.set(globalThis, 'chrome', {
    tabs: {
      get: async (id: number) => tabs.get(id),
      group: async ({
        groupId,
        createProperties,
        tabIds,
      }: {
        groupId?: number;
        createProperties?: { windowId: number };
        tabIds: number;
      }) => {
        if (groupId === undefined) assert.equal(createProperties?.windowId, 5);
        else assert.equal(groupId, 8);
        tabs.get(tabIds)!.groupId = 8;
        return 8;
      },
      ungroup: async (id: number) => {
        tabs.get(id)!.groupId = -1;
      },
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      get: async () => group,
      update: async (id: number, value: chrome.tabGroups.UpdateProperties) => {
        assert.equal(id, 8);
        Object.assign(group, value);
      },
    },
  });
  t.after(() => {
    if (previous === undefined) Reflect.deleteProperty(globalThis, 'chrome');
    else globalThis.chrome = previous;
  });
  const entries = [1, 2, 3, 4].map((tabId) => ({ tabId }));
  return { tabs, group, entries, control: new TabGroup() };
}

test('indicates the selected tab and restores only GAIA-owned grouping', async (t) => {
  const { tabs, group, entries, control } = fixture(t);
  for (const entry of entries) await control.include(entry);
  assert.equal(group.title, 'GAIA Code');
  assert.equal(tabs.get(3)!.groupId, 9);
  assert.equal(tabs.get(4)!.groupId, -1);
  tabs.get(5)!.groupId = 8;
  control.indicate(2, true, 2, 4);
  await control.updates;
  assert.match(group.title, /↖.*2\/4/);
  control.indicate(1, false, 1, 4);
  await control.updates;
  assert.equal(group.title, 'GAIA Code');
  tabs.get(2)!.groupId = 11;
  await control.restore(entries);
  assert.deepEqual(
    [...tabs.values()].map((tab) => tab.groupId),
    [-1, 11, 9, -1, 8],
  );
});

test('does not reclaim a group after a person customizes its name or color', async (t) => {
  const { tabs, group, entries, control } = fixture(t);
  await control.include(entries[0]);
  group.title = 'Personal';
  group.color = 'red';
  control.indicate(1, true, 1, 1);
  await control.updates;
  await control.include(entries[1]);
  await control.restore(entries);
  assert.equal(group.title, 'Personal');
  assert.equal(group.color, 'red');
  assert.equal(tabs.get(1)!.groupId, 8);
  assert.equal(tabs.get(2)!.groupId, -1);
});
