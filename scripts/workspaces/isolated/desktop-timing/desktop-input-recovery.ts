import type { Browser, Page } from 'puppeteer';
import type { Protocol } from 'devtools-protocol';

type TimingBrowser = Pick<Browser, 'newPage' | 'close'>;

// Each sample observes a change on the same desktop before the next gesture starts.
export async function measureSamples(count: number, measureSample: (index: number) => Promise<void>) {
  for (let index = 0; index < count; index++) {
    await measureSample(index);
  }
}

/** Return any claimed desktop before closing the QA browser. Keep the original failure first. */
export async function runDesktopTiming(
  browser: TimingBrowser,
  trace: boolean,
  measure: (page: Page, markClaimed: () => void) => void | Promise<void>,
) {
  const failures = [];
  let page: Page | undefined;
  let claimed = false;
  try {
    page = await browser.newPage();
    await measure(page, () => {
      claimed = true;
    });
  } catch (error) {
    failures.push(error);
  }
  if (claimed && page) {
    try {
      const handback = await page.waitForFunction(
        () =>
          [...document.querySelectorAll('button')].find(
            (b) => b.textContent.trim() === 'Return control to Run' && !b.disabled,
          ),
        { timeout: 5000 },
      );
      const button = handback.asElement();
      if (!button) throw new Error('The desktop handback button disappeared.');
      await (await button.toElement('button')).click();
      await page.waitForFunction(() => !document.querySelector('.desktop-screen.is-controlled'), {
        timeout: 8000,
      });
    } catch (error) {
      failures.push(error);
    }
  }
  if (trace && page) {
    // Receipts are optional diagnostics; page creation or the connection can fail before capture.
    try {
      const receipts = await page.evaluate(() =>
        window.gaiaInputStarts
          .filter((x) => x.transport === 'socket' && x.commandId)
          .map(({ operationId, commandId, ingressWall }) => ({ operationId, commandId, ingressWall })),
      );
      for (const receipt of receipts) console.log(JSON.stringify(receipt));
    } catch {
      /* Preserve the measurement and handback results if the tab has already closed. */
    }
  }
  try {
    await browser.close();
  } catch (error) {
    failures.push(error);
  }
  reportFailures(failures);
}

function reportFailures(failures: unknown[]) {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, 'Desktop timing failed in multiple stages', { cause: failures[0] });
}

// Fault injection is confined to this QA browser tab. Never resubmit the intercepted input.
export async function verifyWheelRecovery(page: Page, phase: 'before' | 'after' | 'offline') {
  const session = await page.createCDPSession();
  const atResponse = phase === 'after';
  let deliveries = 0;
  let interrupted = false;
  let restoreNetwork: ReturnType<typeof setTimeout> | undefined;
  const failures = [];
  const receiptWait = new AbortController();
  const interception = Promise.withResolvers<never>();
  const intercept = async (event: Protocol.Fetch.RequestPausedEvent) => {
    const { request, requestId } = event;
    const chunks = request.postDataEntries?.map((entry) => entry.bytes);
    // Chrome can split UTF-8 JSON across binary entries. Older clients provide only inline text.
    const body =
      chunks?.length && chunks.every((chunk) => chunk !== undefined)
        ? Buffer.concat(chunks.map((chunk) => Buffer.from(chunk, 'base64'))).toString('utf8')
        : request.postData;
    const input = JSON.parse(body || '{}').input;
    if (input?.action === 'gui_scroll') {
      deliveries++;
      if (!interrupted && (!atResponse || event.responseStatusCode === 200)) {
        interrupted = true;
        if (phase === 'offline') {
          await page.setOfflineMode(true);
          if (receiptWait.signal.aborted) return;
          restoreNetwork = setTimeout(() => {
            page.setOfflineMode(false).catch(interception.reject);
          }, 7000);
        }
        await session.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' });
        return;
      }
    }
    await session.send('Fetch.continueRequest', { requestId });
  };
  const onPaused = (event: Protocol.Fetch.RequestPausedEvent) => {
    intercept(event).catch(interception.reject);
  };
  try {
    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: '*/gui/input', requestStage: atResponse ? 'Response' : 'Request' }],
    });
    session.on('Fetch.requestPaused', onPaused);
    const [response] = await Promise.race([
      interception.promise,
      Promise.all([
        page.waitForResponse(
          async (res) =>
            res.url().endsWith('/gui/input/result') && res.ok() && (await res.json()).action === 'gui_scroll',
          { timeout: phase === 'offline' ? 30000 : 15000, signal: receiptWait.signal },
        ),
        page.mouse.wheel({ deltaY: 80 }),
      ]),
    ]);
    const receipt = await response.json();
    if (!interrupted || deliveries !== 1 || receipt.success !== atResponse) {
      throw new Error(
        'Unexpected delivery count or terminal wheel outcome when interrupted ' + phase + ' admission.',
      );
    }
    if (phase === 'before') {
      // The terminal response can reach the browser before its follow-up control inspection.
      await page.waitForFunction(() =>
        document.body.textContent.includes('Input failed. Review the desktop before correcting it.'),
      );
    }
    await page.waitForFunction(
      () =>
        document.querySelector('.desktop-screen.is-controlled:not(:disabled)') &&
        document.querySelector('.desktop-caption')?.textContent === 'Live desktop' &&
        [...document.querySelectorAll('button')].some(
          (b) => !b.disabled && b.textContent.trim() === 'Return control to Run',
        ),
      { timeout: 8000 },
    );
    console.log(
      JSON.stringify({ interrupted: phase, deliveries, terminalSuccess: receipt.success, liveControl: true }),
    );
  } catch (error) {
    failures.push(error);
  }
  clearTimeout(restoreNetwork);
  receiptWait.abort();
  session.off('Fetch.requestPaused', onPaused);
  if (phase === 'offline') {
    try {
      await page.setOfflineMode(false);
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    await session.detach();
  } catch (error) {
    failures.push(error);
  }
  reportFailures(failures);
}
