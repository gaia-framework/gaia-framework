import { expect } from "chai";
import sinon from "sinon";
import { WinstonLoggerService } from "../../../../../services/logging/WinstonLoggerService.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { OpenAIRealtimeTranslationEventHandlerMap } from "./OpenAIRealtimeTranslationEventHandlerMap.js";
import { OpenAIRealtimeTranslationEventHandlerRegistry } from "./OpenAIRealtimeTranslationEventHandlerRegistry.js";
import { OpenAIRealtimeTranslationServerEvent } from "./OpenAIRealtimeTranslationTypes.js";
import { WebSocketErrorPayload, WebSocketResponsePayload } from "../../../../../../../shared/types/WebSocketEventPayload.js";

describe("OpenAIRealtimeTranslationEventHandlerRegistry", () => {
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let dispatcher: EventDispatcher<OpenAIRealtimeTranslationEventHandlerMap, OpenAIRealtimeTranslationServerEvent>;
  let responses: WebSocketResponsePayload[];
  let errors: WebSocketErrorPayload[];

  beforeEach(() => {
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    dispatcher = new EventDispatcher<OpenAIRealtimeTranslationEventHandlerMap, OpenAIRealtimeTranslationServerEvent>(
      loggerService,
      event => event.type ?? ''
    );
    responses = [];
    errors = [];

    const registry = new OpenAIRealtimeTranslationEventHandlerRegistry(
      dispatcher,
      loggerService,
      payload => responses.push(payload),
      payload => errors.push(payload),
    );
    registry.register();
  });

  it("normalizes input transcript deltas", async () => {
    await dispatcher.dispatch({
      type: "session.input_transcript.delta",
      delta: "hello",
    }, "conn-1");

    expect(responses).to.deep.equal([{
      connectionId: "conn-1",
      data: {
        type: "realtime.translation.input_transcript.delta",
        providerEventType: "session.input_transcript.delta",
        delta: "hello",
      },
    }]);
  });

  it("normalizes output transcript and audio deltas", async () => {
    await dispatcher.dispatch({
      type: "session.output_transcript.delta",
      delta: "hola",
    }, "conn-1");
    await dispatcher.dispatch({
      type: "session.output_audio.delta",
      delta: "base64-audio",
    }, "conn-1");

    expect(responses.map(payload => payload.data.type)).to.deep.equal([
      "realtime.translation.output_transcript.delta",
      "realtime.translation.output_audio.delta",
    ]);
    expect(responses.map(payload => payload.data.providerEventType)).to.deep.equal([
      "session.output_transcript.delta",
      "session.output_audio.delta",
    ]);
  });

  it("normalizes transcript completion events", async () => {
    await dispatcher.dispatch({
      type: "session.input_transcript.done",
      transcript: "hello there",
    }, "conn-1");
    await dispatcher.dispatch({
      type: "session.output_transcript.done",
      transcript: "hola",
    }, "conn-1");

    expect(responses.map(payload => payload.data.type)).to.deep.equal([
      "realtime.translation.input_transcript.done",
      "realtime.translation.output_transcript.done",
    ]);
    expect(responses.map(payload => payload.data.providerEventType)).to.deep.equal([
      "session.input_transcript.done",
      "session.output_transcript.done",
    ]);
  });

  it("forwards unhandled provider events for diagnostics", async () => {
    await dispatcher.dispatch({
      type: "session.some_new_translation_event",
      value: "diagnostic",
    }, "conn-1");

    expect(responses).to.deep.equal([{
      connectionId: "conn-1",
      data: {
        type: "realtime.translation.unhandled_provider_event",
        providerEventType: "session.some_new_translation_event",
        value: "diagnostic",
      },
    }]);
  });

  it("forwards session lifecycle events without normalization", async () => {
    await dispatcher.dispatch({
      type: "session.updated",
      session: { id: "sess-1" },
    }, "conn-1");

    expect(responses).to.deep.equal([{
      connectionId: "conn-1",
      data: {
        type: "session.updated",
        session: { id: "sess-1" },
      },
    }]);
  });

  it("emits errors through the translation provider error channel", async () => {
    const error = { message: "translation failed" };

    await dispatcher.dispatch({
      type: "error",
      error,
    }, "conn-1");

    expect(errors).to.deep.equal([{
      connectionId: "conn-1",
      error,
    }]);
    sinon.assert.calledOnceWithExactly(loggerService.error, "OpenAI realtime translation error");
  });
});
