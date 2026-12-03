---
sidebar_position: 16
---

# Instructions

GAIA stores instruction text in one user-owned record and lets the owning aggregate hold the
reference. The normalized table contains only `id`, `userId`, `content`, `createdAt`, and
`updatedAt`. Assistants use `assistants.instructionsId`. Conversations use
`conversations.instructionsId` for stable thread personalization. User personalization uses
`user_preferences.customInstructionsId`. Projects use `projects.instructionsId`.

Assistant, conversation and project responses expose a hydrated `instructions` string. Instruction
IDs are persistence details, except for the existing Assistant compatibility field. There is no
generic public instruction API and callers never submit an instruction owner ID.

## Conversation Snapshots

Conversation creation snapshots explicit thread customization or the authenticated user's current
global personalization. Assistant identity remains owned by the Assistant and is loaded when an
invocation is prepared. Changing an Assistant therefore affects future Runs in existing bound
conversations, while changing user-global personalization does not rewrite an existing thread.

Invocation resolution is centralized in this order:

1. load the current Assistant identity when the conversation is Assistant-bound;
2. select rendered Prompt, explicit request, Conversation, or eligible user-global customization;
3. load the current owned Project instructions when the conversation belongs to a project;
4. compose Assistant identity, Project instructions, then the selected customization. If neither
   Assistant identity nor customization exists, retain the bundled framework default before the
   Project instructions.

Project instructions are an additional context layer, not a replacement for Assistant identity or
conversation personalization. This ordering does not create separate provider instruction roles or
guarantee how a model resolves contradictory text. Moving a conversation changes the project layer
for its next invocation; it does not copy project instructions into the conversation record.

Bounded memory context is appended only after this base is resolved. Runs persist the final
provider-neutral string, so retries and recovery keep the original behavior even if the Assistant
or Project is edited later.

In a Project-only chat, GAIA limits memory, chat recall and Knowledge retrieval to that project.
An ordinary chat or a Default project can retrieve Personal material and material from the
user's Default projects. Choosing an Assistant does not change those boundaries.
See [Projects](../guides/projects.md#retrieval-modes) for scope and lifecycle behavior.

Prompt templates remain separate reusable inputs. Rendering a Prompt may supply invocation or
conversation instructions, but it does not create a Prompt-to-instruction association.

## User Personalization API

Authenticated clients manage account-level customization with:

```text
GET /api/v1/users/me/preferences/instructions
PUT /api/v1/users/me/preferences/instructions
```

The update body is `{ "instructions": string | null }`. Whitespace-only text is normalized to
`null`. The response contains the hydrated value and its ISO `updatedAt` timestamp. Realtime clients
send `useUserInstructions: true` when the canonical server value should apply; they do not send a
browser-local copy.

## Persistence Schema

The initial migration history creates normalized instruction ownership directly. The instruction
table is created after users and before its owning aggregates so every reference has a database
foreign key from the first installation. GAIA does not retain a polymorphic instruction target or
a legacy normalization migration.
