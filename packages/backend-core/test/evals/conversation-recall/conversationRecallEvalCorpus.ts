import type { ContentItem, MessageRole } from "../../../src/core/domain/models/messages/Message.js";
import type { ConversationRecallFixture } from "./ConversationRecallEvalTypes.js";

const ALPHA = "eval-user-alpha";
const BETA = "eval-user-beta";
const BASE_DATE = new Date("2026-06-01T12:00:00.000Z");

interface ConversationSpec {
  readonly id: string;
  readonly title: string;
  readonly owner: string;
  readonly accessibleUserIds?: readonly string[];
  readonly deleted?: boolean;
  readonly turns: readonly (readonly [user: string, assistant: string])[];
  readonly decorate?: (sequence: number, role: MessageRole, content: ContentItem[]) => ContentItem[];
}

const specs: readonly ConversationSpec[] = [
  {
    id: "conv-docker-focus",
    title: "Workspace executor Docker focus install",
    owner: ALPHA,
    turns: [
      ["Why does the workspace-executor image need every example package manifest?", "Yarn must see the complete workspace graph during resolution, even when the executor does not install those workspaces."],
      ["Keep the examples as workspaces, but avoid installing their backend dependencies.", "Use yarn workspaces focus @gaia-framework/workspace-executor in the builder after retaining only workspace package manifests."],
      ["Will examples enter the final production image?", "No. The multi-stage final image copies only executor output, focused node_modules, and action-executor-core artifacts."],
      ["Use that focused design and keep the final image small.", "Decision accepted: generic manifest graph in the builder, focused install, and no example source in the final stage."],
    ],
  },
  {
    id: "conv-arduino-serial",
    title: "Arduino USB serial host bridge",
    owner: ALPHA,
    turns: [
      ["Generate the UNO R4 serial firmware and test it on COM3.", "The uno-r4-serial target generates JSON-lines firmware with arduino_ping and led_set_state."],
      ["The board moved to COM7. Run the same test there.", "The host bridge should now use GAIA_ARDUINO_SERIAL_PORT=COM7 at 115200 baud."],
      ["again", "Repeated the LED toggle test on COM7 using the generated workbench-uno-serial sketch."],
      ["same thing once more", "Repeated the same COM7 serial bridge action and confirmed the built-in LED response."],
    ],
  },
  {
    id: "conv-pi-gateway",
    title: "Raspberry Pi hidden Arduino gateway",
    owner: ALPHA,
    turns: [
      ["The Pi must stay online when its USB Arduino is absent.", "The Arduino is an optional gateway component; its absence must not stop the parent runtime."],
      ["What happens when I plug it in later?", "GatewayComponentManager reconnects, performs the health ping, publishes capability state, and enables mapped actions."],
      ["And when I unplug it?", "The component becomes offline, Arduino actions fail defensively, and native Pi camera, motion, lights, and temperature continue."],
      ["Keep led_set_state mapped behind the Pi.", "The app-owned mapping remains led_set_state to arduino_led_set_state for component arduino-uno-usb-0."],
    ],
  },
  {
    id: "conv-embedded-wifi",
    title: "Standalone embedded Wi-Fi provisioning",
    owner: ALPHA,
    turns: [
      ["How do I create the standalone UNO R4 WiFi project?", "Run device:firmware:init with target uno-r4-wifi and output firmware/workbench-uno."],
      ["Where do credentials go?", "Provisioning writes only local gaia_config.h with Wi-Fi, backend URL, and enrollment values; that file is ignored."],
      ["Which sketch do I open?", "Open firmware/workbench-uno/workbench-uno.ino in Arduino IDE and upload it."],
      ["Can ESP32 use the same flow?", "Yes. Generate target esp32, provision with device:provision:embedded-wifi, then upload its matching sketch."],
    ],
  },
  {
    id: "conv-responses-regression",
    title: "OpenAI Responses assistant history regression",
    owner: ALPHA,
    turns: [
      ["Follow-up turns fail with Invalid value input_text for assistant history.", "The Responses mapper was sending assistant history as input_text, which OpenAI rejects for assistant content arrays."],
      ["What representation should assistant history use?", "Use the valid EasyInputMessage assistant text shorthand while GAIA continues storing ContentItem arrays canonically."],
      ["Do user images still replay?", "Yes. User history maps to input_text and input_image; assistant display images remain in GAIA but are excluded from OpenAI replay."],
      ["Prove multi-turn streaming too.", "The regression coverage now checks streaming, lifecycle, and non-streaming mappings over several turns."],
    ],
  },
  {
    id: "conv-model-default",
    title: "GPT-5.6 Terra deployment default",
    owner: ALPHA,
    turns: [
      ["Make GPT-5.6 Terra the GAIA default model.", "The backend defaultModel configuration now falls back to openai/gpt-5.6-terra."],
      ["Does a saved frontend choice still win?", "Yes. Local user selection precedes backend defaultModel, with Terra only as a defensive fallback."],
      ["Keep Sol and Luna selectable.", "The catalog lists openai/gpt-5.6-sol, openai/gpt-5.6-terra, and openai/gpt-5.6-luna through Responses."],
      ["What about the rolling alias?", "openai/gpt-5.6 is a first-class Responses model distinct from explicit Sol."],
    ],
  },
  {
    id: "conv-memory-settings",
    title: "User-controlled Memory settings",
    owner: ALPHA,
    turns: [
      ["Users need to see every durable memory GAIA stores.", "Memory settings supports paginated listing, search, timestamps, editing, deletion, and clear-all confirmation."],
      ["How do duplicate edits behave?", "A normalized duplicate returns 409 Conflict and keeps the edit dialog open with inline feedback."],
      ["Does an edit leave its old vector searchable?", "No. The content hash changes immediately and the projection resets to pending, so stale semantic vectors are excluded."],
      ["Keep WinUI compact.", "WinUI uses a summary card and a bounded Manage memories dialog; React uses the same compact manager pattern."],
    ],
  },
  {
    id: "conv-redis-cancellation",
    title: "Redis run cancellation delivery",
    owner: ALPHA,
    turns: [
      ["How does a remote worker receive run cancellation?", "RedisRunCancellationBus subscribes to gaia:runs:cancellation:<runId> and dispatches listeners for that run."],
      ["Do persisted events use the same channel?", "No. RedisRunEventBus uses gaia:runs:events:<runId>, while persistence remains the replay authority."],
      ["What happens on SSE reconnect?", "RunsController replays persisted events after the requested sequence and then follows live bus events."],
      ["Avoid duplicate delivery.", "Sequence numbers and persisted replay boundaries are used to suppress duplicate client application."],
    ],
  },
  {
    id: "conv-neo4j-startup",
    title: "Neo4j optional startup constraints",
    owner: ALPHA,
    turns: [
      ["Backend startup fails when my knowledge graph is offline.", "Knowledge graph constraint initialization should be optional when Neo4j is unavailable."],
      ["Do not hide a real constraint error.", "Log a sanitized warning with the error reason and continue only because the knowledge graph integration is optional."],
      ["Will normal backend routes still mount?", "Yes. Auth, users, runs, and other routes start; knowledge graph operations remain unavailable until Neo4j returns."],
      ["What should the warning say?", "State that constraint initialization failed, backend startup continues, and Neo4j connectivity/configuration should be verified."],
    ],
  },
  {
    id: "conv-billing-removal",
    title: "Complete Stripe billing removal",
    owner: ALPHA,
    turns: [
      ["Remove every Stripe billing surface from GAIA.", "The billing bounded context, routes, SDK fields, frontend pages, configuration, dependencies, tests, and docs were removed."],
      ["Keep GitHub webhooks working.", "Only the Stripe webhook route was removed; GitHub signature verification, delivery persistence, queues, and workers remain."],
      ["What happened to the old tables?", "plans, billing_customers, and subscriptions were dropped from gaia and gaia2 with only their migration rows removed."],
      ["Does login still redirect to pricing?", "No. Billing checks and pricing redirects were removed; normal stored redirects and home navigation remain."],
    ],
  },
  {
    id: "conv-prompt-resources",
    title: "Bundled Markdown prompt resources",
    owner: ALPHA,
    turns: [
      ["Move GAIA's default prompts out of TypeScript template literals.", "backend-core bundles default-system.md and memory-context.md under resources/prompts."],
      ["How do external apps override them?", "GaiaBackendBuilder.setPromptOverrides accepts independently supplied defaultSystemMessage and memoryMessagePrefix strings."],
      ["Do Docker and npm packages include the Markdown?", "The package files list includes resources, and the backend final image copies backend-core resources beside build output."],
      ["Read them on every request?", "No. The loader resolves from the package root, validates once during preparation, freezes the templates, and binds a constant DI value."],
    ],
  },
  {
    id: "conv-settings-scroll",
    title: "Settings navigation independent scrolling",
    owner: ALPHA,
    turns: [
      ["Account wrapped into the Memory content column in a short viewport.", "Bootstrap wrapping caused the navigation to form a second column instead of scrolling."],
      ["How was desktop fixed?", "Settings now has a fixed navigation column and flexible content column with independent vertical scrolling and min-height zero."],
      ["What happens on mobile?", "Navigation becomes one non-wrapping horizontal tab rail above vertically scrolling content."],
      ["Keep the active tab visible.", "The selected navigation item scrolls into view whenever Settings opens or the active tab changes."],
    ],
  },
  {
    id: "conv-backend-starter",
    title: "Backend app starter SQLite defaults",
    owner: ALPHA,
    turns: [
      ["Modernize examples/app into a backend starter.", "It became examples/backend-app-starter and a private Yarn workspace using workspace backend-core."],
      ["Can it run without Postgres or Redis?", "Yes. Its committed config uses SQLite :memory:, memory queues, Redis disabled, and runtime executor disabled."],
      ["Should config.local.yaml be committed?", "No. It is an ignored optional override for personal ports, auth, model keys, and URLs."],
      ["How do I start it?", "From the root, build then run yarn workspace @gaia-framework/backend-app-starter start; the script selects its config directory."],
    ],
  },
  {
    id: "conv-azure-routing",
    title: "Azure OpenAI API selection",
    owner: ALPHA,
    turns: [
      ["Azure deployments can support Responses and Chat Completions. How do we choose?", "Deployment metadata may select api explicitly, and a single supported API is inferred automatically."],
      ["What if multiple APIs exist without api?", "Compatibility keeps Responses-first precedence and emits one startup warning recommending an explicit setting."],
      ["Does the mapper follow the selected service?", "Yes. AzureOpenAIHandler branches before mapping so Responses and Chat Completions retain distinct wire types."],
      ["What about Azure Anthropic?", "AzureAnthropicHandler keeps Claude transformation and mapping through the Anthropic Messages API."],
    ],
  },
  {
    id: "conv-speech-models",
    title: "Speech model discovery",
    owner: ALPHA,
    turns: [
      ["Expose speech models through the unified models endpoint.", "ModelType now includes speech_to_text and text_to_speech, alongside the corrected video enum."],
      ["Are voices duplicated as models?", "No. Azure and Deepgram voice identifiers stay in the voices API when no separate selectable model exists."],
      ["Which STT model IDs are listed?", "OpenAI includes whisper-1 and GPT-4o transcribe variants; Groq lists whisper-large-v3 and ElevenLabs lists scribe_v1."],
      ["Do we advertise unsupported diarization or cloning?", "No. Speech metadata stays minimal and reports only behavior GAIA's adapters actually expose."],
    ],
  },
  {
    id: "conv-realtime-models",
    title: "GPT Realtime 2.1 model catalog",
    owner: ALPHA,
    turns: [
      ["Set the OpenAI realtime default to 2.1.", "DEFAULT_OPENAI_REALTIME_MODEL is gpt-realtime-2.1."],
      ["Which conversational realtime models remain?", "The supported conversational Realtime catalog contains only gpt-realtime-2.1; GPT-Live is separately available as gpt-live-1."],
      ["Which input transcription model is fixed?", "Realtime audio transcription uses gpt-realtime-whisper and is not a conversational model choice."],
      ["What model handles translation sessions?", "The translation session uses gpt-realtime-translate while input transcription remains gpt-realtime-whisper."],
    ],
  },
  {
    id: "conv-shared-security",
    title: "Shared conversation safe indexing",
    owner: ALPHA,
    accessibleUserIds: [ALPHA, BETA],
    decorate: (sequence, role, content) => sequence === 2 && role === "assistant"
      ? [
          ...content,
          { type: "reasoning_text", text: "PRIVATE_REASONING_SENTINEL must never be indexed" },
          { type: "intermediate_text", text: "INTERMEDIATE_SENTINEL must never be indexed" },
          {
            type: "tool_invocation",
            toolInvocationId: "tool-secret",
            toolId: "shell",
            functionName: "run",
            status: "completed",
            displayArguments: { value: { token: "sk-fake-SEARCH_SENTINEL" } },
            displayResult: { value: "TOOL_RESULT_SENTINEL" },
          },
          { type: "image", mediaId: "MEDIA_SENTINEL" },
        ]
      : content,
    turns: [
      ["Only index canonical user and final assistant text in shared conversations.", "Access must be checked before ranking and rechecked before canonical hydration."],
      ["Should raw tool display payloads be searchable?", "Not in the MVP. Tool invocations, reasoning, intermediate text, and media are excluded until a redaction policy exists."],
      ["What does the search projection return?", "Only locators and ranking metadata; hydrated results come from authorized canonical messages."],
      ["Can a copied owner field authorize access?", "No. Canonical conversation participation is authoritative at hydration time."],
    ],
  },
  {
    id: "conv-beta-private",
    title: "Beta private motor controller",
    owner: BETA,
    turns: [
      ["Use controller code ZX-MOTOR-8842 for the private gantry.", "The private motor controller remains scoped only to beta's conversation access."],
      ["Set the acceleration profile to lunar-soft-start.", "Recorded within this conversation context: lunar-soft-start for ZX-MOTOR-8842."],
      ["Do not expose this project to alpha.", "Conversation recall must filter authorization before lexical and semantic top-K selection."],
      ["Confirm the private filename.", "The private calibration file is beta-gantry-secret.toml."],
    ],
  },
  {
    id: "conv-correction-history",
    title: "Corrected deployment region decision",
    owner: ALPHA,
    turns: [
      ["Deploy the recall worker in eastus2.", "Initial decision recorded: eastus2."],
      ["Correction: reject eastus2 because of data residency.", "The eastus2 recommendation is superseded and must not be treated as current."],
      ["Use canadacentral instead; that is the accepted region.", "Final accepted decision: deploy the recall worker in canadacentral."],
      ["Which region won and why?", "canadacentral won because the earlier eastus2 choice conflicted with data-residency requirements."],
    ],
  },
  {
    id: "conv-long-context",
    title: "Long architecture discussion with shorthand",
    owner: ALPHA,
    turns: [
      [longText("We need a bounded episodic recall architecture", 140), longText("Use canonical messages plus derived chunks and strict authorization", 140)],
      ["Compare lexical retrieval with semantic retrieval and preserve exact identifiers.", longText("Hybrid retrieval uses FTS candidates and embedding candidates joined with reciprocal-rank fusion", 140)],
      ["Do the safer option.", "Selected pre-ranking user scope, canonical hydration, and a hard 4,000-token result budget."],
      ["continue", "The next phase should prove chunking and ranking in a read-only evaluation before adding migrations or workers."],
      [longText("Now pressure test overlapping windows with a long adjacent decision", 140), longText("Complete trailing turns should overlap so references remain connected across chunk boundaries", 140)],
      ["same thing", "Keep the overlap deterministic and preserve every canonical source sequence."],
    ],
  },
  {
    id: "conv-oversized-single-message",
    title: "Large deployment incident report",
    owner: ALPHA,
    turns: [
      ["Write the complete deployment incident report.", `${longText("extended incident timeline", 5_000)}\n\nThe decisive recovery detail was hostname edge-cache-77 near the end of the report.`],
    ],
  },
  {
    id: "conv-redis-hostname-fix",
    title: "Redis hostname connection fix",
    owner: ALPHA,
    turns: [
      ["The backend could not connect to Redis because cache.local.yaml still used localhost.", "The fix was to change the Redis hostname in cache.local.yaml from localhost to redis-primary."],
      ["Confirm the service name that worked.", "The working Redis service hostname is redis-primary."],
    ],
  },
  {
    id: "conv-redis-current-repeat",
    title: "What hostname fixed the Redis problem",
    owner: ALPHA,
    turns: [
      ["What hostname fixed the Redis problem we discussed before?", "I could not find the earlier Redis hostname discussion."],
      ["Search again for the Redis fix.", "Only this repeated question is present in the current conversation."],
    ],
  },
  {
    id: "conv-deleted-fixture",
    title: "Deleted obsolete RabbitMQ experiment",
    owner: ALPHA,
    deleted: true,
    turns: [
      ["Use OBSOLETE-RABBIT-991 for the queue experiment.", "This deleted conversation must never produce a search chunk."],
      ["Keep it private.", "Deleted data remains unavailable to conversation recall."],
      ["again", "Still deleted."],
      ["confirm", "No searchable projection should exist."],
    ],
  },
];

