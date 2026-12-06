import assert from "node:assert/strict";
import test from "node:test";
import { SpeechClient } from "../src/clients/SpeechClient.js";
import type { Transport } from "../src/transport/index.js";

test("synthesis serializes explicit models, propagates cancellation, and preserves MIME and bytes", async () => {
  const signal = new AbortController().signal;
  for (const model of [
    undefined,
    "google/gemini-3.8-flash-lite-tts",
    "google/gemini-3.8-flash-tts",
  ]) {
    const client = new SpeechClient({
      request: async (path, init) => {
        assert.equal(path, "/audio/speech/tts/synthesize");
        assert.equal(init.signal, signal);
        assert.deepEqual(JSON.parse(init.body as string), {
          text: "Hello",
          voiceName: "Kore",
          platform: "google",
          instructions: "calm",
          ...(model && { model }),
        });
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: { "Content-Type": "audio/wav" },
        });
      },
    });
    const audio = await client.synthesizeSpeech("Hello", "Kore", "google", model, "calm", {
      signal,
    });
    assert.equal(audio.type, "audio/wav");
    assert.deepEqual(new Uint8Array(await audio.arrayBuffer()), new Uint8Array([1, 2, 3]));
  }
});

test("forwards cancellation and stable audio metadata for speech recognition", async () => {
  const abortController = new AbortController();
  let observedSignal: AbortSignal | null | undefined;
  let observedToken: string | undefined;
  let observedForm: FormData | undefined;
  const client = new SpeechClient({
    request: async (path, init, token) => {
      assert.equal(path, "/audio/speech/stt/recognize");
      assert.equal(init.method, "POST");
      observedSignal = init.signal;
      observedToken = token;
      observedForm = init.body as FormData;
      return Response.json({ text: "recognized" });
    },
  } satisfies Transport);

  const result = await client.recognizeSpeech(new Uint8Array([1, 2, 3]).buffer, undefined, {
    platform: "azure",
    model: "default",
    signal: abortController.signal,
    token: "access-token",
  });

  assert.deepEqual(result, { text: "recognized" });
  assert.equal(observedSignal, abortController.signal);
  assert.equal(observedToken, "access-token");
  assert.equal(observedForm?.get("platform"), "azure");
  assert.equal(observedForm?.get("model"), "default");
  const audio = observedForm?.get("audio") as File;
  assert.equal(audio.name, "audio.wav");
  assert.equal(audio.type, "audio/wav");
  assert.deepEqual(new Uint8Array(await audio.arrayBuffer()), new Uint8Array([1, 2, 3]));
});

test("discovers translation models and languages for the authenticated caller", async () => {
  const signal = new AbortController().signal;
  const capabilities = {
    providers: [{
      id: "google",
      configured: true,
      models: [{ id: "gemini-4-live-translate", label: "Gemini 4 Live Translate" }],
      targetLanguages: [{ code: "pt-BR", label: "Portuguese (Brazil)" }],
      supportsNoiseReduction: false,
    }],
  };
  const client = new SpeechClient({
    request: async (path, init, token) => {
      assert.equal(path, "/audio/speech/translation/capabilities");
      assert.equal(init.method, "GET");
      assert.equal(init.signal, signal);
      assert.equal(token, "test-token");
      return Response.json(capabilities);
    },
  });
  assert.deepEqual(await client.translationCapabilities({ signal, token: "test-token" }), capabilities);
});

