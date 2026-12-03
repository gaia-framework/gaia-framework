import OpenAI from "openai";
import { expect } from "chai";
import { ChatCompletionRequest } from "./ChatCompletionRequest.js";
import { GaiaChatCompletionProviderMessage } from "./GaiaChatCompletionMessageCodec.js";

describe("ChatCompletionRequest provider typing", () => {
  it("keeps incompatible provider message arrays out of a request", () => {
    type OpenAIMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;
    const request = null as unknown as ChatCompletionRequest<OpenAIMessage>;
    const gaiaMessages = null as unknown as readonly GaiaChatCompletionProviderMessage[];

    const assertProviderMessageIsolation = () => {
      // @ts-expect-error GAIA model messages require an explicit provider codec first.
      void request(gaiaMessages, "model");
    };

    void assertProviderMessageIsolation;
    expect(request).to.be.null;
  });
});
