---
title: Interactive answers
---

Interactive answers let a chat model build a small planner, checklist, chart
or other interactive view inside a reply. This preview is off by default.
It requires both a server that offers the tool and a personal chat using a
model with function calling.

## Enable the preview

1. Set `GAIA_A2UI_PREVIEW=true` on the backend and every Runs worker. Apply
   the release's database migrations before starting the updated services.
   The shipped YAML reads this flag for `tools.capabilities.interactiveAnswers.enabled`.
   An explicit `false` for that capability keeps the tool disabled.
2. On the web, Android, Windows or Apple app, open the tool settings and
   choose **Interactive answers**. Each account starts with **Off**.
   Enabling all general tools leaves this preference unchanged. Set the mode
   separately in each client you use.
3. Choose **On request** and select **Interactive** in the composer for a
   single reply, or choose **Automatic** to let the model decide when a
   visual or a control is useful. The model can still answer in Markdown.

These choices apply to personal text chats. Selecting an assistant, starting
a voice call or delegating a task does not grant it the interactive tool.
Turning the setting off stops new interactive requests. Previously saved
answers can still be opened in compatible clients.

## Try a trip planner

> Plan five days in Tokyo and Osaka with four nights of lodging. Let me
> choose between a capsule hotel at $50, a hotel at $110 and a ryokan at
> $180 per night. Give me a daily food slider and a total in US dollars.
> Include a packing checklist. Use these example prices.

Select the ryokan and set food to $45 a day. The lodging and food total
should be $945. The controls update locally, without sending a chat message.
Then ask “Make it seven days, add Kyoto and keep the same choices.”
With compatible controls the revised total becomes $1,395. You can revisit
the earlier version. If the model needs to know a selection, include it
in your message.

## What gets saved

GAIA saves checkbox values, checklist progress, slider values and selection
indexes separately from the chat transcript. Sign in to the same account on
the same server to pick up those choices in another supported client. Free
text, dates, quiz answers and table filters stay in the current view. Keep
sensitive information out of generated fields. If another device saved a
newer version, load the latest choices before editing again.

An answer can suggest a follow-up or a reminder. Review the text before
sending it or confirming a reminder. Opening a connected panel uses the
signed-in user's normal permissions. Its contents and saved choices are
never automatically added to the model's context.

## How clients render answers

The provider-neutral `present_ui` result contains a versioned GAIA document.
Rendering starts only after the tool completes. Clients validate the
sanitized display result and construct their own controls. The React
client uses the A2UI 1.0 renderer with a GAIA catalog. Android uses Jetpack
Compose, Windows uses WinUI, and the Apple app uses SwiftUI on iPhone, iPad
and supported Macs running the iPad app. The same document can change layout
to fit the screen. For example, a phone may stack related inputs that appear
side by side on a tablet. No client needs to execute code
from the model, fetch a model-supplied URL or accept a model-supplied action
handler. Older clients can continue displaying the normal chat transcript.

Each version 2 document allows 48 nodes, six levels of nesting, 16 items per
node, 130 items overall and 24 KiB of UTF-8 JSON. Sliders support one to
one million steps so their positions work across devices. Version 1 supports up to
four sections, eight items per section, 24 items overall and 10 KiB. For
either version, the limits below apply across a single assistant message.

| Resource | Limit per message |
| --- | ---: |
| Completed interactive calls, counted before grouping | 4 |
| Sections and nodes | 64 |
| Items | 160 |
| Combined size of validated documents | 32 KiB |

At the first excess result the client shows one notice and skips additional
interactive results in that message. Text, media and approval prompts remain
available. Ask for the remaining content in a follow-up to start a new
budget. A model may use extra tokens or additional turns to create an answer.
