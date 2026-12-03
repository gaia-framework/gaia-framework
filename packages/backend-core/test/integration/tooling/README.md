# Qualification helper integration tests

These checks use disposable local files, databases, sockets or subprocesses to
validate qualification tooling. They do not contact paid providers or execute an
endurance campaign. The normal `test:integration` command discovers them recursively.

The folders follow the unit helper layout: `autonomous`, `environment`, `media`,
`providers`, `runs` and `subagents`. Keep a check here when its assertion depends on
real I/O (for example, an atomic request ledger or an owned-process cleanup receipt).
Pure policy checks belong under `test/unit/tooling/` instead.

Maintained longevity file names describe the scenario as `SubagentLongevity`.
Stored execution compatibility flags and historical frozen campaign references are
not renamed: those describe the evidence or protocol that existed at the time.
