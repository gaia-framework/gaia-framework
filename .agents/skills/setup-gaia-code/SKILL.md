---
name: setup-gaia-code
description: Set up or troubleshoot GAIA Code in Assistant or the standalone web, Android, Apple and Windows clients. Use for first-time setup, connecting a client to an existing server, device pairing, missing repositories or verifying a first coding task.
---

# Set up GAIA Code

Identify the requested client, server and workspace. Check their versions before choosing commands. If a server or pairing already works, reuse it. Follow the [setup guide](../../../docs/docs/using-gaia/gaia-code/overview.md) from the matching Framework revision.

## Establish access

- **Existing server.** Check the signed-in account and the response to `GET /api/v1/code/capabilities` through the client's authenticated connection. Inspect only the relevant flags and target names. Keep credentials, one-time codes and raw responses out of chat, logs and screenshots.
- **New server.** Follow [server configuration](../../../docs/docs/using-gaia/gaia-code/server.md). Start with one active Code owner, a tool-capable model and a disposable repository approved for that account. Keep `GAIA_CODE_CONFIG` outside the checkout. Choose a managed checkout or a [paired Local Agent](../../../docs/docs/using-gaia/gaia-code/server.md#work-on-a-repository-through-a-paired-local-agent) according to where the repository lives. Preserve existing grants and confirm the scope before changing a shared server.
- **Assistant web.** Sign in normally. Check the served runtime configuration for `VITE_GAIA_CODE_PREVIEW=true` and confirm `canReview` in the capabilities response. The flag makes the UI available to eligible users. The server controls access.

## Connect a standalone client

Use the requested platform's verified release if available. For source builds, follow its development guide in the target revision and use an isolated checkout for a pinned SDK.

| Client | Setup detail |
| --- | --- |
| [Web workbench](../../../apps/code-frontend/docs/development.md) | Follow the [source setup](../../../docs/docs/using-gaia/gaia-code/overview.md#2-start-the-web-workbench) or use the deployed workbench. At startup Vite reads `GAIA_CODE_UPSTREAM` and the container reads `CODE_API_ORIGIN`. Both take the trusted backend origin **without** `/api/v1`. |
| [Android](https://github.com/gaia-framework/gaia-code-android) | Use the HTTPS server origin or its `/api/v1` endpoint. Source builds use `gradle/code-sdk-revision.txt`. |
| [iPhone, iPad and Mac](https://github.com/gaia-framework/gaia-code-apple) | Use the HTTPS API endpoint ending in `/api/v1`. Xcode resolves the sibling `ios` checkout at `SDK_REVISION`. |
| [Windows](https://github.com/gaia-framework/gaia-code-windows) | Use the HTTPS API endpoint ending in `/api/v1`. Follow `docs/development.md` for the matching Gaia.Sdk source and package version. |

1. Reuse a working pairing. Protect prompts and unsaved buffers before restarting or reloading the web client. Disconnecting Android can remove encrypted drafts. Save any offline review before switching workspaces. For a new web session, use **Sign in with GAIA** when both origins are trusted, or use one-time pairing.
2. For a new code, choose **Code → Devices → Pair GAIA Code** in Assistant web or **Code → Pair GAIA Code** in Windows Assistant. If prompted, sign in again with the required factor or passkey. Enter the code on the intended client using the issuing server before the displayed deadline. A new code invalidates the previous unused one. Leave optional desktop access off unless requested.
3. Confirm the account, repository, host and base branch. A client pairing uses the account's existing grants. For optional features, see [Chrome access](../../../docs/docs/using-gaia/gaia-code/chrome.md) and [voice calls](../../../docs/docs/using-gaia/gaia-code/speech.md).

## Diagnose the first failing step

- **Missing Code or failed sign-in.** Check the API route and active owner's configuration for a 404, the session for a 401, and the account grant or requested sign-in strength for a 403. For popup sign-in, compare both configured origins including scheme and port. See [access and reconnection](../../../docs/docs/using-gaia/gaia-code/server.md#access-and-reconnection).
- **No repositories.** Look in **New task**. An empty history can be normal. Check `canCreate`, `targets` and the grant for the same GAIA user ID. If the target appears but cannot start, check branch, source access and host readiness before changing credentials.
- **Lost progress.** Reopen the existing task before retrying. Check that all Code requests reach the same active owner.

## Verify the result

For a connection-only check, stop after verifying capabilities and the target picker. A new task can send source to the model and run the configured check even when the instructions request no edits.

When execution is authorized, choose a disposable target safe for that check. Ask “Find the test command in the README, cite the section and leave files unchanged.” Inspect **Worked for**, compare the answer with the source, check **Changes** and reopen the same task. Report the client, what worked, any check that ran and what remains unverified.