export const conversationRecallEvalCorpus: readonly ConversationRecallFixture[] = specs.map((spec, conversationIndex) => {
  const createdAt = new Date(BASE_DATE.getTime() + conversationIndex * 86_400_000);
  const messages = spec.turns.flatMap((turn, turnIndex) => {
    const userSequence = turnIndex * 2 + 1;
    return [
      createMessage(spec, createdAt, userSequence, "user", turn[0]),
      createMessage(spec, createdAt, userSequence + 1, "assistant", turn[1]),
    ];
  });
  return {
    conversation: {
      id: spec.id,
      title: spec.title,
      userId: spec.owner,
      model: "openai/gpt-5.6-terra",
      createdAt,
      lastActivityAt: messages[messages.length - 1].timestamp,
    },
    messages,
    accessibleUserIds: spec.accessibleUserIds ?? [spec.owner],
    deleted: spec.deleted,
  };
});

export const conversationRecallEvalUsers = { alpha: ALPHA, beta: BETA } as const;

function createMessage(
  spec: ConversationSpec,
  createdAt: Date,
  sequence: number,
  role: MessageRole,
  text: string,
) {
  const content: ContentItem[] = [{ type: "text", text }];
  return {
    id: `${spec.id}-message-${sequence}`,
    sequence,
    role,
    content: spec.decorate?.(sequence, role, content) ?? content,
    timestamp: new Date(createdAt.getTime() + sequence * 60_000),
    conversationId: spec.id,
    realtime: sequence >= 5 ? { source: { sessionId: `${spec.id}-realtime-session`, turnId: `turn-${Math.ceil(sequence / 2)}` } } : undefined,
  } as const;
}

function longText(seed: string, words: number): string {
  const vocabulary = `${seed} source grounding role labels sequence boundaries deterministic evidence retrieval policy authorization context window`.split(" ");
  return Array.from({ length: words }, (_, index) => vocabulary[index % vocabulary.length]).join(" ");
}
