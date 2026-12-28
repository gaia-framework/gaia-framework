# CODE-001 qualification record

For the later managed and distributed pilot, see [Phase 8 qualification](PHASE-8.md). The results below cover the original Calendar exercise.

Local exercise on 23 December 2026 from Framework develop at `6bdf32d4`. All data, including the Git repository, was disposable. No product release, public endpoint or production credentials were placed in the workspace.

## Live model and retained checkout

The ordinary GAIA Run service called OpenAI GPT-6 Luna. The test profile supplied one tool, `calendar_checkout`, with three actions. The model received the failing example and wrote a replacement date expression within a prescribed syntax. The backend parsed that expression, then sent it to the isolated executor. This was a constrained coding task. There was no arbitrary source editing, shell or network tool in the model's tool list.

| Stage | Observed result |
| --- | --- |
| Initial state | Executor digest `sha256:caa352f0660c69a9b4e63e58847b32b5bf3b0356c3291c972a5286416f617db4`. Git branch develop, no remotes, two tracked files. |
| Run A | The January assertion failed with UTC date slicing. The model changed only calendar.js. Winter and summer checks passed. Storage remained when compute stopped. |
| Run B | A new runner attached the same storage and private conversation. The identical uncommitted patch and base passed again. |
| Second client | A duplicate request returned the stored result. A stale new request was refused. The private conversation contained two completed Runs before optional browser reruns. |
| Isolation | Personal messages could not read the private transcript, Run or workspace. A competing writer and an unrelated conversation failed. The outgoing model request check found neither the personal marker nor other tools. |
| Browser | The local workbench showed the original failure and passing check. Rerunning a fixed check used the fixture provider and a new Docker process. Reloading during execution preserved the result. The download contained the review, without the personal note. |

The [review snapshot](./fixtures/review.v1.json) preserves the actual base, revision, diff and test output. Its public session identifier is replaced with an example UUID. Treat imported results as unverified display data. They grant no authority.

## Coexistence sample

One before/during pair on the isolated backend, in milliseconds. These are observations with warm-up and scheduler noise. They do not establish a performance budget, percentile or regression threshold.

| Probe | Before | During Run A |
| --- | ---: | ---: |
| Synthetic personal Run, fixture provider | 153 | 45 |
| Scheduled reminder observed in the personal transcript | 3612 | 3713 |
| List conversations | 21 | 5 |
| List notifications | 16 | 5 |
| List voice models | 19 | 7 |
| Voice connection ready | 1129 | 802 |
| First non-silent audio from synthetic input start | 1844 | 2060 |

The reminder completed once in the original visible chat. The probes ran while the workspace was attached and Run A was waiting at a controlled barrier. This checks concurrent service availability, not sustained load. Voice used synthesized input and did not measure time from the end of a human utterance.

## Recovery and permissions

- The deterministic provider outage failed a separate Run without starting a workspace. A second Docker test changed the file before repair and confirmed that the precondition rejected the stale edit without overwriting it.
- A paired local agent read the approved folder on the Windows host. A write was refused. The Windows helper experiment authenticated two known child processes, refused a third and stayed alive after one disconnected. Signed package identity and independent installation remain future work.
- Separate recovery tests covered backend restart during approval, uncertain command outcomes and interrupted batches. A reopened pilot journal preserved pending decisions and prevented replay. The full Code service and executor were not restarted together.
- Workspace recovery passed 11 tests. Long real-time renewal, desktop VNC rotation and two old-image upgrade tests were not exercised.

## Client boundaries

Web, Windows, Android and Apple Assistant clients have a gated session manager. Their request flows were checked with controlled responses. No production Code API exists in this pilot. The web review host permits only the synthetic Calendar session and a bounded fixed rerun. The independent WinUI and SwiftUI apps read offline snapshots. Phone and tablet renders used imported evidence. The Mac render used an offscreen SwiftUI harness. These tests do not certify production authentication, interactive file selection, personal history isolation across every search surface, Git publication, or agent installation.

## Local regression results

| Suite | Passed | Skipped or pending |
| --- | ---: | ---: |
| Backend Mocha | 13,425 | 30 |
| Backend native test runner | 95 | 60 |
| React Assistant | 3,294 | 4 |
| Core, browser, Node and private preview SDKs | 327 | 0 |
| Code journal, policy, Docker and browser checks | 6 | 0 |
| Windows desktop and SDK | 2,828 | 0 |
| Swift SDK | 201 | 33 |

Android passed nine focused JVM tests and four Compose runs on disposable API 37 phone and tablet emulators. Both web applications built successfully. A negative build probe rejected a lazy import of the standalone workbench into Assistant. The first backend run hit a FLAC timeout and flagged an experimental SDK route. After moving the client into a private preview package, the full rerun passed both tests without changing the timeout. These are local results. CI and signed release builds were outside this exercise.
