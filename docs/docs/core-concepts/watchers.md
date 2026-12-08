# Watchers

A watcher remembers a standing instruction and checks for evidence that deserves the owner's attention. Ask GAIA, “Check Buffalo every five minutes and tell me once it’s below 50°F.” GAIA can select the available weather function, bind Buffalo and Fahrenheit, take the first reading, and send one notification when the condition holds.

## Choosing what should run

| Request | What GAIA uses | What happens on a quiet day |
| --- | --- | --- |
| Brief me about today's calendar at 8 a.m. | Scheduled task | A briefing arrives at 8 a.m. |
| Tell me once when Buffalo is below 50°F | Tool watcher with a five-minute interval | The watcher waits for a qualifying reading. |
| Every evening tell me if this playlist has new songs I would like | Tool watcher with a daily schedule and a checkpoint | No message when there are no relevant additions. |
| When the Pi detects motion, take a picture | Connected Device Rule if the device advertises the event and action | The device rule waits for motion. |
| Tell me if the workbench sensor's temperature starts behaving unusually | Device-event watcher with a window of readings | GAIA evaluates the readings and stays quiet when appropriate. |

## Creating a watcher

In a browser chat without an Assistant, open **Settings → Tools** and enable `create_watcher` and the source function you want GAIA to use, such as `get_playlist_items`. To ask about a watcher later, enable `get_watcher` and `list_watcher_checks`. Enable `list_watchers` to find it by name. Chats with an Assistant use the functions configured on that Assistant.

GAIA chooses from the functions and connected devices available in the current context. You can also name the specific function or device. For a tool observation, GAIA saves the exact function, prepared arguments, owner and context. Each check verifies the bound function and current access. A source requiring interactive approval or a durable Run needs attention. Additional authorized lookups and follow-up actions use the ordinary approval-aware Run flow. A follow-up inherits the owner, project and selected action functions. The observation’s pinned arguments apply to its source read. A recipient or repository selected by a later action is governed by that action’s authorization and approval policy. Configure approval on consequential actions that require review of the destination.

For example, GAIA can submit this `create_watcher` call for Buffalo. Weather's handler already returns JSON text with a string temperature and a unit. The worker decodes the JSON, validates the unit and compares the numeric reading. Nothing additional is required on WeatherTool.

```json
{
  "name": "Buffalo below 50°F",
  "instruction": "Tell me once when the temperature in Buffalo is below 50°F.",
  "observe": {
    "kind": "tool",
    "function": "get_current_weather",
    "arguments": { "location": "Buffalo, NY", "unit": "fahrenheit" }
  },
  "schedule": { "intervalSeconds": 300 },
  "firstCheck": "evaluate",
  "comparison": { "field": "temperature", "operator": "below", "value": 50, "unit": "fahrenheit" },
  "repeat": "once",
  "onMatch": "notify"
}
```

Use `intervalSeconds: 7200` for two hours. A calendar schedule accepts a six-field cron expression with an IANA time zone. For example, `{"recurrenceRule":"0 0 18 * * *","timezone":"America/New_York"}` means 6 p.m. New York time.

A daily 1:30 a.m. New York watcher runs once when that hour repeats in the fall, even if its worker resumes during the second hour. A daily 2:30 a.m. watcher runs at 3:30 a.m. when the spring change skips its usual time, then returns to 2:30 a.m. the next day.

`firstCheck: "evaluate"` lets the first observation qualify immediately. `firstCheck: "baseline"` records the starting state quietly. For repeated threshold crossings, use `repeat: "ongoing"` and `matchBehavior: "transition"`. Readings of 55, 48, 46, 52 and 49°F produce two alerts, for 48 and 49. For the question “is it below 50 right now?”, use `condition`. Use `new_match` for newly present items. An ongoing watcher can set `cooldownSeconds` to space out alerts while continuing to collect evidence.

Supply `comparison` when a single comparison completely answers the user's question. For “tell me if the weather looks unusual for my hike,” omit it so the model makes the decision.

### Playlists and model evaluation

For “tell me about new songs by artists I like,” select `get_playlist_items`, set `arguments.playlistId`, and use `matchBehavior: "new_match"`. GAIA binds the user's Spotify account and reads through the final page. Day one establishes the baseline. If day two has two new tracks, GAIA can pass those tracks and the standing instruction to the model along with authorized memory. The model can decide that only one matches the user's preferences. Reordering the same track IDs stays quiet. Items added and removed between checks are outside the observed snapshots.

Connect Spotify in **Integrations** under the GAIA account that will own the watcher. GAIA selects the only connected account, or the designated primary when there are several. If several accounts have no primary, choose one explicitly. The watcher keeps that account ID for future reads. For a multi-page playlist GAIA verifies that its Spotify snapshot ID stayed consistent while reading. A failed page or changed snapshot leaves the previous checkpoint in place for retry.

