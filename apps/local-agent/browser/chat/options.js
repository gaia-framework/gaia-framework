const toggle = document.getElementById('connect');
const state = document.getElementById('state');
const statusLine = document.getElementById('status');
const copy = document.getElementById('copy');
const copyStatus = document.getElementById('copy-status');
const sites = { origins: chrome.runtime.getManifest().optional_host_permissions };
const policy = document.getElementById('policy');
const saved = document.getElementById('saved');
const origins = document.getElementById('origins');
const modes = policy.querySelectorAll('input[name="mode"]');
const preferenceKeys = ['connectFromChat', 'accessMode', 'allowedOrigins'];
const toolbar = document.getElementById('toolbar');
const toolbarState = document.getElementById('toolbar-state');
const toolbarStatus = document.getElementById('toolbar-status');
let revocationPending = false;
let toolbarUncertain = false;

document.getElementById('extension-id').textContent = chrome.runtime.id;

async function updateToolbar(enabled) {
  toolbar.disabled = true;
  try {
    if (typeof enabled === 'boolean') await chrome.storage.local.set({ toolbarSharing: enabled });
    const allowed = (await chrome.storage.local.get('toolbarSharing')).toolbarSharing === true;
    toolbarUncertain = false;
    toolbar.setAttribute('aria-checked', String(allowed));
    toolbarState.textContent = allowed ? 'On' : 'Off';
    toolbarStatus.textContent = '';
  } catch {
    toolbarUncertain = true;
    toolbarState.textContent = 'Check access';
    toolbarStatus.classList.add('issue');
    toolbarStatus.textContent = 'Couldn’t confirm toolbar access. Try again or disable the extension in Chrome.';
  } finally {
    toolbar.disabled = false;
  }
}

toolbar.addEventListener('click', () => {
  void updateToolbar(!toolbarUncertain && toolbar.getAttribute('aria-checked') !== 'true');
});
void updateToolbar();

function display(enabled, message = '', issue = false) {
  revocationPending = false;
  policy.hidden = !enabled;
  if (!enabled) origins.replaceChildren();
  state.textContent = enabled ? 'On' : 'Off';
  toggle.setAttribute('aria-checked', String(enabled));
  statusLine.classList.toggle('issue', issue);
  statusLine.textContent = message;
}

function savedOrigins(settings) {
  if (!Array.isArray(settings.allowedOrigins)) return [];
  return [...new Set(settings.allowedOrigins)]
    .filter((value) => {
      try {
        const url = new URL(value);
        return (
          url.origin === value &&
          (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
        );
      } catch {
        return false;
      }
    })
    .sort();
}

function showPolicy(settings) {
  // Earlier builds granted eligible sites together when chat was enabled.
  const all =
    settings.accessMode === 'all' || (settings.accessMode === undefined && settings.connectFromChat === true);
  for (const radio of modes) radio.checked = radio.value === (all ? 'all' : 'ask');

  const entries = savedOrigins(settings);
  saved.hidden = !entries.length;
  document.getElementById('saved-info').textContent = all
    ? 'This list applies when you switch back to asking. Removing a site here leaves all-sites access on.'
    : 'GAIA can use these sites without asking. Remove a site to ask again.';
  origins.replaceChildren();
  for (const origin of entries) {
    const item = document.createElement('li');
    const name = document.createElement('bdi');
    name.textContent = origin;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + origin);
    remove.addEventListener(
      'click',
      () =>
        void changePolicy(
          (settings) => ({
            allowedOrigins: savedOrigins(settings).filter((current) => current !== origin),
          }),
          'Site removed.',
          true,
        ),
    );
    item.append(name, remove);
    origins.append(item);
  }
}

async function changePolicy(changes, message, removing = false) {
  if (policy.disabled || policy.hidden) return;
  await update(async () => {
    const current = await chrome.storage.local.get(preferenceKeys);
    if (current.connectFromChat !== true || !(await chrome.permissions.contains(sites))) {
      return readSetting();
    }
    await chrome.storage.local.set(changes(current));
    await readSetting(message);
  });
  if (removing && !policy.hidden) {
    (origins.querySelector('button') ?? policy.querySelector(':checked')).focus();
  }
}

for (const radio of modes) {
  radio.addEventListener('change', async () => {
    if (!radio.checked) return;
    await changePolicy(() => ({ accessMode: radio.value }), 'Website permissions updated.');
    if (!policy.hidden) radio.focus();
  });
}

async function hasSiteAccess() {
  const { origins = [] } = await chrome.permissions.getAll();
  return origins.some((origin) => sites.origins.includes(origin));
}

async function removeGrants() {
  await chrome.permissions.remove(sites);
  if (await hasSiteAccess()) throw new Error('Site access remains');
}

async function turnOff() {
  // Stop accepting requests before revoking site access, even if Chrome is busy.
  try {
    await chrome.storage.local.set({ connectFromChat: false, accessMode: 'ask', allowedOrigins: [] });
  } finally {
    await removeGrants();
  }
}

async function readSetting(message = '') {
  const settings = await chrome.storage.local.get(preferenceKeys);
  const { connectFromChat } = settings;
  const granted = await chrome.permissions.contains(sites);
  if ((connectFromChat === true && !granted) || (connectFromChat !== true && (await hasSiteAccess()))) {
    await turnOff();
    display(false, 'Chrome site access changed. Turn on Connect from chat again to reconnect.');
  } else {
    if (connectFromChat === true && granted) showPolicy(settings);
    display(connectFromChat === true && granted, message);
  }
}

async function update(action) {
  toggle.disabled = true;
  policy.disabled = true;
  try {
    await action();
  } catch {
    try {
      await turnOff();
      display(false, 'Chat access is off. Check site permissions in Chrome and try again.', true);
    } catch {
      revocationPending = true;
      state.textContent = 'Check access';
      statusLine.classList.add('issue');
      statusLine.textContent =
        'Couldn’t confirm access. Try the switch again to remove access or disable the extension in Chrome.';
    }
  } finally {
    toggle.disabled = false;
    policy.disabled = policy.hidden;
  }
}

toggle.addEventListener('click', () => {
  if (toggle.disabled) return;
  void update(async () => {
    if (toggle.getAttribute('aria-checked') === 'true' || revocationPending) {
      await turnOff();
      display(false, 'Chat access is off.');
      return;
    }

    // This call must stay in the user gesture. Consent is never inferred from installation.
    const granted = await chrome.permissions.request(sites);
    if (!granted || !(await chrome.permissions.contains(sites))) {
      await turnOff();
      display(false, 'Site access was declined. Chat access is off.');
      return;
    }
    await chrome.storage.local.set({ connectFromChat: true, accessMode: 'ask', allowedOrigins: [] });
    await readSetting('Chat access is on. Choose when GAIA should ask for permission.');
  });
});

function refresh() {
  if (!toggle.disabled) void update(readSetting);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && preferenceKeys.some((key) => key in changes)) refresh();
  if (area === 'local' && changes.toolbarSharing && !toolbar.disabled) void updateToolbar();
});
chrome.permissions.onRemoved.addListener(refresh);
window.addEventListener('focus', refresh);
void update(readSetting);

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(chrome.runtime.id);
    copyStatus.textContent = 'Extension ID copied.';
  } catch {
    copyStatus.textContent = 'Select the extension ID and copy it manually.';
  }
});
