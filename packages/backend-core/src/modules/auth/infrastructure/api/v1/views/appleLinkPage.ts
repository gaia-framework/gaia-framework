import { createHash } from 'node:crypto';
import type { Response } from 'express';
import type { AppleCallbackDto } from '../../../../application/dtos/requests/AppleCallbackDto.js';

// Apple posts a one-use response here. Keep the pages and their optional scripts
// self-contained so the provider fields never leave the callback endpoint.
const style = `
  :root {
    color-scheme: light dark;
    --background: #f4f5f7;
    --surface: #fff;
    --border: #d9dde3;
    --text: #17191d;
    --muted: #656b75;
    --action: #181818;
    --on-action: #fff;
    --focus: #1677ff;
    font:
      100%/1.5 system-ui,
      sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --background: #181818;
      --surface: #222;
      --border: #3b3b3b;
      --text: #f5f7fa;
      --muted: #aeb4be;
      --action: #f4f5f7;
      --on-action: #181818;
      --focus: #5aa6ff;
    }
  }
  * {
    box-sizing: border-box;
  }
  body {
    margin: 0;
    min-height: 100svh;
    display: flex;
    padding: max(20px, env(safe-area-inset-top))
      max(16px, env(safe-area-inset-right)) max(20px, env(safe-area-inset-bottom))
      max(16px, env(safe-area-inset-left));
    background: var(--background);
    color: var(--text);
  }
  main {
    margin: auto;
    width: min(100%, 440px);
    padding: 32px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow-wrap: anywhere;
  }
  @media (max-width: 520px) {
    main {
      padding: 24px 20px;
    }
  }
  @media (max-width: 400px) {
    main {
      padding: 22px 18px;
    }
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 20px;
    font-weight: 650;
  }
  h1 {
    margin: 0;
    font-size: 1.8rem;
    line-height: 1.2;
    font-weight: 750;
  }
  p {
    margin: 8px 0 0;
    color: var(--muted);
  }
  form {
    margin-top: 24px;
  }
  button,
  .return {
    width: 100%;
    min-height: 46px;
    padding: 11px 16px;
    border: 1px solid transparent;
    border-radius: 6px;
    background: var(--action);
    color: var(--on-action);
    font: inherit;
    font-weight: 650;
    cursor: pointer;
  }
  .return {
    display: block;
    margin-top: 24px;
    text-align: center;
    text-decoration: none;
  }
  [hidden] {
    display: none !important;
  }
  :is(button, .return):focus-visible {
    outline: 3px solid var(--focus);
    outline-offset: 2px;
  }
  :is(button, .return):active {
    opacity: 0.85;
  }
`;
const styleHash = createHash('sha256').update(style).digest('base64');

// Only these static scripts may run. Provider fields and callback addresses are DOM data.
const checkAccount = `
  const form = document.querySelector('form');
  const mode = form.elements.namedItem('continueLink');
  const status = document.getElementById('status');
  const instructions = status.textContent;
  try {
    mode.value = 'auto';
    form.hidden = true;
    status.textContent = 'Checking your GAIA account…';
    form.requestSubmit();
  } catch {
    mode.value = '1';
    form.hidden = false;
    status.textContent = instructions;
  }`;

const openApp = `
  const link = document.querySelector('.return');
  const status = document.getElementById('status');
  const instructions = status.textContent;
  link.hidden = true;
  status.textContent = 'Opening GAIA…';
  setTimeout(() => {
    link.hidden = false;
    status.textContent = instructions;
  }, 1200);
  location.replace(link.href);`;

const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" aria-hidden="true" width="26" height="26">
  <g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="10">
    <g stroke="#20C9DF">
      <path d="M128 20l5 8v43h-10V28z" fill="#20C9DF" stroke="none"/>
      <path d="M128 71c0 22-13 41-30 57"/>
      <path d="M128 71c0 22 13 41 30 57"/>
      <path d="M91 58v18c0 22-17 36-39 36H34"/>
      <path d="M165 58v18c0 22 17 36 39 36h18"/>
    </g>
    <g stroke="#7967F2">
      <path d="M128 236l-5-8v-43h10v43z" fill="#7967F2" stroke="none"/>
      <path d="M128 185c0-22-13-41-30-57"/>
      <path d="M128 185c0-22 13-41 30-57"/>
      <path d="M91 198v-18c0-22-17-36-39-36H34"/>
      <path d="M165 198v-18c0-22 17-36 39-36h18"/>
    </g>
  </g>
</svg>`;

function attribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function continuationForm(fields: AppleCallbackDto, label: string): string {
  const inputs = (['code', 'state', 'user', 'error'] as const).flatMap(name => {
    const value = fields[name];
    if (typeof value !== 'string') return [];
    return [`<input type="hidden" name="${name}" value="${attribute(value)}">`];
  });

  return `<form method="post">
    ${inputs.join('\n    ')}
    <input type="hidden" name="continueLink" value="1">
    <button type="submit">${label}</button>
  </form>`;
}

interface AppleLinkPage {
  title: string;
  message: string;
  action?: string;
  script?: string;
  form?: boolean;
  status?: number;
}

function sendPage(res: Response, page: AppleLinkPage): void {
  const policy = [
    "default-src 'none';",
    `style-src 'sha256-${styleHash}';`,
  ];

  if (page.script) {
    const scriptHash = createHash('sha256').update(page.script).digest('base64');
    policy.push(`script-src 'sha256-${scriptHash}';`);
  }

  policy.push(
    "base-uri 'none';",
    "frame-ancestors 'none';",
    page.form ? "form-action 'self' com.gaiaframework.gaia:" : "form-action 'none'",
  );

  const scriptTag = page.script ? `<script>${page.script}</script>` : '';

  // The continuation's same-origin POST needs its Origin for deployment origin checks.
  res.status(page.status ?? 200).set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': page.form ? 'same-origin' : 'no-referrer',
    'Content-Security-Policy': policy.join(' '),
  }).type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <title>${page.title} · GAIA</title>
    <style>${style}</style>
  </head>
  <body>
    <main aria-labelledby="title">
      <div class="brand">${mark} GAIA</div>
      <h1 id="title">${page.title}</h1>
      <p id="status" role="status">${page.message}</p>
      ${page.action ?? ''}
    </main>
    ${scriptTag}
  </body>
</html>`);
}

export function sendAppleLinkPage(res: Response, fields?: AppleCallbackDto, automatic = false): void {
  if (!fields) {
    sendPage(res, {
      status: 403,
      title: 'Check your GAIA account',
      message: 'Close this window, sign in to the same GAIA account in your browser, then start linking again from Account Access.',
    });
    return;
  }
  sendPage(res, {
    title: 'Add Apple sign-in',
    message: fields.error
      ? 'Apple sign-in didn’t finish. Return to Account Access to review the result.'
      : 'Link the Apple Account you just chose so you can use it to sign in to this GAIA account.',
    form: true,
    action: continuationForm(fields, fields.error ? 'Return to GAIA' : 'Link Apple account'),
    script: automatic ? checkAccount : undefined,
  });
}

export function sendAppleLinkReturnPage(res: Response, callback: URL): void {
  sendPage(res, {
    title: 'Return to GAIA',
    message: 'Continue in GAIA to see your Apple sign-in result.',
    action: `<a class="return" href="${attribute(callback.href)}">Return to GAIA</a>`,
    script: openApp,
  });
}