test("discovers capabilities and preserves structured language output", async () => {
  const providers = [
    {
      id: "minimax",
      configured: true,
      access: "unverified",
      models: [
        {
          id: "minimax/asr-1.0",
          providerModel: "asr-1.0",
          displayName: "MiniMax ASR 1.0",
          modes: ["file", "file-stream"],
          settings: ["diarization", "timestamps"],
          formats: ["wav"],
          annotationsRequireCompletedFile: true,
        },
      ],
    },
  ];
  const client = new SpeechClient({
    request: async (path) =>
      Response.json(
        path.endsWith("capabilities")
          ? { providers, defaults: {}, limits: {} }
          : { text: "bonjour", languages: [{ code: "fr" }] },
      ),
  });
  assert.deepEqual((await client.transcriptionCapabilities()).providers, providers);
  assert.deepEqual(await client.recognizeSpeech(new Uint8Array([0, 0]).buffer), {
    text: "bonjour",
    languages: [{ code: "fr" }],
  });
});

test("forwards Google modes and annotations without losing structured results", async () => {
  const result = {
    text: "Hello",
    words: [{ text: "Hello", speaker: "speaker_1", startSeconds: 0.1, endSeconds: 0.4 }],
  };
  const client = new SpeechClient({
    request: async (_path, init) => {
      const form = init.body as FormData;
      assert.equal(form.get("model"), "google/gemini-3.5-transcribe");
      assert.equal(form.get("mode"), "verbatim");
      assert.equal(form.get("diarization"), "true");
      assert.equal(form.get("timestamps"), "true");
      assert.equal(form.get("languages"), '["en-US"]');
      return Response.json(result);
    },
  });
  assert.deepEqual(
    await client.recognizeSpeech(undefined, new File(["audio"], "test.wav"), {
      model: "google/gemini-3.5-transcribe",
      mode: "verbatim",
      diarization: true,
      timestamps: true,
      languages: ["en-US"],
    }),
    result,
  );
});

test("streams normalized transcripts and encodes contextual arrays as multipart JSON", async () => {
  const client = new SpeechClient({
    request: async (_path, init) => {
      const form = init.body as FormData;
      assert.equal(form.get("stream"), "true");
      assert.equal(form.get("languages"), '["en","fr"]');
      assert.equal(form.get("keywords"), '["GAIA"]');
      return new Response(
        'event: transcript.delta\ndata: {"type":"transcript.delta","delta":"hel"}\n\nevent: transcript.completed\ndata: {"type":"transcript.completed","result":{"text":"hello"}}\n\n',
      );
    },
  });
  const events = [];
  for await (const event of client.streamTranscription(new File(["audio"], "audio.wav"), {
    languages: ["en", "fr"],
    keywords: ["GAIA"],
  }))
    events.push(event);
  assert.deepEqual(events, [
    { type: "transcript.delta", delta: "hel" },
    { type: "transcript.completed", result: { text: "hello" } },
  ]);
});

test("preserves replacement snapshots and turn annotations from Meta", async () => {
  const result = {
    text: "Hello",
    segments: [{ id: "turn-1", text: "Hello", speaker: "A", startSeconds: 0, endSeconds: 1 }],
  };
  const client = new SpeechClient({
    request: async () =>
      new Response(
        "data: " +
          JSON.stringify({ type: "transcript.snapshot", result }) +
          "\n\n" +
          "data: " +
          JSON.stringify({ type: "transcript.completed", result }) +
          "\n\n",
      ),
  });
  const events = [];
  for await (const event of client.streamTranscription(new File(["audio"], "test.wav"), {
    model: "meta/muse-voice-transcribe-1.0",
    timestamps: true,
  }))
    events.push(event);
  assert.deepEqual(events, [
    { type: "transcript.snapshot", result },
    { type: "transcript.completed", result },
  ]);
});

for (const [name, body] of [
  ["failure", 'data: {"type":"transcript.failure","message":"Provider unavailable"}\n\n'],
  ["incomplete", 'data: {"type":"transcript.delta","delta":"partial"}\n\n'],
]) {
  test(`rejects ${name} transcription streams`, async () => {
    const client = new SpeechClient({ request: async () => new Response(body) });
    await assert.rejects(async () => {
      for await (const _event of client.streamTranscription(new File(["audio"], "audio.wav"))) {
        /* consume */
      }
    });
  });
}
