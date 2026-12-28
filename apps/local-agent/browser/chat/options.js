const toggle = document.getElementById('connect');
const state = document.getElementById('state');
const statusLine = document.getElementById('status');
const copy = document.getElementById('copy');
const copyStatus = document.getElementById('copy-status');
const sites = { origins: chrome.runtime.getManifest().optional_host_permissions };
let revocationPending = false;

document.getElementById('extension-id').textContent = chrome.runtime.id;

function display(enabled, message = '', issue = false) {
  revocationPending = false;
  state.textContent = enabled ? 'On' : 'Off';
  toggle.setAttribute('aria-checked', String(enabled));
  statusLine.classList.toggle('issue', issue);
  statusLine.textContent = message;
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
    await chrome.storage.local.set({ connectFromChat: false });
  } finally {
    await removeGrants();
  }
}

async function readSetting() {
  const { connectFromChat } = await chrome.storage.local.get('connectFromChat');
  const granted = await chrome.permissions.contains(sites);
  if ((connectFromChat === true && !granted) || (connectFromChat !== true && (await hasSiteAccess()))) {
    await turnOff();
    display(false, 'Chrome site access changed. Turn on Connect from chat again to reconnect.');
  } else {
    display(connectFromChat === true && granted);
  }
}

async function update(action) {
  toggle.disabled = true;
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
  }
}

toggle.addEventListener('click', () => {
  if (toggle.disabled) return;
  void update(async () => {
    if (toggle.getAttribute('aria-checked') === 'true' || revocationPending) {
      await turnOff();
      display(false, 'Chat access is off. You can still share a tab manually.');
      return;
    }

    // This call must stay in the user gesture. Consent is never inferred from installation.
    const granted = await chrome.permissions.request(sites);
    if (!granted || !(await chrome.permissions.contains(sites))) {
      await turnOff();
      display(false, 'Site access was declined. You can still share a tab manually.');
      return;
    }
    await chrome.storage.local.set({ connectFromChat: true });
    display(true, 'Chat access is on for this profile. Send a request in a paired task to connect.');
  });
});

function refresh() {
  if (!toggle.disabled) void update(readSetting);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.connectFromChat) refresh();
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
