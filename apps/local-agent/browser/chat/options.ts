type Settings = { connectFromChat?: boolean; allowedOrigins?: string[]; accessMode?: string };

const toggle = document.querySelector<HTMLButtonElement>('#connect')!;
const state = document.querySelector<HTMLElement>('#state')!;
const statusLine = document.querySelector<HTMLElement>('#status')!;
const copy = document.querySelector<HTMLButtonElement>('#copy')!;
const copyStatus = document.querySelector<HTMLElement>('#copy-status')!;
const sites = { origins: chrome.runtime.getManifest().optional_host_permissions ?? [] };
const policy = document.querySelector<HTMLFieldSetElement>('#policy')!;
const saved = document.querySelector<HTMLElement>('#saved')!;
const origins = document.querySelector<HTMLElement>('#origins')!;
const modes = policy.querySelectorAll<HTMLInputElement>('input[name="mode"]');
const preferenceKeys = ['connectFromChat', 'accessMode', 'allowedOrigins'];
const toolbar = document.querySelector<HTMLButtonElement>('#toolbar')!;
const toolbarState = document.querySelector<HTMLElement>('#toolbar-state')!;
const toolbarStatus = document.querySelector<HTMLElement>('#toolbar-status')!;
let revocationPending = false;
let toolbarUncertain = false;

document.querySelector<HTMLElement>('#extension-id')!.textContent = chrome.runtime.id;

async function updateToolbar(enabled?: boolean) {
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
    toolbarStatus.textContent =
      'Couldn’t confirm toolbar access. Try again or disable the extension in Chrome.';
  } finally {
    toolbar.disabled = false;
  }
}

toolbar.addEventListener('click', () => {
  void updateToolbar(!toolbarUncertain && toolbar.getAttribute('aria-checked') !== 'true');
});

function display(enabled: boolean, message = '', issue = false) {
  revocationPending = false;
  policy.hidden = !enabled;
  if (!enabled) origins.replaceChildren();
  state.textContent = enabled ? 'On' : 'Off';
  toggle.setAttribute('aria-checked', String(enabled));
  statusLine.classList.toggle('issue', issue);
  statusLine.textContent = message;
}

function savedOrigins(settings: Settings) {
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
    .sort((left, right) => left.localeCompare(right));
}

function showPolicy(settings: Settings) {
  // Earlier builds granted eligible sites together when chat was enabled.
  const all =
    settings.accessMode === 'all' || (settings.accessMode === undefined && settings.connectFromChat === true);
  for (const radio of modes) radio.checked = radio.value === (all ? 'all' : 'ask');

  const entries = savedOrigins(settings);
  saved.hidden = !entries.length;
  document.querySelector<HTMLElement>('#saved-info')!.textContent = all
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

async function changePolicy(changes: (settings: Settings) => Settings, message: string, removing = false) {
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
    (origins.querySelector('button') ?? policy.querySelector<HTMLInputElement>(':checked'))?.focus();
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

async function update(action: () => Promise<void>) {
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
document.addEventListener('DOMContentLoaded', () => {
  void updateToolbar();
  void update(readSetting);
}, { once: true });

copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(chrome.runtime.id);
    copyStatus.textContent = 'Extension ID copied.';
  } catch {
    copyStatus.textContent = 'Select the extension ID and copy it manually.';
  }
});

const examples: Record<string, string[]> = {
  plain: [
    'Summarize my active Chrome tab.',
    'Use my "Field notes" tab to check the heading.',
    'Use my YouTube tab and summarize it.',
    'List my open Chrome tabs.',
  ],
  shortcut: [
    '@chrome active Summarize this page.',
    '@chrome "Field notes" Check the heading.',
    '@chrome youtube.com Summarize this page.',
    '@chrome tabs Find the calendar and select it.',
  ],
};
const prompts = document.querySelector<HTMLElement>('#prompts')!;
const exampleStatus = document.querySelector<HTMLElement>('#example-status')!;
const formats = document.querySelectorAll('.format button');
const template = document.querySelector<HTMLTemplateElement>('#prompt')!;
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;

function clearFeedback() {
  clearTimeout(feedbackTimer);
  prompts.querySelector('.copied')?.classList.remove('copied');
  exampleStatus.classList.remove('issue');
  exampleStatus.textContent = '';
}

async function copyExample(button: HTMLButtonElement, text: string) {
  try {
    await navigator.clipboard.writeText(text);
    if (!button.isConnected) return;
    clearFeedback();
    button.classList.add('copied');
    exampleStatus.textContent = 'Example copied.';
    feedbackTimer = setTimeout(clearFeedback, 1800);
  } catch {
    if (!button.isConnected) return;
    clearFeedback();
    exampleStatus.classList.add('issue');
    exampleStatus.textContent = 'Select the example and copy it manually.';
  }
}

function showExamples(format: string) {
  clearFeedback();
  for (const button of formats) button.setAttribute('aria-pressed', String(button.id === format));
  prompts.replaceChildren();
  for (const text of examples[format]) {
    const row = template.content.cloneNode(true) as DocumentFragment;
    row.querySelector('span')!.textContent = text;
    const copyButton = row.querySelector('button')!;
    copyButton.setAttribute('aria-label', 'Copy example “' + text + '”');
    copyButton.addEventListener('click', () => void copyExample(copyButton, text));
    prompts.append(row);
  }
  document.querySelector<HTMLElement>('#example-note')!.textContent =
    format === 'plain'
      ? 'Listing tabs shares titles and sites without giving control. Use a quoted title to choose one tab.'
      : 'The @chrome tabs shortcut lets the agent see eligible titles and sites and select one tab.';
}

for (const button of formats) button.addEventListener('click', () => showExamples(button.id));
showExamples('plain');
