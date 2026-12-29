# GAIA Code advanced workflow qualification

These are development checks of the local pilot.
See the [operator guide](../../../../../docs/proposals/gaia-code-local.md) for configuration.
The original Calendar results describe an earlier fixture.

## Questions and long conversations

The local pilot ran a real provider session against an isolated repository with synthetic Markdown files.
The agent posted a multiple-choice question, continued reading files, ran checks and used the reply
in the same turn. A repeat submission was rejected. After the review was ready, a separate answer
started exactly one follow-up. Skipping another question left the turn count unchanged.

To exercise automatic compaction without filling a production-size context, the test server used
a trigger of 2.5% and a target of 1.5% of the available input budget. The application defaults
remain unchanged. The provider reduced the working context on turn eight. The task reported
both progress and completion and the next prepared input measured 2,244 tokens. After reopening
the review, the following turn recalled the chosen reply style. The session history remained visible.
Later turns can compact again as GAIA reconstructs the provider input. Large tool results may
be shortened separately without triggering a compaction notice.

The React checks used a paired client and the local server. WinUI, Samsung and the iPhone and
iPad simulators exercised the new controls with controlled responses. Only the React run
verified the complete path through the external model. The SwiftUI desktop build also passed.

## Interactive app preview

The React workbench, WinUI and a physical Android phone opened rendered
documents without starting Chromium. A separate live exercise launched a
saved React/TypeScript project with **Run app**, clicked a counter, entered
text and submitted a form, navigated both ways between pages, reloaded,
scrolled to content below the fold and stopped the app. The saved task
revision remained unchanged. These results concern the PC-hosted guest.
They do not qualify a production identity provider or the Apple client.

The responsive run exercised CSS media queries with the browser viewport
set to the actual pane size. Chrome accepted another interaction after
315 seconds with automatic capture disabled. Five authorized reads kept
the same page active. A separate shared terminal and preview survived
330 seconds, accepted more input and released their containers on close.
WinUI followed pane expansion, narrowing and zoom. The physical Samsung
changed from 360 × 465 to the desktop preset and back without a new guest.
The 30-minute idle expiry used an accelerated timer in a separate check.
An abrupt exit of the owning process also removed its guest.

To repeat the duration test, launch a saved app with an input and a
counter. Type a note, increment the counter, turn automatic capture off
and leave the pane visible for over five minutes. Confirm reads occur
without new captures. Resize to a narrow layout, then interact again.
Both values should survive. Hide the pane and check that its polling
stops. Disconnect and confirm the former lease cannot be reused. Keep
the immutable image available until the last host referencing it stops.

Run the following with the [pinned guest images and browser policy](../../../../../apps/workspace-executor/docker/debug/README.md)
configured on the test host, after building the framework packages.

| Exercise | What to verify |
| --- | --- |
| `node --import tsx --test apps/workspace-executor/docker/debug/web/test/input.test.ts` | Key events, scroll mapping, same-origin history and capture size |
| `node packages/backend-core/test/acceptance/code/storage/terminal-fence.ts` | Authorized reads renew the lease. Rejected reads cannot extend it. Expiry and fencing release the right resources. A shared terminal survives preview attachment. |
| `node packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts --authenticated` | Breakpoints, input, form submission, viewport changes, link navigation and withdrawal of a synthetic API grant |
| `node packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts --vanilla` | TypeScript without React, input handling and operator-approved routes |
| `GAIA_CODE_TEST_LOCAL_BROWSER=1 node --import tsx --test packages/local-agent/src/runtime/CodeWorktree.test.ts` | The signed Local Agent path, focused input and resizing while original working files remain untouched |

## Local distributed drill

The test used two real GAIA API processes, an HTTP router bound to loopback,
a shared PostgreSQL 18 database, Redis 7.4, BullMQ Runs workers, and a separate
coordinator database. The checkout owner and workers used short-lived mutual
TLS credentials. The fixture used disposable Git targets and a live coding
model. No personal checkout or remote repository was changed.

1. Log in through the regular API and exchange a pairing through the Code API.
   The client used one base URL throughout. Verify that a second owner fails
   to acquire the same cluster, a connection without a worker certificate
   fails, and even a trusted worker cannot write against a missing task.
2. Ask the model to read a JavaScript fixture and save a report of the result.
   The new file contained 33. The deliberately broken empty-sum assertion
   returned 1 instead of 0. This is expected negative test evidence.
