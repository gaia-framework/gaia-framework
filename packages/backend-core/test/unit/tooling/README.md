# Qualification helper unit tests

These provider-free tests protect the rules used by optional acceptance campaigns.
They do not run those campaigns. Keep them separate from application behavior tests
and from helper checks that actually use files, sockets, SQLite or subprocesses.

| Directory | Responsibility |
| --- | --- |
| `autonomous/` | Bounded campaign configuration, state and workload policy |
| `environment/` | Safe environment, auth inputs, socket routing and command journals |
| `media/` | Audio/media worker messages and coverage interpretation |
| `providers/` | Provider acceptance prerequisites and media request policy |
| `runs/` | Retention scenarios, context windows and qualification policy |
| `subagents/` | Fixture selection, cleanup ownership, joins and longevity bounds |

Tests for independent fences remain useful: removing them can make a later live
qualification unsafe or misreport its result even when the application tests pass.
Prefer deleting a test only when its invariant is obsolete or demonstrably covered
at the same boundary by another retained test. Count alone is not a deletion criterion.

Discovery is recursive through the normal `test:unit` command. Related I/O checks
live in `test/integration/tooling/`, using the same responsibility folders.
