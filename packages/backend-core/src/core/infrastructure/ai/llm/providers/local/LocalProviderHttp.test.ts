import { expect } from "chai";
import sinon from "sinon";
import { LocalProviderHttp } from "./LocalProviderHttp.js";

describe("LocalProviderHttp", () => {
  afterEach(() => sinon.restore());

  for (const failure of ['status', 'transport'] as const) {
    it(`keeps a request-local retry override separate from configured ${failure} retries`, async () => {
      const fetchStub = sinon.stub(globalThis, 'fetch');

      if (failure === 'status') {
        fetchStub.onFirstCall().resolves(new Response(null, { status: 503 }));
        fetchStub.onSecondCall().resolves(new Response(null, { status: 503 }));
      } else {
        fetchStub.onFirstCall().rejects(new TypeError('Synthetic transport failure'));
        fetchStub.onSecondCall().rejects(new TypeError('Synthetic transport failure'));
      }

      fetchStub.onThirdCall().resolves(new Response('{}'));
      const http = createHttp({ maximumRetries: 1 });

      await expectRejected(http.request('/native', {}, undefined, 0), failure === 'status' ? 'provider_unavailable' : 'transport');
      expect(fetchStub.callCount).to.equal(1);
      const handle = await http.request('/native', {});

      handle.dispose();
      expect(fetchStub.callCount).to.equal(3);
    });
  }

  it("retries transient responses and sends optional bearer authentication", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch");

    fetchStub.onFirstCall().resolves(new Response(null, { status: 503 }));
    fetchStub.onSecondCall().resolves(new Response("{}", { status: 200 }));
    const http = createHttp({ maximumRetries: 1, apiToken: "local-token" });

    const handle = await http.request("/native", { test: true });

    handle.dispose();

    expect(fetchStub.callCount).to.equal(2);
    expect(String(fetchStub.secondCall.args[0])).to.equal(
      "http://localhost:9999/native",
    );
    const headers = new Headers(fetchStub.secondCall.args[1]?.headers);

    expect(headers.get("Authorization")).to.equal("Bearer local-token");
  });

  it("does not retry permanent request failures or log response content", async () => {
    const logger = loggerStub();
    const cancel = sinon.stub();
    const fetchStub = sinon.stub(globalThis, "fetch").resolves(
      new Response(new ReadableStream({ cancel }), { status: 400 }),
    );
    const http = createHttp({ maximumRetries: 2 }, logger);

    await expectRejected(http.request("/native", {}), "request_rejected");

    expect(fetchStub.callCount).to.equal(1);
    expect(cancel.calledOnce).to.equal(true);
    expect(JSON.stringify(logger.warn.args)).not.to.contain("must-not-log");
  });

  it("cancels the final transient response body before surfacing failure", async () => {
    const cancel = sinon.stub();

    sinon.stub(globalThis, "fetch").resolves(
      new Response(new ReadableStream({ cancel }), { status: 503 }),
    );
    const http = createHttp({ maximumRetries: 0 });

    await expectRejected(http.request("/native", {}), "provider_unavailable");

    expect(cancel.calledOnce).to.equal(true);
  });

  it("preserves the original HTTP failure when response cleanup fails", async () => {
    sinon.stub(globalThis, "fetch").resolves(
      new Response(new ReadableStream({
        cancel: () => {
          throw new Error("cleanup failed");
        },
      }), { status: 400 }),
    );
    const http = createHttp();

    await expectRejected(http.request("/native", {}), "request_rejected");
  });

  it("does not enter retry backoff when cancellation occurs during response cleanup", async () => {
    const clock = sinon.useFakeTimers();
    const controller = new AbortController();
    const fetchStub = sinon.stub(globalThis, "fetch").resolves(
      new Response(new ReadableStream({
        cancel: () => controller.abort(new Error("cancelled during cleanup")),
      }), { status: 503 }),
    );
    const http = createHttp({ maximumRetries: 1 });
    let rejection: unknown;

    const request = http.request("/native", {}, controller.signal)
      .catch((error: unknown) => {
        rejection = error;
      });

    await clock.tickAsync(0);
    await request;

    expect(fetchStub.callCount).to.equal(1);
    expect(rejection).to.be.instanceOf(Error);
  });

  it("enforces its request timeout", async () => {
    sinon.stub(globalThis, "fetch").callsFake((_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason);
        }, { once: true });
      }),
    );
    const http = createHttp({ requestTimeoutMs: 10 });

    await expectRejected(http.request("/native", {}), "timed out");
  });

  it("normalizes custom external abort reasons as cancellation", async () => {
    const logger = loggerStub();
    const controller = new AbortController();

    sinon.stub(globalThis, "fetch").callsFake((_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason);
        }, { once: true });
      }),
    );
    const http = createHttp({}, logger);

    const request = http.request("/native", {}, controller.signal);

    controller.abort(new Error("operator cancelled"));

    try {
      await request;
      expect.fail("Expected request to reject");
    } catch (error) {
      expect(error).to.be.instanceOf(Error);
      expect((error as Error).name).to.equal("AbortError");
    }

    expect(String(logger.warn.firstCall.args[0])).to.contain("category=cancelled");
  });
});

function createHttp(
  overrides: {
    maximumRetries?: number;
    requestTimeoutMs?: number;
    apiToken?: string;
  } = {},
  logger = loggerStub(),
): LocalProviderHttp {
  return new LocalProviderHttp(
    {
      provider: "test-provider",
      baseUrl: "http://localhost:9999",
      maximumRetries: overrides.maximumRetries ?? 0,
      requestTimeoutMs: overrides.requestTimeoutMs ?? 1_000,
      apiToken: overrides.apiToken,
    },
    logger as any,
  );
}

function loggerStub() {
  return {
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
    debug: sinon.stub(),
  };
}

async function expectRejected(
  promise: Promise<unknown>,
  message: string,
): Promise<void> {
  try {
    await promise;
    expect.fail("Expected promise to reject");
  } catch (error) {
    expect(String(error)).to.contain(message);
  }
}