3. With two separate paired clients and one version, concurrently add a file
   at the same path. One response was 200 and the other 409. A fresh read
   contained only the winner and zero check results for that new revision.
4. With two Runs workers available, launch two separate tasks on the same
   repository. Each task wrote only its assigned Markdown file. Resubmission
   of each original request ID returned its original session.
5. Stop the first worker after those runs settle. Repeat steps 2 and 3 on
   the remaining worker. Both succeeded. This tests worker availability
   between tasks. It does not establish safe mid-tool worker migration.
6. Stop the owner after writes settle. A fresh login returned 200, and Code
   returned 503. Manually restart the owner with the same volume and cluster.
   A new pairing recovered the identical task version, Git revision and
   winning file contents.

Run `node packages/backend-core/test/acceptance/code/workspace/worker-transport.ts`
for the isolated transport subset. It requires built backend-core and OpenSSL.
The two-API drill was manual.

## Split worker and personal chat

A second drill stopped both Windows Runs workers and ran the same GAIA worker
build on a Mac. The APIs, checkout owner, PostgreSQL and Redis remained on
Windows. Private loopback tunnels carried the connections, including the
authenticated worker channel. No checkout directory was mounted on the Mac.

1. Enable chat delegation on the owner, API and worker and opt in to suggestions
   for the test account. Request a coding task in a personal chat. Verify the
   browser receives an editable draft, with no work started.
2. Review the target and instructions, start once, and reload the page.
   Verify one reviewed task and no duplicate. This passed with local workers
   and again with the Mac as the only worker.
3. Repeat the file and concurrent-write checks above with the Mac worker.
   The generated report contained 33, the intended negative test failed,
   and requests with the same version returned 200 and 409.