To try it from chat, give GAIA the playlist link and ask “Watch this playlist every minute. Tell me the titles and artists of new songs.” Wait for **Starting observation saved** in the watcher's check history before adding a track. The bell alert opens the check that produced it. An empty playlist is a valid starting observation. A song removed between two checks and added back before either check observes its absence stays quiet. If a check observes its absence, a later re-addition qualifies again.

The comparison of stable IDs is private to the evaluator. Applications can return other shapes and let the model interpret the previous and current evidence. For additional context the creator can bind `lookupTools` by function name. A matching watcher can use `onMatch: "run"` with a specific set of `actionTools`. Tool-assisted or follow-up Runs require an owned conversation. Chat supplies that conversation, and HTTP clients can pass `conversationId` on creation.

### GitHub pull requests

Connect a GitHub account with read access to the repository. Ask GAIA, “Watch open pull requests in my-org/my-repo every five minutes. Tell me about new ones, including their numbers and titles.” GAIA can choose `get_repo_pull_requests` with `owner`, `repo` and `state: "open"`, start from a quiet baseline, and compare stable GitHub pull request IDs across all pages. Editing a title keeps the same ID. Closing a PR removes it from the open list. Both changes stay quiet for this instruction.

For “tell me once when PR #12 closes,” GAIA can instead select `get_pull_request` for that number and compare its `state` to `"closed"`. The owner can see the matching check and its delivery in Watchers.

