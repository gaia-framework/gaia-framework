---
name: setup-gaia-code
description: Install, build, pair or troubleshoot GAIA Code in Assistant, the web workbench (code-frontend), Windows, Android, iOS, iPadOS or macOS. Use for client setup, missing repositories and first-task verification.
---

# Set up GAIA Code

Identify the requested client, device, server and workspace. Distinguish the Code page in Assistant from the standalone app. Inspect what is installed and reuse working pairings. For multiple clients, finish and verify one connection before issuing the next code. Follow the [setup guide](../../../docs/docs/using-gaia/gaia-code/overview.md) from the matching Framework revision.

## Establish access

- **Existing server.** Check the signed-in account and the response to `GET /api/v1/code/capabilities` through the client's authenticated connection. Inspect only the relevant flags and target names. Keep credentials, one-time codes and raw responses out of chat, logs and screenshots.
- **New server.** Follow [server configuration](../../../docs/docs/using-gaia/gaia-code/server.md). Start with one active Code owner, a tool-capable model and a disposable repository approved for that account. Keep `GAIA_CODE_CONFIG` outside the checkout. Choose a managed checkout or a [paired Local Agent](../../../docs/docs/using-gaia/gaia-code/server.md#work-on-a-repository-through-a-paired-local-agent) according to where the repository lives. Preserve existing grants and confirm the scope before changing a shared server.
- **Assistant web.** Sign in normally. Check the served runtime configuration for `VITE_GAIA_CODE_PREVIEW=true` and confirm `canReview` in the capabilities response. The flag makes the UI available to eligible users. The server controls access.

## Prepare the requested client

Use the matching guide for the user's device. If the client already opens, skip installation. For setup from source, build the selected revision with its own SDK pin. Keep the user's existing checkouts, drafts and offline reviews intact.

| Client | Installation and connection check |
| --- | --- |
| [Web workbench](../../../apps/code-frontend/docs/development.md) | Use the deployed workbench or [run code-frontend](references/web.md). Verify **New task** and the repository selector. |
| [Windows](https://github.com/gaia-framework/gaia-code-windows) | [Install the MSI or build WinUI](references/windows.md). Enter the HTTPS endpoint ending in `/api/v1`. Check **New session → Repository**. |
| [Android phone or tablet](https://github.com/gaia-framework/gaia-code-android) | [Install the APK or build with Gradle](references/android.md). Use the HTTPS origin or its `/api/v1` endpoint. Check **New task → Repository and host**. |
| [iPhone, iPad or Mac](https://github.com/gaia-framework/gaia-code-apple) | [Choose the Apple distribution or Xcode destination](references/apple.md). Use the HTTPS endpoint ending in `/api/v1`. Check **New session → Repository**. |

For native installs, check the selected release's attached files. A tag or source archive alone does not provide an installer. When building from source, use the requested tag or branch in a fresh directory. Follow the checked-out project's build guide if its requirements differ. Never switch a shared SDK checkout to another revision.

## Pair a standalone client

1. Open the client first. For a physical phone or tablet, use an address reachable from that device with a trusted certificate. Loopback points to the device. For web, use **Sign in with GAIA** when both origins are trusted or use one-time pairing.
2. Use a Code-enabled Assistant version and check `canPair` on the issuing account. In Assistant web choose **Code → Devices → Pair GAIA Code**. Other supported issuers are Windows Assistant **Code → Pair GAIA Code**, Android Assistant **More → Code → Pair → Get pairing code**, and iPhone or iPad Assistant **More → Code → Pair app → Create pairing code**.
3. Complete any required sign-in challenge. Leave optional desktop access off unless requested. Enter the one-time code directly in **Pairing code** on the intended client and choose **Connect** before the displayed deadline. Generating another code invalidates the previous unused one.
4. Verify the account, repository, host and base branch. Pairing uses the account's existing grants. For optional features, see [Chrome access](../../../docs/docs/using-gaia/gaia-code/chrome.md) and [voice calls](../../../docs/docs/using-gaia/gaia-code/speech.md).

## Diagnose the first failing step

- **Missing Code or failed sign-in.** Check the API route and active owner's configuration for a 404, the session for a 401, and the account grant or requested sign-in strength for a 403. For popup sign-in, compare both configured origins including scheme and port. See [access and reconnection](../../../docs/docs/using-gaia/gaia-code/server.md#access-and-reconnection).
- **No repositories.** Use the platform’s creation screen above. Empty history can be normal, and review-only users may have no creation control. Check `canCreate`, `targets` and the grant for the same GAIA user ID. If the target appears but cannot start, check branch, source access and host readiness before changing credentials.
- **Lost progress.** Reopen the existing task before retrying. Check that all Code requests reach the same active owner.

## Verify the result

For a connection-only check, stop after verifying capabilities and the target picker or authorized read-only access. A new task can send source to the model and run the configured check even when the instructions request no edits.

When execution is authorized, choose a disposable target safe for that check. Ask “Find the test command in the README, cite the section and leave files unchanged.” Inspect **Worked for**, compare the answer with the source, check **Changes** and reopen the same task. Report the client, what worked, any check that ran and what remains unverified.
