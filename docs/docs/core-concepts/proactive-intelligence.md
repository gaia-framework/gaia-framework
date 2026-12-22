---
title: Proactive Intelligence
sidebar_position: 14
---

# Proactive Intelligence

**Insights** is GAIA’s private inbox for things worth checking. For example, if you save “I will rehearse the presentation tomorrow” today, GAIA can surface that commitment as the date approaches. The evidence shows what you said and when. GAIA cannot tell from that statement whether you already rehearsed.

To follow a goal over time, see [Activity and delegated goals](./activity.md). An Insight can suggest a next step. Delegation requires a separate decision to start work. [Activity briefings](./activity.md#briefings-objectives-and-routines) combine recent work with authorized Insights. Assignment alerts use the same quiet hours, focus and daily interruption budget. Select the destination’s alert level in Activity, then enable the desired delivery channels in Insights.

Developers can start with [backend processing](#how-the-backend-processes-an-insight), [operator configuration](#operator-configuration), the [SDK walkthrough](#configure-working-hours-create-a-goal-and-read-its-forecast) or [troubleshooting](#troubleshoot-a-deployment).

Use a [Watcher](./watchers.md) to monitor a specific condition or a scheduled task for a reminder at an exact time. Insights can be delayed or suppressed by quiet hours, missing permissions or an unavailable source.

## Set up your inbox

Open **Insights → Inbox** from GAIA's navigation. A card belongs to your signed-in account and the selected destination. Switch the destination to see a project or a named assistant. A new card creates no chat. In-app alerts and push notifications can interrupt you for eligible Personal items and individually selected projects. Voice offers are Personal only. Notifications contain a generic invitation to open Insights. The card holds the explanation and sources.

1. Open **Insights** and its settings. Turn on proactive intelligence for your account.
2. Choose sources and categories. To try the example above, allow **Saved memory** and **Commitments**, then save your settings before saving the memory. Each new grant has its own start time.

   A project or assistant determines where an update belongs. Choose an automatic source as well. Conversation recall is available for approved searches. Choosing it alone leaves automatic checks without a source.
3. Leave notifications and voice off for inbox-only use. Set your time zone, quiet hours and daily limit before allowing interruptions. Zero disables interruptions.
4. Open the inbox after the next check or request a check now. Open the card to see why it appeared, its verification time, source excerpts and available actions.

If setup looks incomplete, check that at least one available source and topic are selected. To pause without deleting history, choose **Pause checks**. On the web, if a second device saves different settings while you are editing, your draft stays visible. Discard it to load the current choices before editing again.

**Verified** identifies an observed result such as a failed task. **Supported** means there is evidence for the claim, such as your statement of intent. **Suggestion** marks an interpretation, such as a possible routine. Check the source before relying on it. An empty inbox can also mean that nothing could be verified.

Snooze an item until a time before it expires, dismiss it, resolve it or provide feedback. The web app offers five minutes, 15 minutes or one hour when the item will still be valid. Use **History** to undo a snooze or dismissal. Clearing history removes dismissed, resolved, expired and withdrawn insights. It leaves source memories and independent tasks alone.

**Pause** stops checks while keeping your choices. Turning Insights off removes your insight items, source permissions and alert opt-ins. When an operator pauses delivery, you can still revoke permissions. A disconnected provider may appear under a generic grant name until it reconnects.

When you make a change in one browser tab, other tabs for the same account receive a refresh signal without item details. They request fresh data from the server. The inbox also refreshes when you return to the tab, reconnect or leave it visible for 45 seconds.

### Choose how much initiative GAIA takes

In **Insights → Settings**, each person controls their own account across devices. The server can disable a capability or set a lower maximum. A connection to GAIA alone does not authorize background checks.

| Choice | What happens |
| --- | --- |
| Pause checks | Stop checks and delivery. Keep existing history and permissions. |
| Preview only | Evaluate selected sources privately. Hide cards, actions, date questions and delivery until preview ends. Existing approved tasks continue independently. |
| Daily alert limit | Start at 3. Set zero for inbox only. Voice and notifications share the allowance. |
| Daily model requests | Start at 10. Set zero for deterministic checks only. This does not cap ordinary chats or other GAIA subsystems. |
| Wait until I’m free | With this opt-in, hold interruptions during active GAIA calls, busy periods on selected calendars and recent busy signals from selected devices. A voice offer checks for *other* active calls. A failed availability check defers delivery. |
| Pause alerts | Use a temporary focus period. GAIA continues checking and filling the inbox. Quiet hours still apply after the pause. |
| Reflect on my feedback | With feedback adaptation and Adaptive Identity selected, allow explicit feedback on an eligible learned-memory item to support a journal reflection. Observed actions also require action learning and feedback review. The original conversation must also qualify for identity learning. |

After a hold, checks reconsider current, unread items. An expired deadline does not trigger a late reminder. A missed briefing window does not cause an immediate interrupt. Use **Since my last visit** to catch up or **Why was GAIA quiet?** to check the current delivery constraints.

For feedback reflections, both conversation learning and identity learning must be on for the corresponding GAIA or named Assistant. The journal uses the original evidence, project and identity. Undo removes the automatic reflection while it is still unedited. Review, retire or forget retained entries in **GAIA Identity**. Disabling future reflection leaves previously accepted entries intact. Feedback never grants a permission. Negative ranking adjustments fade and apply only while the supporting decision remains accessible. An urgent item stays ahead of ordinary updates.

## Protect deadlines and control interruptions

Open **Insights → Settings**. These controls start off. A critical designation does not grant a channel, raise a server limit or expand the sources GAIA can read.

| Choice | Effect |
| --- | --- |
| Priorities and interests | Enter up to ten positive topics of 140 characters each, most important first. Use separate lines for “Production failures”, “Release blockers” and “Deadlines”. Matching is local and uses the topic and available wording. Conditions, arbitrary instructions and ambiguous negatives may not match. |
| Important alerts | Mark specific topics or selected primary sources critical. Either match qualifies. Imported items and suggestions stay informational. Select project alerts individually. |
| Always remind me | On an eligible exact, uncovered deadline, protect this item when it enters its final 30 minutes, even if you read it earlier. Acknowledge it to stop future offers. This action creates no scheduled task. |
| Reserve | Hold up to ten slots **within** your alert budget for urgent and critical events. For example, with a limit of three and one slot reserved, you can receive at most two ordinary alerts and three alerts total, in any order. Zero daily alerts means inbox only. |
| Delivery exceptions | Urgent and critical alerts can skip the one-hour cooldown if authorized. Important or higher alerts can interrupt known busy periods separately. Only critical alerts can bypass quiet hours with permission. A focus hold or unavailable status check still blocks delivery. |
| Follow-ups | Permit zero to three follow-ups for unacknowledged critical alerts. Choose a minimum delay of five to 120 minutes. The cooldown still applies unless you allow an exception. Acknowledgment, resolution, dismissal and expiry stop further offers. |

The worker checks the destination, active evidence, server category policy, owner choices and remaining daily allowance before dispatch. Alerts share a local-day and rolling 24-hour budget, including voice. With limited capacity, excess updates remain in the inbox. A disconnected source, a missed deadline during downtime, an explicit hold or exhausted budget can still prevent an alert. Use a scheduled task for a dedicated reminder.

When Personal and an authorized project compete in the same check, GAIA compares priority and, for equally urgent deadlines, time remaining before spending a shared alert slot. Explicit account topics also apply across eligible destinations. It keeps evidence, model requests, feedback and grouped notifications separate. An earlier check can already have used the available slots. Reserve capacity if you want to protect against routine alerts earlier in the day.

**Delivery** distinguishes an in-app notification, push acceptance, a receipt from a signed-in client and acknowledgment. A provider can accept a push while a device is offline. A receipt means a client reported the current notification ID. It cannot tell whether a person heard or saw the alert. Grouped notifications have no per-item device receipt. A generic offer and release of private [briefing text](#listen-to-a-private-briefing) are separate events. Separately enabled voice and notification routes compete for the same reservation. There is no implicit fallback to an unapproved device, chat or channel.

For device alerts, enable **Push notifications** in Insights and allow notifications for the device in GAIA and in the operating system or browser. If Android’s notification channel is blocked, GAIA cannot confirm delivery there. Push payloads use generic text and route to the authenticated item or inbox. Alerts for independent items stay separate while queued. Delivery retries reuse the original identifier. Always check the inbox for the latest evidence.

### Plan for an uninterrupted work window

Turn on **Check for schedule conflicts**, then **Warn before my last free window**. Both start off. If a report is due at 4 PM, needs 45 minutes and your selected calendar is booked from 1 PM to 3:45 PM, the last uninterrupted start is 12:15 PM. A 15-minute meeting buffer moves that to noon. GAIA shows its estimate and checks current bookings again before it sends an eligible alert. Dismissing the meeting card leaves the booking on your calendar.

The worker accounts for upcoming alerts within 24 hours when considering routine interruptions. It protects the hour before a predicted alert and preserves separately reserved urgent slots. Only counts and the next cooldown boundary are used across destinations. A personal calendar never becomes project evidence. **Why was GAIA quiet?** explains an upcoming start, protected capacity or a chosen briefing hold.

Predictions share the existing alert budget and channel permissions. Minimal mode, quiet hours, active holds and acknowledgment still apply. GAIA can only use known appointments and estimates. A timely interruption is never guaranteed. Use **Always remind me** for the final 30-minute window, or schedule a task for a particular instant.

### Planning and automatic reminders

Planning uses confirmed deadlines in the current destination, competing commitments and the union of visible meeting intervals. Set a preparation estimate and a buffer before meetings. With access to relevant learned records, three or more distinct, explicit durations for the same activity can replace the estimate with their median. Earlier eligible records can contribute within the current grant and 180-day window. Missing calendar entries, travel time and untracked work can make available time look longer than it is. The estimate never moves a deadline.

**Automatically schedule reminders** is a separate standing grant for newly observed, exact Personal commitments from eligible learned conversations. It requires learned memory, commitments, Tasks and Watchers access, server actions, the task capability and a running scheduler. It creates a one-time message in the original conversation, without a model call. Choose zero to 1,440 minutes of lead time. If the lead time has passed, GAIA uses the future deadline. Older evidence, Fresh chats, named assistants, projects and uncertain coverage do not qualify.

A task is independent once scheduled. Pausing Insights, turning off this grant or acknowledging the insight leaves existing tasks in place. Manage, reschedule or cancel them in **Scheduled tasks**. Scheduled messages follow task delivery rules separately from the Insights alert cap. If creation is uncertain, check Scheduled tasks before making another reminder.

If you later reschedule or cancel a commitment in conversation, GAIA can flag a still-active linked reminder for review. This requires access to both conversations, learned memory, task activity and the commitment and conflict categories. The review leaves the approved task in place. Open **Scheduled tasks** to change or cancel it before it runs.

## Discuss an item in a chat

Choose **Discuss with GAIA** on an active item. Check the proposed question and quoted summary before sharing. The draft omits the list of evidence. Discussions use a new regular chat in the original destination, even when your usual default is Fresh. Cancel the review to leave your chats unchanged. If the item changed or its destination is unavailable, refresh the inbox.

| Client | When the new chat starts |
| --- | --- |
| Web | Review or edit the text, then choose **Open new chat**. The draft stays in the composer until you select **Send**. |
| Windows | Choose **Open draft**. Edit it in the composer. Sending starts the chat. |
| Android | Edit the message, then choose **Send in new chat**. |
| iPhone and iPad | Confirm **Use a new regular chat**, review the message and select **Send**. |

Normal chat history, model selection, tools and access rules apply after you send. The history can include the message even if the original insight is later withdrawn. Background memory and identity learning skip messages containing the standard Insights quotation marker to avoid counting GAIA's own suggestion as a new observation. Removing the marker makes the message ordinary user input. Explicitly approved action Runs have their own review and chat behavior.

## Catch up across devices

Open **Since my last visit** to see new or changed insights in the selected destination. The first review starts with current items. Time-sensitive updates come first, followed by other items for review and suggestions. Snoozed items wait until they are due. You can open evidence or take an action as usual. Item details show up to 25 revisions with a reason and time. They do not preserve earlier private text.

Choose **Mark updates reviewed** when you finish the displayed page. GAIA remembers the review for your account and destination across devices. Opening the screen alone leaves the review unchanged. Reviewed items keep their read status and stay in the inbox. If another device changes an item or reviews the same page first, reload to check the latest updates. A material change can bring an item back.

## Goals and learning

Open **Insights → Goals & learning**. Select Personal, a project or an assistant. Goals and feedback are private to this destination. The four switches apply across your account and start off. A deployment restriction always takes precedence.

| Option | What changes |
| --- | --- |
| Group updates | Group current unread items by goal or topic. Urgent items appear first. In Personal, up to five routine updates can share one notification after a hold. A verified goal can group up to twelve linked routine updates when background investigations are also enabled. A project alert opens one item, even at briefing time. Other project updates stay pending. The normal channel, timing and budget rules still apply. Marking updates reviewed suppresses routine delivery across devices. Protected due alerts and authorized follow-ups require acknowledgment. |
| Remember feedback | Requires personalization. Keep a bounded record of explicit feedback after the original item expires. A request for fewer updates can reduce their priority for up to seven days. An inaccurate report can remove a learned boost. Poor timing informs delivery advice. Ranking applies only to the same category, primary source and destination. You can remove individual signals or reset the destination. |
| Background investigations | Requires investigation permission. Cross-check related evidence in the same destination and verify active tracking steps. A failing GitHub check can be compared with up to 100 changed files and 50 annotations. GAIA indicates uncertainty, suggests a next check and omits raw diagnostic messages. It never edits repositories or installs packages. |
| Review my feedback | Requires personalization, learned memory, Adaptive Identity and **Reflect on my feedback**. On a scheduled sweep, GAIA can review feedback given after you opt in. A summary requires two or more still-eligible, unedited journal reflections for the same topic and feedback type. Undo, retirement and loss of access can remove a summary. |

The review runs at most once per day while reviewed signals remain available. It describes patterns in explicit feedback and, with **Learn from my actions**, patterns across at least three independent observations. For a missed or poorly timed deadline, the journal can include the time left after the recorded alert. An offer cannot establish attention or explain why an owner missed a deadline. Resolving an item alone does not prove it was useful. A review never creates a permission, new personality rule or extra journal entry. Turning off review removes the review history. You can still manage the original journal entries in GAIA Identity.

### Ratings and ranking

GAIA starts with deterministic ordering. Critical and urgent items have precedence. For ordinary items, a matching explicit topic takes precedence over learned preferences. Personalization is optional. When enabled, GAIA can also use eligible stated preferences and feedback. A configured model can help with ordinary choices where no stronger selection applies. A zero request budget still supports deterministic ranking and deadline protection.

**Learn from my ratings** in Settings requires personalization. It keeps up to 30 days of topic, source, destination, time and feedback information, including requests for fewer interruptions. The account history holds up to 128 signals. The separate **Remember feedback** choice keeps its seven-day behavior when the longer option is off. Ratings distinguish usefulness, poor timing, accuracy, items already handled, missed opportunities and a preference for push or voice. Channel feedback cannot enable delivery. The optional identity journal has its own consent and retention controls.

Open **Goals & learning** to forget feedback or reset a destination. Two consistent directional ratings can prompt a suggested change to the ranking of a topic here. Accept, dismiss or restore that choice. Accepted changes apply only to ordinary items. Disabling outcome learning clears the longer-lived signals and ranking changes. It does not change your priority list or previously approved reminders.

A single **Incorrect** rating cannot lower an entire topic below its ordinary priority. **Already done** describes completion. **Bad timing** informs delivery suggestions. **Show me fewer** explicitly requests less attention. To earn a boost, useful and missed ratings must account for at least three quarters of the latest eight eligible topic ratings (or the available sample) and at least 67% of their time-weighted support. Contradictory evidence can return a topic to ordinary ranking. The model cannot override accepted release preferences.

After repeated conflicting feedback, **Check my understanding** can offer a choice. For example, with delivery and a scheduled briefing enabled, GAIA can offer to prioritize failures while a release or npm tracking goal is active and hold routine updates for the briefing otherwise. This applies to the category in the selected destination. Use a project to keep releases separate. The question itself changes nothing. Dismiss it, accept it or restore the previous behavior later. Existing Undo controls stay available during clarification.

When the eligible feedback also has reviewed, accessible [Adaptive Identity](./adaptive-identity.md) journal entries, the proposal can show the supporting pattern. GAIA checks the underlying entries again before displaying the explanation. Correcting or retiring a reflection can remove that explanation. Ratings are managed independently. Use **Restore** to reverse a previously accepted rule, or reset the destination.

### Learn from actions and review delivery advice

**Learn from my actions** requires personalization. GAIA retains one signal per insight for up to 30 days, subject to the shared 128-record limit. Reading, ignoring or receiving a notification supplies no inferred preference. An action cannot replace an explicit rating. Turning action learning off removes its signals. Disabling personalization removes both action and rating signals. The identity journal has separate controls.

- Investigating within an hour or dismissing an update can break an ordinary tie after at least three consistent observations. The topic, primary source and destination must match. The effect fades. Recent conflicting ratings can cause GAIA to fall back to ordinary ordering. Critical and urgent priority stays intact.
- Resolving an item before GAIA alerts you can support a review. GAIA does not assume it helped or reduce the priority of future deadlines.
- Three successive snoozes or two poor-timing ratings on similar updates can prompt a suggestion to hold routine updates in that category and destination for your existing briefing. Accept it, dismiss it or restore normal timing in **Goals & learning**. Without a briefing time, review the schedule first. Clearing the briefing time clears the hold.
- Two consistent channel ratings can prompt a settings review. A spoken offer, silence or opening an app does not demonstrate a preference. Only the owner can turn on push or speech. Voice remains limited to eligible calls and time-sensitive personal commitments.

With **Group updates** and **Background investigations**, a release goal can link changes from selected repositories, package milestones, consumer manifests and related commitments. GAIA refreshes the situation from authorized evidence each time. A published version or compatible manifest alone does not establish that a downstream build passed. Ambiguous connections, inactive goals and unavailable evidence cannot support a verified conclusion. Open the linked items to inspect sources or choose an investigation.

### Follow a situation

Each saved goal has a situation in **Goals & learning**. Expand it to see the next step, possible blockers, current scheduling advice, linked updates and recent changes. Reviewing an update leaves it available as context. A reviewed milestone can explain a later failure without triggering a second alert for the milestone.

- Open a linked update to inspect its evidence. Verified links require an unambiguous matching source record. A commitment can also match the exact originating message of a linked dependency. A shared title or conversation alone is insufficient.
- Use **Manage links** to confirm an update from the same destination. A suggestion based on wording does not establish a connection. Exclude an incorrect match to stop automatic linking. Restore matching to let GAIA evaluate it again. A temporary outage does not reverse an exclusion.
- When available, choose how an update relates to the goal. For example, the goal can depend on a pull request, or a failed build can block it. Even a label such as **Fulfills a commitment** never completes a milestone, authorizes work or grants access.
- A changed update may need review. GAIA suspends the relationship until you check the new evidence and confirm or exclude it. The update can still appear independently in the inbox. Changes to read status alone do not invalidate the evidence.
- The history shows up to 24 recent events, including changes to manual steps and authorized evidence. The worker stores timestamps, opaque identifiers, revision hashes and scheduling changes. A current source supplies the title. Loss of access removes the corresponding detail.
- With planning and predictive alerts enabled, GAIA recomputes openings from confirmed deadlines, competing work, accepted meetings, travel buffers and effort estimates. It can use the median of at least three qualifying completion reports. The history can show an earlier start, a lost opening or recovery. GAIA never moves a calendar event or changes the promised deadline from this advice.

### Track a goal

Use **New goal**, enter a title and add one milestone per line. Check manual steps yourself. GAIA can associate current items with an active goal when the title or an unfinished step has at least two distinct significant terms and they all occur in the item's summary or primary evidence. This association can raise its priority. It cannot mark a step done. You decide when to complete or reopen the goal.

For automatic verification, enable background investigations and the dependency topic. Select the relevant GitHub repositories in Settings. Each of the following lines uses a reserved format.

```text
pr owner/framework#123
release owner/framework v1.2.3
npm @scope/package@1.2.3
consumer owner/app @scope/package@1.2.3
```

1. A pull request clears the step when merged. Successful checks and review alone leave it open.
2. A release needs a published GitHub release matching the tag. Creating a tag or saving a draft is insufficient.
3. The npm step sends **only a public package name and version** to the public npm registry without credentials. Never enter a private package on this line. GAIA checks matching publication metadata, integrity information and the tarball origin. It does not download the package.
4. The consumer step checks direct declarations in the root `package.json` on the repository's default branch. Ranges and mismatched pins need review. It cannot establish workspace coverage, lockfile resolution, installation or compatibility.

Checks can run in parallel. The suggested next step always stops at the first incomplete milestone. A missing grant, provider timeout or incomplete result leaves the check unverified. Paused and completed goals stop checking. Limits are 10 steps per goal, 12 goals and 12 active automated checks per destination, 100 goals and 48 active automated checks across the account.

Pause Insights to keep goals while stopping checks. Turning Insights off clears goals and learning controls. Removing access to a project or assistant removes its goals. Deleting a goal leaves existing tasks alone.

### Plan several weeks ahead

In **Insights → Goals & learning**, add a goal, enter the milestones in order and choose a target time. Turn on planning in Insights settings. Enter working minutes for any step you want to estimate yourself. For example, allow 480 minutes for a release and 960 minutes for downstream testing. A blank estimate uses the median of at least three distinct, explicit reports for the same activity in eligible learned memory, when available. Otherwise GAIA uses your default preparation time. For reports in working days, GAIA uses the median length of your selected shifts.

Open **Working hours** in the goals view to tell GAIA when you can work. The default is Monday through Friday, 9 AM to 5 PM in your Insights time zone. Select at least one day and set one shift per selected day. You can copy times to the other selected days or restore the default. An earlier end time means the shift ends the next day. Shifts can touch but cannot overlap, including across Sunday and Monday.

Set your **Time zone** in Working hours or in Insights settings. Search for a city or choose UTC. You can copy your device’s zone once. Check the two clocks if your device is in a different zone. Save the zone and shifts together in Working hours. The choice applies to all destinations and devices on your account, even when traveling. Each person can choose a different zone.

Changing your zone moves the local schedule for quiet hours, briefings and daily limits. It leaves saved goal deadlines at the same instant. Changing only the shifts leaves notification settings unchanged. You can plan a goal without connecting a calendar. If an older setting is unsupported, choose a city or UTC to resume forecasts.

Each check works backward from the target across up to six weeks, splitting work across available shifts. For a shift from Sunday at 10 PM to Monday at 6 AM, only two hours are available before Monday begins. When clocks change, GAIA counts elapsed time. It skips a shift if the start or end occurs twice or does not exist in that time zone. Check the zone shown by the target editor. When the account and device zones differ, the editor also shows the equivalent time in the other zone. When there is no target, GAIA can use the earliest linked commitment with a confirmed time. A day without a time needs confirmation. Estimated starts never change saved deadlines, calendar events or reminders.

The estimate accounts for other open goals and commitments in the same destination. Personal planning can subtract busy periods and preparation buffers on selected calendars when the meetings topic is on. Calendar failures make availability uncertain. Untracked work, holidays, travel and concurrent work can all change the result. Use the schedule as a starting point. The scheduler recalculates after new evidence, edits, completed milestones and changed bookings. Pause a goal to stop tracking it.

Expand **Evidence and assumptions** to compare source facts with risks. Only confirmed relationships and exact source references can support a connection. A saved commitment can connect both a selected GitHub pull request and a named Gmail or Outlook follow-up thread. With background investigations enabled, an incoming reply mentioning a deadline change can prompt review. The adapter checks a bounded preview in that thread. It never copies the mail body into the forecast or treats an unconfirmed date as authoritative. For a single earlier date, the forecast can show how much work would fit by the end of that local date using your selected shifts. A weekday is interpreted relative to when the message arrived. Conflicting dates or an ambiguous same-day weekday do not produce this estimate. Check the reply and edit the target if needed. GAIA does not infer that a failed build caused a delay merely because they occurred together.

The forecast can also appear in the inbox under recommendations. To allow individual schedule alerts, the deployment must permit interruptions for `recommendation` and the account must allow the category and predictive alerts. Routine capacity, quiet hours, focus, owner controls and available delivery channels still apply.

### Review real-world feedback

Enable personalization and outcome learning. The feedback review compares the last 15 days with the preceding 15 days in the current destination. It uses the latest retained rating per item. Useful, incorrect, poor timing and reported misses count as reports. Dismissals are shown separately when behavior learning is on. A missing rating says nothing about usefulness. The sample is limited by the existing 128 records per account and by active source permissions.

A directional summary requires at least eight reports in each period and non-overlapping 95% Wilson intervals for the share marked useful. This is a descriptive comparison of self-selected feedback. It cannot measure unreported misses, prove the cause of a change or confirm that a person heard a notification. No new analytics service receives your activity. Undo a rating, reset feedback or turn off learning to remove its influence.

## Check why GAIA stayed quiet

Open **Why was GAIA quiet?** to inspect the current alert rules. GAIA checks access, deployment switches, channels, local quiet hours, recent reservations, snoozes and eligibility. A reason with a count applies to that many items. Other reasons apply across the destination. Projects without alert permission and named assistants keep updates in their own inbox. An eligible item can still require an active call, a running worker or device permission.

Try changing the hours, channel or daily limit in the preview. Both columns use the same check time and evidence. Equal start and end times disable quiet hours in that preview. Previewing neither saves preferences nor sends an alert. Use **Settings** to make a lasting change. This is a current explanation. It cannot establish what a device received yesterday. For a delayed source or stopped worker, check **Settings → Background activity**.

With activity access, GAIA checks for active reminders matching the complete commitment and Watchers linked to the same commitment. A match due within the evidence window suppresses a duplicate alert while keeping the item available. A failed activity check holds the alert until coverage can be checked. Different phrasing alone cannot reliably establish that two plans refer to the same task.

## What GAIA may use

| Source | What it can contribute |
| --- | --- |
| [Memory](./memory.md) | Saved and learned memory require separate grants. Learned memory also requires background learning. Examples include commitments, conflicting descriptions and repeated activities. |
| [Conversation recall](../using-gaia/conversation-recall.mdx) | An approved investigation can search for up to three matching excerpts in the current destination. Enable both recall access and investigations. |
| [Adaptive Identity](./adaptive-identity.md) | An eligible assistant lesson can suggest an approach. It keeps its original attribution. |
| Tasks and Watchers | Failed scheduled tasks or Watchers needing attention. |
| Connected services | A selected GitHub repository can verify an explicit pull request reference. Google or Microsoft mail can check an explicitly followed sent message or a follow-up naming a specific thread ID. A selected calendar can surface accepted meetings in the next day. Linked file metadata requires its own grant. |
| Connected devices | Selected event streams can report recent errors or sustained capacity thresholds. A capacity alert requires an observed recovery baseline below 80% and uninterrupted samples. A rolling window alone cannot start a second incident. This access grants no device commands or media access. |

**Personal**, each project and each named assistant have separate views. Grant the source and each relevant destination. A conversation with a named assistant in a project requires both selections. Fresh conversations and calls are excluded. Calendar and device observations stay in the personal view. A repository or mail thread can appear in a scoped view through a matching commitment there.

GAIA rechecks evidence when displaying an item. Editing a memory, withdrawing access or switching the source chat to Fresh can make the item disappear. Fix an incorrect memory at its source to correct future checks.

### What counts as evidence

- A clock time without a day cannot establish an alert date. Say “by 3 PM tomorrow” and make sure the original time zone is available. The usual review window includes today and tomorrow. An ambiguous daylight-saving time stays unscheduled.
- A conflict about a setting or amount requires two recent independent statements. GAIA skips corrections, incompatible units and unrecognized comparisons. A linked reminder can also conflict with a later explicit schedule change.
- A possible routine needs three comparable reports from different conversations at least 24 hours apart. GAIA checks the order of recognized steps and offers a draft. A procedure with its own recorded success check can also qualify separately.
- Three independent scheduled Watcher failures may be worth reviewing. A retry cannot establish a pattern. GAIA reports a common cause only when all three checks share the same recognized reason and Watcher revision.
- An explicit preference for meeting briefs can add a preparation suggestion to an upcoming verified calendar item. This requires personalization, learned-memory access, recommendations and the calendar grant. It creates no extra alert.

General context uses the newest 300 records per memory source. On larger sources, GAIA also pages through indexed open learned commitments and potential first-person pledges in saved memory. The database updates these indexes as the source rows change. Reads use the same owner, time, project, assistant, Fresh and grant checks. The extra pass does not turn on historical imports. A source may still report incomplete general context. **Background activity** distinguishes unavailable, incomplete and blocked reads. One failed source leaves healthy sources available. A partial scan cannot prove that older history is empty.

### Linked accounts and dependency checks

Once Insights is enabled, return to **Sources and access** and select each eligible repository, mailbox, calendar, linked document source or device. Only supported adapters appear. An unavailable grant can be removed without reconnecting. When linking a mail thread, specify the mailbox address if multiple accounts are selected. GAIA skips ambiguous matches and never substitutes another mailbox when the named account loses access. The owner can revoke a grant independently of signing out from the integration. A single account can select up to 100 sources, including projects and assistants.

For a commitment that explicitly names a blocking pull request, GAIA checks the current head and available required checks, review decision and merge conflicts. Partial results and changed heads cannot establish readiness. A verified merge establishes that the PR merged. It cannot establish that packages were published or downstream applications were upgraded. Signed GitHub events can prompt a fresh check for an exact opted-in repository. Periodic checks cover missed hints.

### Follow a sent message

From **Desk**, open **Mail follow-ups**. Enable Personal Insights, the follow-up category and the specific mailbox in **Sources and access**. The mailbox also needs an active Gmail or Outlook read grant. Select a recent sent message with one recipient and no Cc or Bcc, verify the recipient and choose a future deadline up to 90 days away. GAIA can actively follow up to five threads at once. It never sends a reply on your behalf.

A watch belongs to Personal Insights. It does not create a memory or a commitment. Chat text, files, email bodies, calls and Fresh sessions cannot enroll a thread. The owner must select the message in the signed-in app. The backend verifies the sent folder, owner, account, source grant, message version and recipient. It rejects a thread that already has newer activity. Checks use message metadata for the selected thread only. No mailbox-wide scheduled scan is needed.

| Status | Meaning and next step |
| --- | --- |
| `waiting` | The selected thread had no newer activity when checked. The deadline is still ahead. |
| `due` | A successful check at or after the deadline found no reply in that thread. Check other channels before contacting the recipient. |
| `reply` | A later message matched the expected address and referenced the original message. Tracking stopped. The match alone cannot authenticate a sender. |
| `check` | The thread changed ambiguously, for example an automated response, a forward or a different sender. Tracking stopped. Inspect the mailbox directly. |
| `unavailable` | A check failed, is stale or cannot run. Check worker health, access and the integration. A provider outage cannot establish that a response is missing. Reconnect and create a new follow-up after revocation. |
| `expired` | Polling ended seven days after the deadline. Remove the record or set up a new follow-up. |

Gmail can report quota limits as HTTP 403. When the read response identifies only a rate or daily limit, Desk treats it as throttling (429). The follow-up or inbox briefing stays scheduled and reports `unavailable` until a later eligible check succeeds. A permission denial still stops the watch. GAIA never retries a mail write as part of this recovery.

The Insights worker checks at most once every five minutes per active thread, with a check on the first sweep that crosses the deadline. A thread over 50 messages or an incomplete response cannot establish a missing reply. Source checks and normal interruption limits still apply. If the inbox is quiet, inspect `GET /status`, the watch’s `checkedAt`, your delivery preferences and the deployment’s `proactiveIntelligence.mailEnabled` switch. The worker stores identifiers, address, timing and status in the owner's versioned Insights state. It drops expired records on a later active sweep 14 days after the deadline. Removing the mailbox source or disabling Insights clears its watches. Cancelling a follow-up leaves the original mail unchanged.

### Compare a failing check

With **Background investigations** enabled and a repository selected, GAIA can compare a failing check with a passing run of the same name and check provider on one of the three preceding first-parent commits. It rejects ambiguous or incomplete check lists and uses only passes recorded before the failure. A comparison samples up to 300 changed files. A manifest change is a lead to investigate. It cannot establish the cause of a failure. When the same situation also has a linked, verified activity failure or device error within 30 minutes of the failed check, GAIA suggests comparing their timelines. Timing alone cannot create a link. The history can flag changes to findings without storing raw logs.

Set the comparison allowance in **Goals & learning**. The account default is six additional comparisons in a rolling 24 hours, configurable from zero to twelve. A reservation is charged before attempting the read. A failed or timed-out attempt consumes a slot. Each comparison has a four-second deadline and remains subject to the provider deadline. Repeated checks of the same failure can reuse a result. Zero disables these extra comparisons. Existing milestone checks, model requests and notifications have separate controls.

### Discover downstream dependencies

With investigation access, background investigations, Dependencies and a selected GitHub repository, opt into **Find downstream dependencies**. A verified public npm goal step can then lead GAIA to inspect dependency declarations on the selected repository’s default branch. The reader checks the root manifest and up to eight simple declared workspaces, revalidates the repository and head, and limits the investigation to ten seconds and twelve displayed findings. GAIA distinguishes a matching declaration, an allowed range, a newer requirement and a known compatibility failure. It cannot prove an installed version, a successful deployment or compatibility from a manifest alone. The reader does not publish private package names to npm, edit files or open pull requests.

## Review earlier commitments

New access normally starts at the time of the grant. Open **History**, choose the destination and select **Review past commitments** to look back up to 30 days. GAIA checks the most recent saved and learned memories within the scan limits. Only eligible commitments that are still within their review window appear. Missing time-zone information can prevent a dated statement from qualifying. Review up to 50 entries at once. Nothing starts selected.

The latest preview replaces earlier previews for the account and expires in five minutes. Confirming adds the chosen items to the inbox on the next check. It does not schedule alerts, include them in briefings or authorize further actions. These are earlier statements whose completion still needs verification. Resolve or dismiss them from the inbox. Changes to the evidence or withdrawal of its source remove access.

The worker stores a digest of the exact statement, evidence and destination. It checks the digest, owner, grants, revision and expiration again before using a historical item. Removing the grant or disabling Insights clears those permissions. Other open work, including old messages, mail and external events, is never bulk imported.

## Search an item's supporting conversations

Choose **Conversation recall** and **Allow investigation previews**. Open an item, select **Investigate** and review the preview. Each search needs a new confirmation. GAIA looks for up to three short excerpts from eligible owner messages in the same project and assistant context. It excludes Fresh chats, checks the source again and ignores messages before the recall grant. A journal entry in Adaptive Identity is unnecessary.

**Use semantic search for investigations** is an additional opt-in. Subject terms from the first 180 characters of the item summary may go to the configured embedding provider. One confirmed query reserves a model request. If semantic search is off, unavailable or over budget, keyword search remains available. Conversation indexing has separate permissions and configuration. See [conversation recall](../using-gaia/conversation-recall.mdx). Related wording alone cannot authorize an action.

## Finalized voice evidence

A provider may split a spoken sentence into two final caller entries. GAIA can recover a direct, dated promise when the first ends mid-phrase and the second completes it. The entries must be consecutive, within five seconds, in the same authorized conversation and voice session. The inbox cites both messages. A new grant between the entries prevents the combined item from appearing. A pause, another speaker, a second session or a conditional promise can prevent recovery. A one-time request for a brief reply does not establish a lasting preference.

## How dates work

GAIA can recognize a direct first-person commitment or an explicit personal appointment with *today*, *tonight*, *this afternoon*, *tomorrow*, an ISO calendar date or a written English date such as *13 December 2026* or *December 13, 2026*. A numeric date such as *03/25/2027* is accepted when its month and day cannot be confused. For *03/04/2027*, spell out the month or use an ISO date. A time without a day cannot trigger an interruption. A date without a clock time is a day for review. GAIA does not assume midnight. An explicitly timed commitment can become time-sensitive in the final half hour. For example, “I will submit the report by 3 PM tomorrow” uses the Insights time zone in effect when you made that statement. An explicit UTC time uses UTC.

Changing the time zone for future briefings leaves existing commitments anchored to the original zone. To do that, GAIA stores up to 32 recent time-zone settings while enrolled and clears them when you turn off Insights. A missing original zone, a nonexistent or repeated local hour during a daylight-saving transition, or conflicting times prevent an automatic timed alert. Rephrase a commitment with an unambiguous date and time to clarify it. For exact delivery, use a scheduled task.

### Ask about missing dates

In **Insights → Settings**, select **Learned memory** and **Commitments**, then turn on **Ask about missing dates**. Save the change and start a new call if you are using voice. The switch defaults to off. The deployment must enable memory consolidation and visible Insights, and the owner must allow learning from conversations. Project and assistant access still apply. Fresh chats and calls are excluded.

For example, say “I will send the report at 5 PM.” GAIA can ask “Which day do you mean?” in that same conversation. Reply “Tomorrow.” An eligible inbox item links to both of your messages. Answering does not schedule a reminder, start a new chat or grant alert access. You can ignore the question.

The initial implementation recognizes clear English commitments and clocks. Reply directly within ten minutes with *today*, *tomorrow* or a complete date such as *2026-12-15* or *15 December 2026*. Relative days use the time of the reply in the original Insights time zone, or UTC for an explicitly UTC commitment. A changed local zone, an ambiguous daylight-saving transition, a stale reply or an unrelated turn can prevent a match. A confirmed future day enters the usual review window. No day is inferred from a clock alone.

The active chat or call model asks the question. Voice requires a connection that supports conversation instructions and final caller transcripts. GAIA checks the learned commitment, the intervening question and the immediate reply in the same conversation and call. A short assistant acknowledgment may arrive out of order. Only the two owner messages can supply the date and time. Model wording, transcript errors and an unrecognized commitment can leave the question unresolved.

Turning the switch off or removing a prerequisite withdraws insights that depend on the answer. Re-enabling starts a new permission period. The original messages and learned memories have their own deletion controls. Older servers omit the preference, and clients hide the switch until the server supports it.

## Delivery and action review

The briefing shows up to five current items. Scheduled delivery uses a 15-minute window in your chosen time zone. Personal is the default destination for interruptions. To include a project, select it as a source and explicitly allow its generic alerts in **Important alerts**. Minimal uses briefings, balanced adds time-sensitive alerts and proactive can include additional supported items. Custom uses your selected categories and the time-sensitive rule. Voice is a separate opt-in. Supported active calls can offer a generic update during a quiet turn. Other routes leave the item in the inbox. OS notification settings also apply.

Review the preview before confirming. A changed item or expired preview requires another review. A private draft stays in the review flow. A model-assisted checklist can start a separate [Run](./runs.md) in a new Fresh chat for eligible verified personal evidence. It requires model access and investigations. The preview names the model and data to be shared. The Run has no tools or additional agents, a one-request budget and a one-minute deadline. The chat remains in history. If the outcome is uncertain, check activity and your chats before trying again.

Automatic checklists and read-only evidence reports have separate grants. Each applies to one exact insight for up to 24 hours and allows four local refreshes at least six hours apart. Reports summarize the authorized records and their ages. Neither grant uses a model or writes to a connected service. Revoke either on the item. A change to the item revision, evidence or owner preferences ends the permission.

With learning, investigations, model access and the relevant tools enabled, an open learned commitment can start a reminder or Watcher review. A verified learned procedure can become an editable workflow draft. Confirm the preview, then open the new regular chat in the same destination to approve the exact operation. Normal chat context applies. The Run reserves two model requests and cannot publish a workflow. The reminder goes to that chat at the reviewed time. Watchers check every six hours and notify once if the commitment remains open after a day. Manage created resources separately in Tasks, Watchers or Workflows. Named assistants and imported history are excluded.

### Listen to a private briefing

Enable voice offers in delivery settings, then enable **Spoken briefings** under **Goals & learning**. Choose a brief summary of up to three items or a detailed one with up to five. This extra permission starts off. The owner can disable it independently of generic voice offers. In the API, use the `settings` action on `POST /continuity` with `spokenBriefings` and `briefingLength` (`brief` or `detailed`). Enabling spoken briefings requires voice offers to be enabled first.

During a supported active personal call GAIA waits for a quiet opportunity to ask. Tap **Read aloud** or say “Read my briefing” after the invitation. A short, explicit request must be followed by a turn boundary and quiet playback opportunity. A partial caption or a bare “yes” is insufficient. On supported calls with this option enabled, GAIA asks the voice model to leave the standalone “Read my briefing” command to the app. The app checks the completed phrase, including any late fragments from the same turn, and waits for two seconds of quiet. Use the on-screen control when the provider cannot establish a clear turn. Interruptions or losing the active call can cancel playback. Fresh, project, named Assistant and recorded calls are excluded. GAIA never initiates a call on its own.

On the web, GAIA checks for an on-device voice before requesting a private briefing and again before speaking. If the browser has no local voice, it can still offer a generic reminder to review Insights. An unrelated assistant question cancels a pending invitation.

The client requests an offer with `briefing: true` on `POST /me/insights/voice`. An eligible offer contains a generic invitation, item count and one-time ID. The reply includes the same call and conversation IDs, `offerId`, and `answer` set to `accept` or `decline`. Offers expire after 60 seconds. The server rechecks the call, settings, evidence and item state before releasing text for local speech synthesis. A changed selection or expired offer returns no private text. A receipt indicates that the server released the briefing. It cannot confirm that speakers played it. The original items remain available in Insights. Existing clients may still request the previous generic offer.

### Choose a reminder time

When GAIA knows an exact deadline, choose the deadline, 15 minutes before it, one hour before it, 9 AM on the same day in your Insights time zone, one hour from now if it fits before the deadline, or a custom time. Without a confirmed instant, choose one hour from now or a custom time. Custom times are submitted with an explicit offset. The server rejects past times, times over 365 days away and times later than a known deadline. Check the timestamp before approval. The selected instant is bound to the preview and rechecked before creation.

A clear change in another eligible chat can update a unique, unpinned open learned commitment. For example, “I will send the observatory report today at 4 PM”, then “I rescheduled sending the observatory report to tomorrow at 5 PM”, then “I cancelled sending the observatory report”. Ambiguous matches cannot authorize a change.

**A separately approved reminder keeps its original time.** With Learned memory, Tasks and Watchers, commitments and conflicts enabled, Insights can flag a still-active reminder for review after a reschedule or cancellation. Both conversations must remain eligible. Adjust or cancel the reminder in **Tasks**. Once the reminder has been edited, completed or cancelled, GAIA stops showing the old conflict.

A failed response after dispatch does not authorize a retry. GAIA checks the exact authorized creation record and leaves unverified outcomes for review.

## How the backend processes an insight

The scheduler maintains the inbox. A signed-in client can also request a current forecast without waiting for the next sweep. Both paths check what the owner has allowed in the selected destination.

![Scheduled checks and owner reads use authorized evidence. The worker syncs inbox decisions before optional delivery. Clients request forecasts and approve speech separately.](./images/insights-processing.svg)

Start in `packages/backend-core/src/modules/proactive-intelligence/`. The [backend architecture guide](../architecture/backend-architecture.md) explains how GAIA separates HTTP adapters, application services, domain rules and persistence.

| Responsibility | Code to follow |
| --- | --- |
| Authorize a read or edit | `infrastructure/api/InsightsRouter.ts` identifies the signed-in owner and validates input. `application/InsightService.ts` handles inbox and delivery policy. `application/continuity/ContinuityService.ts` checks destination access and rejects stale revisions. |
| Run a sweep | `application/InsightWorker.ts` leases due work, evaluates each destination and coordinates alert selection across the account. A saved-memory change can request an earlier sweep. |
| Collect evidence | `infrastructure/sources/GaiaSources.ts` reads authorized GAIA data. `infrastructure/connected/ConnectedSources.ts` checks connector grants and reports provider failures. `application/Selection.ts` applies destination, source, time and category limits. |
| Link evidence and plan | `application/continuity/Situations.ts` resolves confirmed and verified links. `Horizon.ts` in the same directory orders work by deadline and schedules milestones backward using `domain/reliability/WorkCalendar.ts`. A new observation can affect a forecast before its inbox revision is available to open. |
| Store and deliver | `infrastructure/persistence/KnexInsightRepository.ts` synchronizes decisions and reserves delivery capacity. The worker rechecks live evidence before dispatch. Clients refetch after `insight.changed`. An active call requests a separate, single-use offer through `application/continuity/SpokenBriefing.ts`. |
| Evaluate feedback | `ContinuityService.ts` selects eligible feedback for the destination. `domain/reliability/Evaluation.ts` compares two periods when the owner permits outcome learning. |

A forecast is a read-time estimate. An inbox recommendation, permission to interrupt and permission to perform an action are separate decisions. A user can plan manual milestones without granting access to a calendar or any other source.

## Operator configuration

Apply database migrations and use the same configuration on the API and scheduler. In a deployment using the backend config template, the following enables a visible inbox while keeping actions and interruptions off.

```dotenv
PROACTIVE_INTELLIGENCE_ENABLED=true
PROACTIVE_INTELLIGENCE_SHADOW=false
PROACTIVE_INTELLIGENCE_ACTIONS_ENABLED=false
PROACTIVE_INTELLIGENCE_DELIVERY_ENABLED=false
```

Owners still start with Insights off and no granted sources.

### Choose the model and limit usage

Use the top-level `proactiveIntelligence` section in `apps/backend/config.yaml`. For a local override, merge these keys into the same section in `apps/backend/config.local.yaml` and restart the API and any separate scheduler. This example enables visible Insights while keeping interruption categories off.

```yaml
proactiveIntelligence:
  enabled: true
  shadow: false
  model: openai/gpt-5.4-mini
  dailyModelLimit: 10
  interruptionCategories: none
```

Each owner still chooses sources and model access. The active conversation model handles date questions within the existing turn. Memory consolidation uses its own `memory.consolidation.model`. Neither setting changes the other.

Set `proactiveIntelligence.model` and `proactiveIntelligence.dailyModelLimit` on both the API and scheduler. The default template reads these environment variables. Use a provider and model enabled on your deployment. For example, a server with the following model configured could use

```dotenv
PROACTIVE_INTELLIGENCE_MODEL=openai/gpt-5.4-mini
PROACTIVE_INTELLIGENCE_DAILY_MODEL_LIMIT=10
```

For ranking, use the full ID of an enabled text model that can run without tools. Examples include `openai/gpt-5.6`, `openai/gpt-6-luna` and `openai/gpt-6.3-astra`. For Azure, use the configured GAIA deployment ID, such as `azure/team-deployment`. Custom providers must return `true` from `supportsToolFreeCompletion(model)` for eligible models. This keeps item titles away from models that automatically start web searches.

With model use and alerts enabled, Insights can ask the model to order up to eight competing routine items. It requests structured output when the model supports it. Other text models must return the requested JSON without extra prose. Insights checks the result locally and keeps the rule-based order if the reply is invalid or the eight-second request times out. Urgent alerts bypass model ranking.

Leaving the model empty keeps deterministic checks available. The configured model can also run approved model-assisted actions. A confirmed semantic investigation uses the separately configured embedding provider. Requests share the Insights allowance. This limit counts requests per account per local day. It is not a price or token guarantee.

In **Insights → Settings**, choose whether to allow model use and lower **Daily model requests** as needed. Zero blocks Insights model requests, including semantic investigations, while preserving rule-based checks and ordinary chat. A discussion uses the chat model and normal chat budget. The separate interruption limit controls alerts. Choose inbox-only delivery to keep receiving cards silently.

### Deployment defaults

The table shows the defaults in `apps/backend/config.yaml`. Prefix each name with `PROACTIVE_INTELLIGENCE_`.

| Variable suffix | Default | Effect |
| --- | --- | --- |
| `ENABLED` | `false` | Start the scheduler host and allow account enrollment. |
| `SHADOW` | `false` | Evaluate authorized sources without showing cards, speaking, notifying or executing actions. |
| `VISIBLE_CATEGORIES` | `all` | Limit which categories can appear in the inbox. Other authorized categories are evaluated in shadow. |
| `INTERRUPTION_CATEGORIES` | `commitment` | Limit which visible categories may prompt notifications or speech, including scheduled briefing alerts. |
| `MEMORY_ENABLED` | `true` | Offer saved and learned memory sources. |
| `PERSONALIZATION_ENABLED` | `true` | Allow feedback ranking, model-assisted prioritization, identity lessons and new feedback reflections with the corresponding owner permissions. Disabling this takes effect on existing settings. Undo remains available. |
| `DELIVERY_ENABLED` | `true` | Master switch for notifications and voice. Turning it off suppresses both channels. |
| `NOTIFICATIONS_ENABLED` | `true` | Allow opted-in Insights push notifications and in-app alerts. |
| `VOICE_ENABLED` | `true` | Allow opted-in voice offers during eligible calls. |
| `ACTIONS_ENABLED` | `false` | Allow preview and confirmation of supported actions. |
| `GITHUB_ENABLED`, `CALENDAR_ENABLED`, `MAIL_ENABLED`, `DEVICE_ENABLED` | `true` each | Offer connected sources with the necessary account, integration and resource permissions. |
| `MODEL` | Empty | Select an optional model for ordering eligible items and approved checklist Runs. |
| `DAILY_MODEL_LIMIT` | `100` | Cap model requests per account per local day. |
| `DAILY_NOTIFICATION_LIMIT` | `25` | Cap interruptions across channels. The lower of this and the owner limit applies. |
| `RECONCILE_INTERVAL_MS` | `60000` | Delay between periodic account checks in milliseconds. |

The operator chooses the model, total per-account ceilings and allowed features. To prevent use of a connector throughout the deployment, set its switch to `false`. A forced server preview (`SHADOW=true`) takes precedence over a personal choice. Keep it explicit when upgrading a silent pilot. Review operator limits and allowed interruption categories before enabling the new template.

The scheduler runs inline unless Redis is enabled and the default queue provider is BullMQ. With both enabled, run the existing dedicated scheduler worker alongside the API. For a built source checkout, use `yarn workspace @gaia-framework/backend worker:scheduler`. Model-assisted Runs also need the normal Run execution infrastructure. Memory changes can request an earlier check. SQL leases coordinate workers and periodic sweeps recover missed requests. The worker heartbeat and oldest due time describe scheduling health. Individual provider reads can still fail.

For Helm, supply these values to the API and scheduler through the shared `envSecretName` or append them to the existing `extraEnv` list. Helm replaces arrays during an override. Keep all existing entries when adding flags. Run the supplied SQL migrations before enabling the worker. Set `PROACTIVE_INTELLIGENCE_ENABLED=false` on all roles to stop evaluation during a rollback.

### Roll out or pause delivery

Category lists accept `all`, `none` or a comma-separated list of `commitment`, `dependency`, `meeting`, `follow_up`, `failure`, `trend`, `automation`, `conflict`, `device` and `recommendation`. Unknown names fail configuration validation. The global shadow switch takes priority. Only commitments are eligible for interruptions in the stock template. Each owner must first enable Insights, grant a source and allow a delivery channel. Explicit overrides in existing deployments still apply.

For example, set `PROACTIVE_INTELLIGENCE_VISIBLE_CATEGORIES=commitment,meeting` with shadow off to show just those two categories. When testing alerts on a disposable account, set `PROACTIVE_INTELLIGENCE_INTERRUPTION_CATEGORIES=commitment`. Meetings remain in the inbox. Only time-sensitive commitments trigger the generic voice reminder. A private briefing also requires a separate opt-in and filters each item by the allowed interruption categories. Suggestions and historical imports always stay quiet. None of these switches grants access on behalf of an owner.

Start with the inbox only. Before enabling delivery, check a synthetic account in each time zone you support. Confirm a Fresh conversation stays silent and a revoked event disappears. If one delivery channel needs maintenance, set `PROACTIVE_INTELLIGENCE_VOICE_ENABLED=false` or `PROACTIVE_INTELLIGENCE_NOTIFICATIONS_ENABLED=false` on the API and scheduler, then restart those roles. The channel switches preserve owner preferences. They do not cancel notifications already handed to the OS. Scheduled tasks and Watchers have their own delivery policies.

To suspend new initiatives, set `PROACTIVE_INTELLIGENCE_ACTIONS_ENABLED=false`. Inspect any existing Runs, pending approvals and created resources separately. Keep the additive migrations in place. Before resuming, check the scheduler heartbeat and queue lag, confirm provider access and review any uncertain action results. Replaying a confirmation can return a conflict.

## Check a deployment

- **Settings → Background activity** shows the last completed sweep, pending work, expired leases, reserved model requests and interruptions over the last 24 hours. The counts include reservations even if an attempt failed. Individual checks report the latest result and any retry time for attempted, authorized sources. A placeholder after changing permissions is normal until the next sweep.
- A healthy scheduler can coexist with a provider outage. Check each provider separately. Reconnect or restore access for a blocked source. Respect the reported retry window for throttled sources. Incomplete results cannot establish that an external item disappeared.
- For GitHub, **Authorize GitHub App** discovers installations and **Connect personal account** uses the separate OAuth client. The GitHub App uses `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_OAUTH_REDIRECT_URI` ending in `/api/v1/integrations/github/app/callback`. The personal client uses `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_REDIRECT_URI` ending in `/api/v1/integrations/github/oauth/callback`. Each registration needs its own callback for the active host. Link an installation and grant the specific repository in Insights. Only explicit dependencies and events after consent qualify.
- Linked operations need `INSIGHTS_TOOL_ENABLED=true`, the corresponding resource tool, an approved model and sufficient budget. Set `tools.capabilities.scheduledTasks.enabled` for reminders, `WATCHERS_TOOL_ENABLED` for Watchers or `WORKFLOWS_TOOL_ENABLED` for drafts. Keep ordinary Run authorization in place. A preview does not approve a write.

The worker emits `insights_queue_lag_ms`, `insights_sweep_ms` and `insights_due_batch_size`. Compare these with `insights_sweep_accounts_total` by result. `insights_dispatch_total` records a handoff to the notification service. Only a device test can confirm OS receipt. Monitor `insights_suppressed_total` for duplicate or over-budget dispatches. The per-account diagnostics include reservation counts for investigations and actions as well as ranking.

### Troubleshoot a deployment

Use the affected owner's session. The paths below are relative to `/api/v1/me/insights`. Check `GET /status` first. If `running` is false or `oldestDueSeconds` keeps growing, verify the scheduler mode, database migrations and shared API and worker configuration. A manual forecast can still work while scheduled checks are stalled.

#### A saved goal has no schedule

1. Fetch `GET /continuity` with the original destination. Find the goal by ID. Check that it is active, has an unfinished step and has an explicit target or a linked commitment with a confirmed time. For a 404, also verify access, pause and shadow settings.
2. Check `GET /preferences` for `reliability.planning`. Verify `timeZone` and `workSchedule` in continuity. If an old account has a numeric offset, save a supported zone and reload.
3. For example, a target eight weeks away can return `uncertain` without a start time. It enters the forecast window at six weeks. If a forecast exists but the inbox stays quiet, check the recommendation category and predictive alert permissions separately.

#### A call stays silent

1. Check `GET /status` for `voiceEnabled`. The deployment must allow delivery, voice and interruptions for visible commitments, with a positive notification limit. Check the owner's `voice`, `dailyLimit`, quiet hours, focus and initiative level. Minimal suppresses voice offers.
2. For private speech, also check `spokenBriefings` in continuity and the [call requirements](#listen-to-a-private-briefing). On the web, a generic reminder can mean no local speech voice was available.
3. For example, an owner may review the item on another device before accepting. If the reply contains neither an announcement nor briefing text, stay silent and refresh Insights. Discard expired offers. Never replay a prior answer or infer playback from a server receipt.

#### A connected source is missing or stale

1. Compare `GET /sources` with `GET /preferences` → `sources`. If the source is missing from the catalog, check its deployment switch, integration connection and resource permissions. If it is available but unselected, the owner must grant it in Insights.
2. For example, a connected GitHub App can lack access to one repository. Confirm the installation includes that repository, select it in Insights and check a new eligible event in the correct destination.
3. Inspect `GET /diagnostics` → `sources[]` for `status`, `checkedAt` and `retryAt`. Restore access for `blocked`. Wait until the reported retry time for `rate_limited`. Treat `timeout`, `incomplete` and `unavailable` as unknown. After recovery, request a check with `POST /refresh` and verify a newer successful observation.

## API and chat tools

Use a signed-in owner session at `/api/v1/me/insights`. API keys and service actors cannot manage the inbox. Paths below are relative to that resource.

| Operation | Contract |
| --- | --- |
| Goals and learning | When `GET /status` returns `continuityEnabled: true`, use `GET /continuity` for the selected destination. Send `POST /continuity` with optional `projectId` and `assistantId`, the returned `revision` and a `settings`, `save_goal`, `delete_goal`, `situation_link` or `reset` action. The revision is shared with preferences. On 409 reload both before applying an edit. |
| Inbox briefings | `GET /mail-briefings` lists the owner's schedules and last counts. `POST /mail-briefings` takes `provider`, `providerAccountId`, `timeZone`, `localTime`, `lookbackHours` and `weekdaysOnly`. `DELETE /mail-briefings/items/{id}` removes the schedule and count and returns `{"cancelled":true}`. |
| Mail follow-ups | `GET /mail-follow-ups` returns the owner's `items`. `POST /mail-follow-ups` takes `provider`, `providerAccountId`, `messageId`, `version`, `expectedEmail`, `dueAt` (UTC) and `timeZone` (IANA). It returns the watch with its `id`, `status` and optional `checkedAt`. `DELETE /mail-follow-ups/items/{id}` returns `{"cancelled":true}`. |
| Check availability | `GET /status` returns deployment mode, heartbeat status, oldest due time, server time and model and action availability. `notificationsEnabled` and `voiceEnabled` report effective deployment switches. Each channel also requires owner consent and client support. Older servers may return 404. |
| Review changes | When `GET /status` returns `reviewEnabled: true`, request `GET /catch-up` with optional `projectId` and `assistantId`. Send those same fields and the exact non-null `checkpoint` to `POST /catch-up/acknowledge` after explicit review. Refetch for the next page of up to 30 or on 409. |
| Explain alerts | `POST /quiet` takes the same destination and an optional `preview` object with any of `level`, `quietStart`, `quietEnd`, `dailyLimit`, `toast`, `push` and `voice`. Compare `eligible` and `reasons` with the returned preview. A count of zero denotes a general rule. |
| Diagnose | `GET /diagnostics` returns the signed-in owner's recent scheduler, source and budget information. |
| Import | `POST /history/preview` takes the settings `revision` and optional `projectId` and `assistantId`. Submit the same values with `previewId` and selected `ids` to `POST /history/import` once. A 409 requires a new review. |
| Configure | `GET /sources` returns eligible source IDs. For destination navigation use `GET /sources?destinationsOnly=true` to avoid requesting connected provider catalogs. Read `GET /preferences`, then `PATCH /preferences` with the current `revision` and intended changes. When status exposes `modelRequestCeiling`, the optional integer `dailyModelLimit` can lower the server maximum. Omit it to keep the existing choice. Use `dailyLimit` up to `notificationCeiling` for alerts. Optional account fields include `shadow`, `respectAvailability`, `focusUntil` (ISO instant or null), and `reflectOnFeedback`. Status returns effective `shadow` and forced `serverShadow` separately. |
| Browse | `GET /` and `GET /briefing` accept `projectId` and `assistantId`. The inbox also supports `history=true`, `limit` and `after`. Use `GET /{id}` for detail and `GET /{id}/evidence` for supporting records. |
| Update | `POST /refresh` requests a check. `POST /{id}/feedback` includes the revision, action and a future `until` for snooze. `DELETE /history` clears past items. |
| Review | `POST /{id}/actions/preview` accepts the current revision and an offered action. After explicit confirmation, send `previewId` and the same revision to `POST /{id}/actions` once. Refresh on 409. |
| Configure alerts | When status reports `reliabilityEnabled`, read and round-trip the complete `preferences.reliability` object with the settings revision. Check `automaticRemindersEnabled` before offering a standing grant. |
| Respond | `POST /{id}/response` accepts an item revision and `protect`, `unprotect`, `acknowledge`, a rating or `clear_outcome`. A live client can submit `received` with the exact `notificationId`. Never generate a delivery receipt from an inbox refresh. |
| Working hours | `GET /continuity` includes the account's effective `workSchedule` and `timeZone`. The `settings` action can save both in one revision. Send the full list of one to seven shifts when changing hours, for example `[{"day":7,"start":"22:00","end":"06:00"}]` for Sunday night. Days run from Monday (1) to Sunday (7) and times use 24-hour local clocks. Omit either field to keep its current value. Invalid schedules return 400. Reload after a 409 revision conflict. Hide controls for fields missing on older servers. |
| Account time zone | Use the exact IANA name such as `America/Los_Angeles`, `UTC` or `GMT` on the continuity settings action or `PATCH /preferences`. Numeric offsets, unsupported names and other abbreviations return 400. An invalid zone rejects the entire update, including the shifts. Omit an unchanged legacy zone when editing other preferences. |
| Review suggestions | `GET /continuity` returns scoped suggestions. Use `POST /continuity` with the same destination, settings revision, suggestion ID and `accept_suggestion` or `dismiss_suggestion`. For `undo: true`, accepting restores the earlier ranking. Reload after a conflict. |
| Request a voice offer | Send `POST /voice` with the active `conversationId` and `sessionId`. Add `briefing: true` to request a private briefing invitation. Speak only the nonempty `announcement`. An invitation includes `offerId` and `count`. A generic reminder without an offer ID cannot be accepted. |
| Answer a voice offer | Within 60 seconds, send the same call IDs plus `offerId` and `answer` (`accept` or `decline`). Omit `briefing` from this request. After explicit acceptance, `{"announcement": null, "briefing": "…"}` is a successful reply. Play the returned `briefing` locally only if the same call is still eligible. If both text fields are absent or null, stay silent. |

The continuity response includes `situations` with one record per goal and the current `investigationLimit`. For `situation_link`, send the goal `id`, current `itemId`, destination, settings `revision` and a `decision` of `confirm`, `exclude` or `restore`. Submit `investigationLimit` using the continuity `settings` action. Older clients can omit both new response fields.

The link's `relationship` still describes verification. The optional `relation` describes meaning. For a new label or a change to an existing one, post `decision: "confirm"` with the `itemRevision` shown on that link and one of `relatesTo`, `dependsOn`, `blocks`, `supports`, `verifies`, `supersedes` or `fulfills`. For `dependsOn` the goal requires the update. For `blocks` the update blocks the goal. If a server omits `itemRevision`, use the original untyped operation. The approval-bound `start_situation` and `track_situation_update` tools accept the same optional label for chat and voice.

The server checks destination, current access, source revision and continuity revision before saving. It stores the source fingerprint and a digest of the reviewed evidence. When evidence changes, `relationship` becomes `suggested` with `needsReview: true`. Reload on HTTP 409 and ask the owner to review the new evidence. Never retry a previous approval automatically. The optional `linkReview` counts only visible updates. It separates changed evidence from wording suggestions and excludes unrelated available choices. Legacy untyped links remain record-level choices.

In eligible chats and voice sessions, `review_situations` accepts a focus of `waiting`, `changes`, `quiet`, `priorities`, `blockers` or `learning` and an optional `goalId`. Reading never advances the review cursor. For “Keep an eye on that”, identify the specific update first. Ask for clarification if several updates fit. Use `track_situation_update` for an existing active goal or `start_situation` for a new private goal with one manual step. Both require owner approval of the exact request, settings revision and item revision. A stale request must be reviewed again. Neither action grants access, enables delivery or creates a Watcher. Fresh chats and calls cannot use these tools.

The separate flag `INSIGHTS_TOOL_ENABLED` defaults to `false`. Enabling the `insights` capability allows eligible chats to use `list_insights`, `get_insight_briefing`, `show_insight`, `record_insight_feedback` and `preview_insight_action` subject to tool selection and policy. Feedback requires approval. The owner confirms actions in Insights. The chat tools cannot grant standing permission or execute a preview.

If status contains `timedReminders: true`, a `create_reminder` preview can include `reminderTiming` set to `deadline`, `before_15m`, `before_1h`, `morning`, `custom` or `in_1h`. Only custom timing takes `remindAt`. Only use deadline-relative values when the card supplies `confirmedDueAt`. Always render the returned preview and request approval separately.

### Goal updates and forecasts

Use the same destination on `GET /continuity` and `POST /continuity`. Omitting both destination IDs selects Personal. A successful write returns the updated continuity view. Use its `revision` for the next write. Preferences and continuity share that account revision. If another client saves first, a 409 means you should reload both views and reconcile the edit with the owner.

#### Write a goal

Send `action: "save_goal"`, `revision`, `title`, `state` and the **complete ordered** `steps` array. Omit `id` to create a goal. Include the existing goal ID to edit it. Choose `active`, `paused` or `completed`. Supply one to ten steps, each with a distinct trimmed `label` and a boolean `done`. The server verifies automated steps independently. Leaving a step out removes it.

| Field | Set | Omit on edit | Send `null` |
| --- | --- | --- | --- |
| `targetAt` | A UTC timestamp such as `2027-03-12T17:00:00Z` fixes the goal to that instant. | Keep the saved instant, even when the account zone changes. | Remove the explicit target. The planner can still use the earliest confirmed deadline among linked commitments. |
| `steps[].minutes` | An integer from 1 to 4,800 sets working minutes for that milestone. | Keep the previous estimate for an exact label match. Send the estimate when renaming a step to retain it. | Remove the manual estimate and let the planner use eligible history or the default preparation time. |

On creation, omitted fields follow the same fallback rules as cleared fields. For example, a renamed step with no `minutes` gets a fresh estimate. A date suggested by an email can flag a risk without changing `targetAt`.

#### Read the result

Match `goals[].id` to `situations[].id` in the response. Only send editable fields back. The server computes both of the following values on read.

- **`situations[].outlook`** describes a single goal. Its `targetAt` is the effective target, which may come from a linked commitment. `startBy` is the estimated latest start. Each remaining milestone has a label and estimated minutes, with optional `startAt` and `finishAt`. These timestamps can span breaks or nonworking days. Use `minutes` for effort. Display `facts` separately from `risks`, show `summary` and `next`, and use `evidenceIds` to open currently available inbox items.
- **`evaluation`** compares eligible feedback across the selected destination. It is omitted when personalization or outcome learning is disabled. `days` is the length of each period. Compare `helpful / rated` with `previousHelpful / previousRated` only when both denominators are positive. `rated` includes helpful, inaccurate, mistimed and missed reports. `dismissed` is separate. Use the returned `summary` and `advice` for the [sample-size and uncertainty rules](#review-real-world-feedback). Ratings, undo, consent changes and aging records can change the result.

| `outlook.status` | How to present it |
| --- | --- |
| `on_track` | The remaining work fits the current assumptions. Show the latest start. |
| `at_risk` | The work fits, but the start is near or linked evidence needs attention. Show the risk. |
| `behind` | The target passed or the work no longer fits. Offer to review the goal. |
| `uncertain` | Explain which input needs review. Even a populated `startBy` can be tentative when calendar data is incomplete. |

An absent `outlook` differs from `uncertain`. The server may have no forecast to return. Refresh after a goal edit, permission change or new evidence. A time-based estimate can change even when the settings revision stays the same.

### Behavior and timing contract

Use the optional booleans `reliability.learnBehavior` and `reliability.predictiveAlerts` only when advertised in the preferences response. They default to false and require `personalize` and `reliability.planning` respectively. Older clients can omit both fields on save. Removing a prerequisite clears the dependent setting. An operator pause permits revocation and blocks new grants.

`GET /continuity` returns suggestions with an optional `effect`. An omitted effect means ranking. For `briefing`, send `accept_suggestion` with the current ID, destination and revision to apply the rule or its offered reversal. For `channels`, open owner settings. The server rejects automatic acceptance. Both kinds of proposal can be dismissed before acceptance. Resetting a destination removes its ranking and briefing choices. The server validates proposals against current evidence at decision time.

An interrupted individual delivery can reuse its pending ID while the account, item, evidence, permissions, current budget and timing still qualify. Briefings stay within their original window. Project alerts carry an opaque item ID. Resolve the project from the authenticated item before navigating back to its inbox.

GAIA stores the notification before attempting push delivery. A failed permission check can be retried if the check itself was unavailable. A denied check consumes the pending push. Only one worker can claim the external send. If a worker stops after claiming it, GAIA leaves the notification in the inbox and avoids replaying a potentially completed send. A push can be missed in that window. A provider accepting a request, a client receipt and an owner acknowledgment are separate events.

WinUI clients that support [raw Insights pushes](../architecture/user-events-and-notifications.md) register that capability separately from their normal toast setting. The app checks the notification ID from the live event or the push before showing a single alert. If a raw push expires while the device is offline, check the inbox on reconnect.

### Synchronization and storage

Include an `insight` cursor in the authenticated user session subscription to receive version 1 `insight.changed` events. The reason is one of `items`, `preferences`, `review` or `withdrawal`. Treat these as refetch hints. Never use replay to issue another toast or speech offer. Refresh on foreground and reconnect as a fallback. Older clients can omit this family. A saved-memory change requests a sweep, and periodic SQL reconciliation covers missed hints and sources without event support.

Run the Insights migrations on the shared database before starting API and scheduler processes. The alert migration adds nullable `insight_items.alert` for a bounded timeline, acknowledgment and task reservations. Drain workers before rollback. Reverting the migration removes the new policies and longer-lived feedback, pauses affected owners and preserves previously created tasks. Review settings before resuming. `insight_visits` holds the server review timestamp per owner and destination. `insight_items.reviewedDigest` tracks which decision was reviewed. `insight_dependencies` indexes opaque evidence bindings and `insight_revisions` retains bounded change metadata. Revoking source or category access purges affected decisions and resets visit timestamps. Unindexed items from earlier builds are conservatively cleared on revocation. A review is bound to the owner, destination, settings revision, previous visit and the exact rows shown.

The situation investigation migration adds nullable `insight_reservations.comparison` for a bounded result containing a commit hash, sampled file count and dependency-file indicator. Run it before enabling new workers. Rolling it back drops the comparison cache. Stop new workers and APIs before a downgrade.

The continuity migration adds owner-authored goals and opt-ins to `insight_accounts.continuity`. The `insight_learning` table stores up to 128 scoped feedback records per account with separate ranking and review consent. It holds references, categories, reasons and timestamps. It omits conversation text, diagnostic logs and provider tokens. Expired records no longer contribute and the scheduler removes them even for paused owners. Deleting a decision cascades to its feedback record. Rollback removes both additions, so preserve the database before downgrading.

### Configure working hours, create a goal and read its forecast

Use a disposable owner account with Insights enabled, outside shadow mode. This example enables planning if needed, replaces the **account-wide** workweek and time zone, and creates a Personal goal. Each write persists independently. The example leaves the changes in place so you can inspect them in **Insights → Goals & learning**.

Install the [Node SDK](./sdks.md#node-quickstart) with support for `updateContinuity`. Set `GAIA_API_URL` to the API root including `/api/v1` and `GAIA_ACCESS_TOKEN` to a short-lived owner session token. The inbox rejects API keys. Save the example as `plan.mts` and run `node plan.mts` on Node 24.

```ts
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';

const endpoint = process.env.GAIA_API_URL;
const token = process.env.GAIA_ACCESS_TOKEN;
if (!endpoint || !token) throw new Error('Set the API URL and owner access token.');

const client = new GaiaFrameworkClient({
  endpoint,
  auth: { credential: { getAccessToken: () => token } },
});
const insights = client.insights;
const status = await insights.status();
if (!status.available || status.shadow || !status.continuityEnabled) {
  throw new Error('This server or account cannot use visible goals.');
}

const prefs = await insights.preferences();
if (!prefs.enabled || prefs.paused || !prefs.reliability) {
  throw new Error('Enable Insights and resume checks on the test account.');
}
if (!prefs.reliability.planning) {
  await insights.update({
    revision: prefs.revision,
    reliability: { ...prefs.reliability, planning: true },
  });
}

// Read again after changing preferences. Both resources share a revision.
const current = await insights.continuity();
if (!current.workSchedule || !current.timeZone) {
  throw new Error('This server does not expose working hours and time zone.');
}
const title = 'Test the release candidate';
if (current.goals.some(goal => goal.title === title)) {
  throw new Error('This example goal already exists.');
}
const scheduled = await insights.updateContinuity({
  action: 'settings',
  revision: current.revision,
  timeZone: 'America/New_York',
  workSchedule: [1, 2, 3, 4, 5].map(day => ({
    day, start: '08:30', end: '16:30',
  })),
});

// Create a Personal goal with two ordered milestones and a UTC target.
const target = new Date(status.serverTime);
target.setUTCDate(target.getUTCDate() + 14);
const created = await insights.updateContinuity({
  action: 'save_goal',
  revision: scheduled.revision,
  title,
  state: 'active',
  targetAt: target.toISOString(),
  steps: [
    { label: 'Build the candidate', done: false, minutes: 90 },
    { label: 'Test the clients', done: false, minutes: 240 },
  ],
});
const goal = created.goals.find(item => item.title === title);
if (!goal) throw new Error('Refresh the goal list before retrying.');

// Keep the goal ID. The estimate can change without an edit to the goal.
const latest = await insights.continuity();
const outlook = latest.situations?.find(item => item.id === goal.id)?.outlook;
if (outlook) {
  console.log(outlook.status, outlook.startBy ?? 'No start estimate', outlook.next);
  console.table(outlook.milestones);
} else {
  console.log('No forecast is available for this goal.');
}
```

For an existing goal, use its ID and the latest revision. This update marks the first manual step complete and keeps the target and estimates. It sends only writable step fields. Append it to the same script to see the revised forecast.

```ts
const saved = latest.goals.find(item => item.id === goal.id);
if (!saved) throw new Error('The goal is no longer available.');
const updated = await insights.updateContinuity({
  action: 'save_goal',
  revision: latest.revision,
  id: saved.id,
  title: saved.title,
  state: saved.state,
  steps: saved.steps.map(({ label, done }, index) => ({
    label, done: index === 0 || done,
  })),
});
const revised = updated.situations?.find(item => item.id === saved.id)?.outlook;
console.log(revised?.startBy, revised?.milestones);
```

For a project or named assistant, pass the same destination to each `continuity()` read and include it in each goal write. On a timeout, check the destination for the saved goal before retrying a create. See [goal updates and forecasts](#goal-updates-and-forecasts) for the difference between omitting and clearing a field.

### Use a reviewed message with the SDK

Use an authenticated Node or browser SDK client as in the [planning example](#configure-working-hours-create-a-goal-and-read-its-forecast). The example takes a mailbox ID, an explicitly selected message ID and a deadline from the owner's form. Render the sender, recipient and deadline before calling `followMail`. A 403 requires checking both the mailbox grant and the Insights source. On 409, reload the sent items and existing watches before offering another attempt. A 422 can mean the thread has changed or the active limit has been reached.

```ts
import type { GaiaFrameworkClient } from '@gaia-framework/node-sdk';

async function followReviewedMessage(
  client: GaiaFrameworkClient,
  provider: 'google' | 'microsoft',
  providerAccountId: string,
  messageId: string,
  reviewedVersion: string,
  expectedEmail: string,
  deadline: Date,
  timeZone: string,
) {
  const page = await client.integrations.searchDesk({
    provider, providerAccountId, source: 'mail', query: 'in:sent',
  });
  const message = page.entries.find(entry => entry.id === messageId);
  if (!message?.version || message.version !== reviewedVersion ||
      message.followUpEmail !== expectedEmail) {
    throw new Error('Select the current sent message and confirm the recipient again.');
  }

  return client.insights.followMail({
    provider, providerAccountId, messageId, version: message.version,
    expectedEmail, dueAt: deadline.toISOString(), timeZone,
  });
}
```

Use `await client.insights.mailFollowUps()` to retrieve `items`. Call `await client.insights.cancelMailFollowUp(id)` only when the owner chooses to stop tracking that item. Creating or cancelling a watch advances the shared Insights preferences revision. Reload preferences before another edit.

### Schedule a private Inbox briefing

The owner can choose **Inbox briefings** in Desk to count recent unread messages in one Gmail or Outlook Inbox. Scheduling uses the same personal Insights, follow-up category and mailbox read permissions as a thread watch. It requires a separate opt-in per mailbox. Up to five mailboxes can have a schedule. Scheduling never starts a voice announcement, model request, notification or automatic action.

The existing Insights worker checks once per eligible local day on its first sweep at or after the selected time. If today's time has passed when the schedule is created, it starts on the next eligible day. A missing clock time during daylight saving moves to the first later sweep. A repeated hour runs once. Missed days are not replayed. `weekdaysOnly` means Monday through Friday in the selected IANA time zone.

Each read requests one page of message IDs for the preceding 12 or 24 hours. The worker retains the latest count and check time without storing IDs, message text or headers. An available result with `partial: true` is a lower bound. Refreshing the list reads saved state without polling the provider. Pausing Insights suspends checks. Removing the source or disabling Insights removes the schedule. A detected mailbox revocation stops its checks, even after reconnection. Remove the old schedule and explicitly create a new one if required.

```ts
import type { GaiaFrameworkClient } from '@gaia-framework/node-sdk';

// Call only after the owner confirms the mailbox and local schedule.
async function scheduleInbox(client: GaiaFrameworkClient, providerAccountId: string) {
  return client.insights.scheduleMailBriefing({
    provider: 'google',
    providerAccountId,
    timeZone: 'America/New_York',
    localTime: '09:00',
    weekdaysOnly: true,
    lookbackHours: 24,
  });
}

async function currentCounts(client: GaiaFrameworkClient) {
  const { items } = await client.insights.mailBriefings();
  return items.map(item => ({
    id: item.id,
    checkedAt: item.checkedAt,
    status: item.status,
    count: item.status === 'available'
      ? (item.partial ? 'At least ' : '') + item.unread
      : undefined,
  }));
}
```

Cancel with `await client.insights.cancelMailBriefing(id)` after an explicit owner choice. Reload preferences after either write. On 409, reload the schedules before trying to create another. If the status is `scheduled`, check the worker, local clock, weekday and opt-in time. `unavailable` means no count can be shown. Check the mailbox grant, Insights source, pause and shadow settings. Temporary outages leave the count unavailable until a successful later scheduled check. Always show `checkedAt` alongside the count so the owner can distinguish yesterday’s result from a current one.

### Read an inbox with the SDK

The browser and Node clients expose `client.insights`. Use `catchUp(scope)`, `acknowledge({ ...scope, checkpoint })` and `quiet({ ...scope, preview })` for the two review views. Use an authenticated owner session. A missing status route on an older deployment means the feature is unavailable. Handle access changes by refetching the item before displaying its evidence. Do not cache private excerpts across accounts or destinations.

```ts
const status = await client.insights.status();
if (status.available && !status.shadow) {
  const preferences = await client.insights.preferences();
  if (preferences.enabled && !preferences.paused) {
    const page = await client.insights.list({ limit: 10 });
    const first = page.items[0];
    if (first) {
      const { evidence } = await client.insights.evidence(first.id);
      // Render the evidence in the owner's private view.
    }
  }
}
```

For a project or named assistant, pass the corresponding `projectId` or `assistantId` to `list`. Send both for a named assistant inside a project. When the owner asks for more, pass the same destination and `after: page.nextCursor` if that cursor is present. For a selected action, call `preview` with the item ID, action and revision. Show the returned description and wait for explicit confirmation before calling `confirm`. If the server reports a conflict, discard the preview and fetch the current item.

## Contextual planning

See [Contextual planning and conversation controls](./contextual-planning.md) for Fresh and on-request chats, working-time estimates, read-only comparisons, outcome evidence and voice interruption handling.