A settled check can also start a published workflow. The [pull request review example](./workflows.md#review-a-github-pull-request) shows how to start one execution per new PR and pass its repository, number and observed commit to the workflow.

### Pi events and polling

Ask GAIA, “Tell me once when my workbench Pi publishes its next temperature reading.” With `connected_device_list_devices` and `create_watcher` available in chat, GAIA can discover the Pi and create the watcher. The Raspberry Pi runtime advertises **Temperature reading (stream key: bench)**. That descriptor supplies the stream key even when the Pi-specific read tool is absent. A bench observation looks like this.

```json
{
  "kind": "device_event",
  "deviceId": "<owned Pi ID>",
  "eventType": "sensor.temperature.reading",
  "streamKey": "bench"
}
```

An event without a schedule wakes its watcher on each admitted matching event. Adding an interval groups readings into windows. GAIA checks the advertised event, scopes it to the selected device and stream, and deduplicates the device event ID. Events that arrive after a window closes cannot change its decision. An empty or incomplete window produces insufficient evidence. A window can contain up to 512 readings. When a burst exceeds that limit, history records the whole window as a gap and the next complete window uses the last good checkpoint. If a matching event has already expired at intake, the watcher records its identity and expiry without copying its payload. Its history shows an observation gap, including for an event-only watcher. This also covers a reading that reaches the device endpoint after its advertised delivery lifetime. The device receives its normal expired acknowledgement. Replaying the same source event does not create a second gap. A reading the device never sends cannot appear in event-only history. The last complete checkpoint survives, and the gap triggers neither a model evaluation nor a notification.

For an ambient reading, use the registered `sensor_read_temperature` function with explicit `deviceId` and `sensorId: "ambient"` and a polling interval. The Pi's periodic event reads the bench sensor. These are distinct resources. Each watcher uses one source, so choosing the event does not also poll the Pi.

If the whole instruction fits a native rule, `observe.kind: "device_rule"` accepts the advertised event, device, optional native condition, and native effects. For example, an `invoke_device_action` effect can request the Pi's advertised `camera_capture_image` action. GAIA delegates creation, admission, execution and history to Connected Devices. Both management views use the same rule ID. The in-chat native creation follows the device automation approval policy. [Connected Devices](../using-gaia/connected-devices.mdx)

## Selecting a source in the editor

In **New watcher**, choose a registered GAIA function. The editor uses its existing input schema to show required and optional arguments, including choices for enums and booleans. Blank optional fields are omitted. JSON editing is available for nested inputs and preserves existing values. **Insert missing required keys** adds placeholders to the JSON object for you to fill in. Changing functions starts a fresh set of arguments. GAIA validates the submitted arguments and unattended execution policy on the server.

For **Connected device event**, choose the device first and then one of its advertised events. Leave the stream key empty to receive all streams for that event from that device. On the example Pi, entering `bench` limits temperature events to the workbench sensor.

## Extending GAIA

Register an ordinary tool schema and handler in the API and worker bootstrap. The example app's `get_inventory_level` takes a SKU and returns its name and quantity from the application's inventory table. A user can ask for a single reading in chat or say “watch SKU-42 and tell me once fewer than three remain.” Both call the same handler. Function names are chosen by the app author. A watcher needs no naming convention, separate registry, result projection or extra field on `ToolSpec`.

A function that selects a changeable default account or device can use its ordinary argument-preparation hook to bind a stable identifier. A tool author remains responsible for accurate descriptions, authorization inside the handler and the usual approval declarations for side effects. A configured approval requirement applies to background checks as well. [Tool registration and approvals](./tools.md)

## History, recovery and management

Open **Watchers** to inspect the source, next check, last good observation and recent decisions. Pause or edit a watcher there or use the corresponding assistant tools. The HTTP API is rooted at `/api/v1/watchers`. It supports list, create, get, patch, delete, pause, resume and check history. Browser and Node SDK clients expose `watchers` operations. Check history returns the decision, explanation, times and delivery receipt. Private checkpoint evidence stays with its owner.

The Windows, Android and iOS clients also have a Watchers screen. Search by name or source, open a watcher to see its check history, or edit its observation and schedule. An observation gap includes its time range. A matched check shows the delivery receipt when available. Device-rule watchers open Connected Devices for rule-specific edits.

A match configured to notify creates a bell alert. Choose **View watcher** to open its check history. In **Settings → Notifications → Watchers**, visible-tab toasts are enabled by default. Push alerts require an enabled push preference and a registered device. Native device rules use their existing **Device rules** preference.

Choose **Watch again** on a completed watcher to open an editable copy of its definition. Cancelling creates nothing. **Create watcher** saves the copy with its own ID. Its first complete observation establishes a quiet baseline, and subsequent checks follow its match policy. The original keeps its completed status, history and notification links.

In chat, GAIA manages watchers in the current personal or project context. The signed-in owner can manage their watchers across contexts from the Watchers page. The worker rechecks access to the bound source before reading or delivering. A watcher that loses access or encounters a new approval requirement moves to **Needs attention**.

SQL stores definitions in `watchers`, check attempts and checkpoint evidence in `watcher_checks`, and durable device inputs in `watcher_event_inputs`. The next check reads the last good checkpoint even if the chat was closed or its model changed. Ordinary chat tool calls do not establish watcher baselines. A failed source read, unavailable model result, incomplete playlist or missing window preserves the prior good evidence. Edits fence work from earlier revisions. A committed once-only match can finish delivery after the watcher reaches completed status. Once final delivery settles, you can edit its name or definition. The watcher stays completed and its check history is retained.

The worker saves candidate evidence before evaluation and uses stable IDs for Run or notification delivery. On restart it recovers due checks and pending deliveries. The inbox record also stores the pending notification channel. A restart can retry the creation event or resume the push attempt using the same notification ID. The receipt confirms the inbox entry. Push display depends on the owner's preferences and the device provider. A provider can accept a push before GAIA receives its acknowledgement.

Missed polling intervals collapse into one fresh observation. The system cannot recover intermediate readings that the source never reported.

The worker keeps the active checkpoint and pending evidence. Superseded raw evidence becomes eligible for cleanup after 24 hours and older check history after 30 days. Snapshots larger than 64 KiB are compressed on their owning check, up to 16 MiB uncompressed. Device windows admit up to 512 events with a ten-second lateness allowance. Each event can carry up to 256 KiB of evidence.

## Running the scheduler

| Deployment | Queue settings | Where checks run |
| --- | --- | --- |
| Standalone without Redis | `REDIS_ENABLED=false`, `QUEUE_PROVIDER=memory` | In the app process, using persistent SQLite or PostgreSQL |
| Standalone with Redis and memory queues | `REDIS_ENABLED=true`, `QUEUE_PROVIDER=memory` | In the app process, even when other services use Redis |
| Standalone with Redis and BullMQ | `REDIS_ENABLED=true`, `QUEUE_PROVIDER=bullmq` | In a worker with the scheduler role and access to the app's SQL database |
| Distributed | PostgreSQL, Redis and BullMQ | In the scheduler worker shared by the API replicas |

For BullMQ deployments, give the API and worker the same database, Redis configuration and tool registrations. The `scheduler` role handles checks, `device-events` processes admitted device readings, and `runs` handles follow-up Runs. SQL stores watcher definitions, checkpoints and pending deliveries across restarts. [Multi-instance deployments](../deployment/multi-instance.md)

In the stock configuration, `WATCHERS_ENABLED` controls the module and `WATCHERS_TOOL_ENABLED` controls its chat management tool. `WATCHERS_POLL_INTERVAL_MS` defaults to 15000 and controls how often the scheduler looks for due work. Set an individual watcher's observation interval or calendar schedule on the watcher itself.

For Helm and Argo CD deployments, choose the worker layout that matches the queue provider. The Kubernetes guide includes a rollout check that exercises both scheduling and delivery. [Deploying watchers](../deployment/kubernetes.md#watchers-and-queue-selection)

## Run API compatibility

Run detail and list responses, including subagent Run responses, support `watcher` as an additional `origin`. A watcher Run carries `watcherId` and `watcherCheckId` so clients can open the original watcher and identify its check. Clients with a closed Run origin enum should add this value before enabling watchers. Clients that ignore origin can continue reading Run status and results normally.
