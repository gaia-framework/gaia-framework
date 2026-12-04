import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import {
  assertPublicMediaAddress,
  pinnedMediaLookup,
  SafeHttpRemoteMediaFetcher,
  type RemoteMediaRequestExecutor,
} from "./SafeHttpRemoteMediaFetcher.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("SafeHttpRemoteMediaFetcher", () => {
  let sandbox: sinon.SinonSandbox;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let fetcher: SafeHttpRemoteMediaFetcher;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    logger = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
    fetcher = new SafeHttpRemoteMediaFetcher(logger);
  });

  afterEach(() => sandbox.restore());

  it("stops waiting for DNS on cancellation without starting the download", async () => {
    const controller = new AbortController();
    let finishLookup!: (addresses: Array<{ address: string; family: 4 }>) => void;
    const lookup = new Promise<Array<{ address: string; family: 4 }>>(resolve => { finishLookup = resolve; });
    const request = sandbox.stub<Parameters<RemoteMediaRequestExecutor>, ReturnType<RemoteMediaRequestExecutor>>();
    const pending = new SafeHttpRemoteMediaFetcher(logger, () => lookup, request)
      .fetch("https://media.example/image.png", {
        timeoutMs: 1000, defaultMimeType: "image/png", maximumBytes: 1024, abortSignal: controller.signal,
      });
    controller.abort(new Error("Edit cancelled"));
    try {
      await expect(pending).to.be.rejectedWith("Edit cancelled");
    } finally {
      finishLookup([{ address: "8.8.8.8", family: 4 }]);
    }
    sinon.assert.notCalled(request);
    sinon.assert.notCalled(logger.warn);
  });

  it("propagates caller cancellation to an in-flight download", async () => {
    const controller = new AbortController();
    const fetcher = new SafeHttpRemoteMediaFetcher(logger, async () => [{ address: "8.8.8.8", family: 4 }],
      async (_url, _address, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        controller.abort(new Error("Edit cancelled"));
      }));
    await expect(fetcher.fetch("https://media.example/image.png", {
      timeoutMs: 1000, defaultMimeType: "image/png", maximumBytes: 1024, abortSignal: controller.signal,
    })).to.be.rejectedWith("Edit cancelled");
    sinon.assert.notCalled(logger.warn);
  });

  it("returns the pinned address in the format requested by Node's socket lookup", () => {
    const address = { address: "8.8.8.8", family: 4 } as const;
    const lookup = pinnedMediaLookup(address);
    const callback = sinon.spy();
    lookup("media.example", { all: true }, callback);
    lookup("media.example", {}, callback);
    expect(callback.firstCall.args).to.deep.equal([null, [address]]);
    expect(callback.secondCall.args).to.deep.equal([null, address.address, 4]);
  });

  it("closes the request when the declared download size exceeds the limit", async () => {
    const request = sandbox.stub<Parameters<RemoteMediaRequestExecutor>, ReturnType<RemoteMediaRequestExecutor>>();
    request.resolves(fakeResponse(200, { "content-length": "1025" }));
    const source = new SafeHttpRemoteMediaFetcher(logger, async () => [{ address: "8.8.8.8", family: 4 }], request);
    await expect(source.fetch("https://media.example/image.png", {
      timeoutMs: 1000, defaultMimeType: "image/png", maximumBytes: 1024,
    })).to.be.rejectedWith("Remote media could not be fetched");
    expect(request.firstCall.args[2].aborted).to.equal(true);
  });

  for (const url of [
    "http://127.0.0.1/media.png",
    "http://10.0.0.1/media.png",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/media.png",
    "http://[fd00::1]/media.png",
    "http://[::ffff:7f00:1]/media.png",
    "http://[::ffff:a9fe:a9fe]/media.png",
    "http://[::7f00:1]/media.png",
    "http://[64:ff9b::7f00:1]/media.png",
    "http://[2002:7f00:1::]/media.png",
    "http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/media.png",
  ]) {
    it(`rejects non-public media target ${url}`, async () => {
      await expect(fetcher.fetch(url, {
        defaultMimeType: "image/png",
        maximumBytes: 1024,
        timeoutMs: 100,
      })).to.be.rejectedWith("Remote media could not be fetched");
      sinon.assert.calledOnce(logger.warn);
    });
  }

  it("rejects credentials embedded in media URLs without logging the URL", async () => {
    await expect(fetcher.fetch("https://user:secret@example.com/media.png", {
      defaultMimeType: "image/png",
      maximumBytes: 1024,
      timeoutMs: 100,
    })).to.be.rejectedWith("Remote media could not be fetched");

    expect(JSON.stringify(logger.warn.firstCall.args)).not.to.include("secret");
    expect(JSON.stringify(logger.warn.firstCall.args)).not.to.include("example.com");
  });

  it("accepts global-unicast IPv4 and IPv6 addresses", () => {
    expect(() => assertPublicMediaAddress("8.8.8.8", 4)).not.to.throw();
    expect(() => assertPublicMediaAddress("2606:4700:4700::1111", 6)).not.to.throw();
  });

  it("rejects a DNS answer set when any address is private", async () => {
    const mixedFetcher = new SafeHttpRemoteMediaFetcher(logger, async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.8", family: 4 },
    ]);

    await expect(mixedFetcher.fetch("https://example.test/media.png", {
      defaultMimeType: "image/png",
      maximumBytes: 1024,
      timeoutMs: 100,
    })).to.be.rejectedWith("Remote media could not be fetched");
  });

  it("revalidates redirect targets before issuing the redirected request", async () => {
    const requestExecutor = sinon.stub<Parameters<RemoteMediaRequestExecutor>, ReturnType<RemoteMediaRequestExecutor>>();
    requestExecutor.resolves(fakeResponse(302, { location: "http://[::ffff:7f00:1]/private.png" }));
    const redirectFetcher = new SafeHttpRemoteMediaFetcher(
      logger,
      async () => [{ address: "8.8.8.8", family: 4 }],
      requestExecutor,
    );

    await expect(redirectFetcher.fetch("https://public.example/media.png", {
      defaultMimeType: "image/png",
      maximumBytes: 1024,
      timeoutMs: 100,
    })).to.be.rejectedWith("Remote media could not be fetched");

    sinon.assert.calledOnce(requestExecutor);
  });

  it("rejects carrier NAT, documentation, multicast, and reserved addresses", () => {
    for (const [address, family] of [
      ["100.64.0.1", 4],
      ["192.0.2.1", 4],
      ["224.0.0.1", 4],
      ["2001:db8::1", 6],
      ["ff02::1", 6],
      ["::", 6],
    ] as const) {
      expect(() => assertPublicMediaAddress(address, family)).to.throw("not public");
    }
  });
});

function fakeResponse(
  statusCode: number,
  headers: import("node:http").IncomingHttpHeaders,
): Awaited<ReturnType<RemoteMediaRequestExecutor>> {
  return {
    statusCode,
    headers,
    resume: sinon.stub(),
    [Symbol.asyncIterator]() {
      return {
        next: async () => ({ done: true, value: undefined }),
      };
    },
  };
}