Use the [deployment instructions](../../../../../docs/proposals/gaia-code-local.md#distributed-apis-and-runs-workers)
to reproduce the topology. A remote worker processes the queue. The owner
still serializes workspace changes. Mid-operation migration, automatic site
failover and distributed status tools remain outside this qualification.

## How to read check results

The target selects the command. Results apply only to the reviewed revision.
Inspect the command and exit status before drawing conclusions from the label.

- The GAIA Example App checkout ran `ln -s acceptanceUrls.ts src/acceptance/acceptanceUrls.js && node --test src/acceptance/acceptanceUrls.test.ts`.
  The temporary link allows the compiled-style import in the isolated copy.
  Two tests verified trailing slash removal without losing the API prefix
  and safe Run or approval IDs that stay within a single path segment.
- The Metrics checkout ran `node --test`. Its intentional empty-sum regression
  returned 1 where the test expected 0. Some distributed fixtures used the
  Example App label with this synthetic checkout.
- `node --check hello.js` in the syntax fixture checked parsing only.
  Editing, restoring or rebasing invalidates earlier results.

## Earlier pilot qualification

Run `node packages/backend-core/test/acceptance/code/debugger/debug-adapters.ts`
after building backend-core and setting the immutable debug image described
in the operator guide. The fixture launches both adapters in a disposable
container. It checks fragmented and coalesced protocol frames, entry,
verified breakpoints, stack and locals, clearing a breakpoint, stepping
over a line, stepping into a function, reading its argument, stepping out,
completion, pause and stop. Program output that resembles a debugger prompt
cannot set the current frame.

| Area | Observed | Boundary |
| --- | --- | --- |
| Linked tasks | Restart resumed only the pending check with the original ID. Distinct tasks retained separate checkouts. | No shared transcript or automatic integration of peer changes. |
| Git | The web client saved a resolved text conflict and applied a branch rebase. An independent client read back the selected content and verified that old checks were cleared. Real Git tests replayed two commits with rename and binary decisions and rejected stale input. | Managed, clean, unpublished linear branches only. Whole-file choices for binary and rename conflicts. No forced publication. |
| Debugger | Python debugpy and Node.js js-debug both reported the expected local value 30 and continued to output 33. Both interrupted and stopped a running loop. | Opt-in managed shell image. Breakpoints in the selected script, top-frame locals, no arbitrary evaluation. |
| Extensions and routines | Three isolated browser capture sizes. Revocation interrupted a running extension and prevented another invocation. Prerequisite checks gated a dependent run and retained downstream failure. | Static guest captures and operator-configured routines. |
| Web | Live pairing, Node.js debugging at desktop and phone widths, source restoration after switching terminal modes, save, checks, failure details, revision comparison and terminal exercises. 13 frontend tests and 52 focused backend and route tests passed. | Distributed browser checks covered chat delegation. Other UI exercises used the combined preview. |
| Windows | 240 SDK tests, 54 app tests and isolated WinUI fixtures. Live SDK exercised Python and Node.js breakpoints, variables, clean disconnect and current-branch rebase preview. | Live WinUI launch with a disposable pairing was blocked by automatic approval review. |
| Apple | Swift SDK suite with 33 skips. Mac, iPhone and iPad UI exercises with controlled responses. Physical iPhone and iPad SwiftUI tests used the paired Xcode tunnel and app-container relay. Both verified Python line 3 with value 10, Node.js line 2 with count 30, a current rebase preview, lease closure and grant revocation. | Rebase application and merge saves used controlled responses. A temporary wrapper failed at exit on a CRLF line. Both Xcode results were independently verified with xcresulttool. |
| Android | 95 JVM tests, lint and Detekt. Physical Samsung and tablet emulator exercised Python and Node.js debugging, comparison, merge drafts and browser evidence. Samsung reached the live rebase confirmation. | Rebase application and merge saves used synthetic responses. |
| Installation | Hosted macOS Installer upgrade, rollback and removal. Linux x86-64 package cycles in Debian 12/13, Ubuntu 24.04, Fedora 45 and Alpine containers. Native Debian 12 ARM64 container package cycle. Real login, logout, second login and disable in a Debian 12 x86-64 QEMU guest. | No production signing, ARM64 login test or Windows Sandbox qualification. |

## Expanded debugger and installer qualification

See the [debugger operator guide](../../../../../apps/workspace-executor/docker/debug/README.md)
for optional images, launch profiles and commands to reproduce the integration checks.

| Surface | Verified in the expanded pilot | Limits |
| --- | --- | --- |
| Execution | Node.js, Python, TypeScript, Chromium, .NET Debug and Release, Go, C/C++, Rust and Java paused in actual isolated processes. Test runners were exercised for Node.js, Python, TypeScript, .NET, Go and Rust. The separate TypeScript image worked without Chromium. | Installed profiles and individual adapter capabilities determine available actions. Optimized code can hide values. |
| Agent | With per-turn consent the coding model inspected a paused React component, changed only the requested TSX file and collected before and after captures. The rendered value changed from 3 to 4. The Assistant and a target without agent debugging were denied. | The fixture's configured check only verified JavaScript syntax. Browser verification was a separate observation. |
| Web | Desktop and narrow layouts, light and dark themes, Chromium source mapping and interaction, project discovery and an ASP.NET Core executable paused inside its referenced library. 14 frontend and 52 focused backend tests passed. | Local isolated preview. No external services needed by the guest application. |
| Local Agent and worker | Approved local worktree debugging with Python, denied replay and missing authorization, worker transport with mutual TLS, stack inspection and rejection of a mismatched run. | Local debugging uses the host's Docker service. No arbitrary host process attachment. |
| Windows | 257 SDK tests, 2,676 Assistant tests and 56 Code tests. The SDK exercised live merge and rebase application and all ten debugging profiles. Controlled WinUI fixtures exercised the views. | Live WinUI pairing was blocked by automatic approval review. After an image refresh the .NET Release retry paused on the first executable line and completed stop, lease closure and revocation. |
| Android | 92 JVM tests, lint, phone and tablet UI exercises. The emulator used all ten profiles, including browser interaction. Live Git tests saved a merge and applied a rebase against disposable repositories. | No physical phone run of these changes. |
| Apple | 76 focused tests with the portable Swift subset and three scope checks. SwiftUI changes reviewed in source. | Xcode build, live merge and rebase, device and Mac UI tests pending for this revision. |
| Windows Sandbox | Both desktop and Local Agent packages exercised install, upgrade, downgrade rejection, rollback after an induced upgrade failure, uninstall and preservation of independent data. | The transaction run covered 0.2.6 through 0.2.8. The later 0.2.9 UI package was inspected separately. |

### Project launch and device follow-up

This pass extends the baseline matrix above. All 20 execution cases across ten profiles passed. The signed Local Agent test exercised both Python and Chromium. Web lint, the production build and 15 web tests passed. The live web client restored the selected TSX frame and line after switching to the interactive terminal and back.

- Browser launches verified Chromium sandbox status before visiting the app. A Vite project stopped in a separate TSX component, called an operator-mapped loopback JSON service and updated its rendered count on click. The test rejected a POST and an unmapped query. The actual GAIA Code web app also paused in Access.tsx using its own HTML entry. A model-driven run on an isolated copy changed the heading and captured the before and after views. Its project check only asserted that the HTML entry existed.
- Windows passed 259 SDK and 62 app tests. The separate local desktop flow launched a real unpackaged WinUI test application, attached to its own approved process, stopped inside a dispatcher timer, inspected locals, stepped and detached. The window remained usable after detach. A changed executable invalidated approval. Credentialed WinUI pairing remains unverified.
- In Windows Sandbox, the Code installer upgraded 0.2.9 to 0.2.10 and refused a downgrade. A deliberately failing 0.2.11 package rolled back to the working 0.2.10 installation. Startup and payload verification passed, followed by removal with sibling data intact.
- A physical Android 17 phone passed 15 live scenarios, including all ten debugger profiles, project breakpoints in Vite and .NET, the GAIA Code workbench, a real merge save and a verified rebase. Thirteen controlled UI tests ran separately. App and SDK unit tests passed (37 and 49).
- The Swift SDK exercised Chromium, conflict resolution, rebase and post-rewrite checks on Mac, iPhone and iPad. The Mac additionally exercised the separate source field with Vite and .NET. Mac app tests passed (24). The Swift suite passed 271 tests with 33 skips. Both simulator form factors passed the updated workspace tests. On each physical device, six controlled workspace tests and three editor checks passed. Protected drafts survived termination and cleared after saving. Both 90-second background checks preserved the draft but skipped the suspension verdict because iOS never reported a suspended process.

Trusted distribution signing, ARM64 systemd login and independent-site failover remain separate qualification tasks.

### Client review and pairing follow-up

- A local QA deployment behind an HTTPS tunnel served the Assistant pairing page. The Apple SDK on a separate Mac exchanged a single-use code, read four targets and opened a saved session review before disconnecting. This used an isolated account. It does not qualify a production identity policy.
- A managed checks routine created a review of a responsive HTML fixture. Three isolated Chromium extensions measured 390, 820 and 1440 CSS pixels. Content width matched each viewport. The file-presence check alone cannot establish this. The Apple UI tests separately cover a page wider than its test viewport and a page that fits.
- The Swift package passed 273 tests with 33 external skips. The Mac app passed 25 tests. iPhone and iPad simulator runs covered pairing validation, conversation navigation, debugger and viewport reporting. Physical-device results above predate this UI polish.
- The latest Android review exercised JVM tests, lint and Android 17 emulator checks. The prior physical phone checks covered the previous build.
- Windows passed 260 SDK tests, 2676 Assistant tests and 63 Code tests. Version 0.2.13 passed payload, upgrade-rule and window startup checks.

### Installed upgrade and Android to Windows handoff

- Windows Sandbox installed 0.2.10 and upgraded to 0.2.13. Reinstalling 0.2.10 was rejected. The deliberately mismatched 0.2.14 fixture failed its startup check with exit code 41. Windows Installer restored 0.2.13. The installed product, shortcut, registry version, all 528 payload files and startup probe passed after rollback. Uninstall removed Code Preview while preserving synthetic sibling data. This was an unsigned package test.
- The Android 17 API 37 phone emulator passed 15 managed checks against live QA servers across multiple runs. These covered ten debugger profiles, the GAIA Code frontend, a Vite component, a .NET project, a merge save and a whole-branch rebase. Interrupted ADB runs were repeated. The standalone browser check used the original fixture with the value 3, separate from the edited fixture showing 4.
- Android resolved a real text conflict in a disposable repository. After checks and a local commit, Android replayed the commit onto a changed upstream branch. Verification confirmed the new base and commit, the resolved file, a clean upstream working tree and passing checks. Nothing was pushed.
- The SDK and shared workbench view model from the verified Windows payload opened the same review, matched the new commit and file, compared the revision range, rejected an older session version and disconnected. This checks data and presentation state. Interactive Windows pairing still requires a separate UI test.
