import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { resolveUserEventsDeliveryMode } from '../../../../shared/runtime/user-events/resolveUserEventsDeliveryMode.js';

describe("resolveUserEventsDeliveryMode", () => {
  for (const mode of ["direct", "durable"] as const) {
    it(`honors explicit ${mode} delivery`, () => {
      const configService = sinon.createStubInstance(ConfigService);
      configService.getOptionalString
        .withArgs("userEvents.deliveryMode")
        .returns(mode);

      expect(resolveUserEventsDeliveryMode(configService)).to.equal(mode);
    });
  }

  it("selects durable delivery automatically only when Redis is enabled", () => {
    const configService = sinon.createStubInstance(ConfigService);
    configService.getOptionalString
      .withArgs("userEvents.deliveryMode")
      .returns("auto");
    configService.getBoolean.withArgs("cache.redis.enabled").returns(false);

    expect(resolveUserEventsDeliveryMode(configService)).to.equal("direct");

    configService.getBoolean.withArgs("cache.redis.enabled").returns(true);
    expect(resolveUserEventsDeliveryMode(configService)).to.equal("durable");
  });
});
