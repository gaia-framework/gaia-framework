import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";

describe("Sinon sandbox call-order compatibility", () => {
  for (const scope of ["default", "explicit"] as const) {
    it(`shares call ordering between class and function stubs in the ${scope} sandbox`, () => {
      const sandbox = scope === "default" ? sinon : sinon.createSandbox();

      try {
        const config = sandbox.createStubInstance(ConfigService);
        const dispatch = sandbox.stub();
        config.getString("cache.redis.url");
        config.getBoolean("cache.redis.enabled");
        dispatch();

        sinon.assert.callOrder(config.getString, config.getBoolean, dispatch);
        expect(() => sinon.assert.callOrder(dispatch, config.getString)).to.throw(Error, 'expected');
      } finally {
        sandbox.restore();
      }
    });
  }
});
