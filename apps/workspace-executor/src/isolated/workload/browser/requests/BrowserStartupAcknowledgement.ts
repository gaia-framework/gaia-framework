export type BrowserStartupAcknowledgement = Readonly<{
  version: 1; phase: 'usable-input'; visible: true; focused: true; painted: true;
  marker: 'gaia-input-ready'; paintEntry: 'first-contentful-paint';
}>;

export const BROWSER_STARTUP_ACKNOWLEDGEMENT: BrowserStartupAcknowledgement = Object.freeze({
  version: 1, phase: 'usable-input', visible: true, focused: true, painted: true,
  marker: 'gaia-input-ready', paintEntry: 'first-contentful-paint',
});
export const BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES = JSON.stringify(BROWSER_STARTUP_ACKNOWLEDGEMENT);
export const BROWSER_STARTUP_ACKNOWLEDGEMENT_LIMIT = 512;
export const BrowserStartupAcknowledgementSchema = {
  type: 'object', additionalProperties: false,
  required: ['version', 'phase', 'visible', 'focused', 'painted', 'marker', 'paintEntry'],
  properties: {
    version: { type: 'integer', const: 1 }, phase: { type: 'string', const: 'usable-input' },
    visible: { type: 'boolean', const: true }, focused: { type: 'boolean', const: true },
    painted: { type: 'boolean', const: true }, marker: { type: 'string', const: 'gaia-input-ready' },
    paintEntry: { type: 'string', const: 'first-contentful-paint' },
  },
};

/** Exact bytes also reject duplicate keys, BOM, invalid UTF-8 and alternative JSON serializations. */
export function parseBrowserStartupAcknowledgement(bytes: Uint8Array): BrowserStartupAcknowledgement {
  if (bytes.byteLength > BROWSER_STARTUP_ACKNOWLEDGEMENT_LIMIT
    || !Buffer.from(bytes).equals(Buffer.from(BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES, 'utf8'))) {
    throw new Error('Invalid canonical browser startup acknowledgement');
  }
  return BROWSER_STARTUP_ACKNOWLEDGEMENT;
}

export function supportsBrowserStartupAcknowledgementEncoding(contentType: string | undefined, encoding: string | undefined): boolean {
  return contentType !== undefined
    && /^application\/json(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?$/i.test(contentType)
    && (encoding === undefined || encoding.toLowerCase() === 'identity');
}

export function browserStartupTitle(nonce: string): string {
  if (!/^[a-f0-9]{36}$/.test(nonce)) throw new Error('Invalid browser startup nonce');
  return `GAIA Workspace ${nonce}`;
}

/** Pure renderer shared with the offline contract; nonce is validated before interpolation. */
export function renderBrowserStartupDocument(nonce: string): string {
  const title = browserStartupTitle(nonce);
  return `<!doctype html><title>${title}</title><main id="gaia-input-ready" tabindex="-1">Workspace input is starting</main><script nonce="${nonce}">
(() => {
  const marker = document.getElementById('gaia-input-ready');
  let painted = false, stopped = false, sending = false, frame, observer;
  function stop() { stopped = true; cancelAnimationFrame(frame); if (observer) observer.disconnect(); }
  function schedule() { if (!stopped) frame = requestAnimationFrame(check); }
  function check() {
    if (stopped) return;
    if (!painted || document.visibilityState !== 'visible') { schedule(); return; }
    marker.focus({preventScroll:true});
    const rect = marker.getBoundingClientRect();
    if (!document.hasFocus() || document.activeElement !== marker || rect.width <= 0 || rect.height <= 0
      || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) { schedule(); return; }
    if (sending) return;
    sending = true;
    fetch('/ready/${nonce}', {method:'POST',headers:{'Content-Type':'application/json'},body:${JSON.stringify(BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES)}})
      .then(response => { if (response.ok) stop(); else { sending = false; schedule(); } },
        () => { sending = false; schedule(); });
  }
  addEventListener('pagehide', stop, {once:true});
  if (typeof PerformanceObserver !== 'function') return;
  try {
    observer = new PerformanceObserver(list => {
      if (list.getEntries().some(entry => entry.entryType === 'paint' && entry.name === 'first-contentful-paint')) painted = true;
    });
    observer.observe({type:'paint',buffered:true});
    schedule();
  } catch { stop(); }
})();</script>`;
}
