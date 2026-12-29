const heading = document.querySelector<HTMLElement>('#heading')!;
const explanation = document.querySelector<HTMLElement>('#explanation')!;
const page = document.querySelector<HTMLElement>('#page')!;
const choices = document.querySelector<HTMLElement>('#choices')!;
const buttons = choices.querySelectorAll('button');
const scopeNote = document.querySelector<HTMLElement>('#scope-note')!;
const dismiss = document.querySelector<HTMLButtonElement>('#dismiss')!;

let id: string;
let responding = false;

function expired() {
  choices.hidden = true;
  scopeNote.hidden = true;
  page.hidden = true;
  heading.textContent = 'Request unavailable';
  explanation.textContent =
    'This request ended or the desktop disconnected. Send a new request from GAIA Code.';
  dismiss.hidden = false;
  dismiss.focus();
}

async function decide(decision: string | undefined) {
  if (!decision || !id || responding || choices.hidden) return;
  responding = true;
  for (const button of buttons) button.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'chromeApprovalDecision', id, decision });
    if (result?.ok === true) window.close();
    else expired();
  } catch {
    expired();
  }
}

async function show() {
  id = decodeURIComponent(location.hash.slice(1));
  if (!id) return expired();
  const info = await chrome.runtime.sendMessage({ type: 'chromeApprovalInfo', id });
  if (info?.directory === true) {
    heading.textContent = 'Share open tab titles and sites?';
    explanation.textContent =
      'This request sends the titles and sites of eligible open tabs to the model. They may reveal private information and be saved with the run. Opening a page still follows your website permissions.';
    for (const button of buttons) {
      button.hidden = !['once', 'deny'].includes(button.dataset.decision ?? '');
    }
  } else if (typeof info?.origin === 'string' && new URL(info.origin).origin === info.origin) {
    heading.textContent = 'Allow control of this tab?';
    document.querySelector<HTMLElement>('#origin')!.textContent = info.origin;
    document.querySelector<HTMLElement>('#title')!.textContent = info.title || '';
    page.hidden = false;
    explanation.textContent =
      'The agent can use this tab for one turn with your current sign-in. The model can receive text and screenshots, which may be saved with the run.';
    scopeNote.hidden = false;
  } else {
    return expired();
  }
  choices.hidden = false;
}

for (const button of buttons) {
  button.addEventListener('click', () => void decide(button.dataset.decision));
}
dismiss.addEventListener('click', () => window.close());
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (choices.hidden) window.close();
  else void decide('deny');
});

document.addEventListener('DOMContentLoaded', () => {
  void show().catch(expired);
}, { once: true });
