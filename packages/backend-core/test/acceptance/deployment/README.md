# Disposable subagent deployment campaign

Run the maintained acceptance with Node 24.22.1 and built backend dependencies:

```powershell
$env:GAIA_RUN_SUBAGENT_DEPLOYMENT_ACCEPTANCE='true'
$env:GAIA_SUBAGENT_SOAK_DURATION_MS='14400000'
corepack yarn workspace @gaia-framework/backend-core exec mocha --import=tsx --no-config test/acceptance/deployment/SubagentDeployment.acceptance.ts
```

Use `GAIA_SUBAGENT_SOAK_DURATION_MS=1000` and `GAIA_SUBAGENT_SOAK_HOLD_MS=0`
for one complete short cohort. This validates scenarios but does not establish an
hours-long soak. Long campaigns retain the existing 30-second full-cohort hold
and run at most one cohort per minute; scenarios may make a cohort take longer.

Every cohort holds 100 controlled-provider child calls across five separately
authenticated users and ten parents, verifies a queued 101st child and ordinary
Run responsiveness, joins canonical results and releases root reservations.
The first cohort measures a real production lease renewal and replaces a whole
worker after a committed join claim. All three workers use the production
60-second lease and 30-second recovery interval.

Two authenticated users then enter progress cohorts together. Each reuses one
worker under a later parent without resupplying its remembered marker. Their
three-child groups release first reports together, then one second report and
two more together. Assertions verify assignment attribution, inline saved
updates, unique stable report replay, and waiting for every child. The first
cohort also replaces an actual child execution owner while reports are durable
and work remains held, requiring recovery on a current owned replica without
duplicate reports or child admissions. Separate reporting parents are cancelled;
all their children must settle, counters return to zero, and late assignments
must receive definite closed-parent rejection. The reporting users rotate across
cohorts. Each full round therefore checks 117 child Runs, including six cancelled
children and twenty-two reports: four retained-assignment reports, twelve
concurrent reports and six reports before cancellation.

Browser sessions use normal login/refresh without lifetime overrides. Long runs
require every session to rotate beyond its initial forced refresh. Campaign
checkpoints distinguish those later rotations and report the current phase.

The fixture creates only disposable loopback PostgreSQL/Redis/collector resources
and controlled providers. It does not contact paid inference providers or change
normal application services, accounts or configuration. Exact resource names,
process identities, phase checkpoints and sanitized telemetry remain in its
private temporary diagnostics directory. Failures retain bounded current-phase
Run diagnostics; cleanup releases owned progress gates before disposing workers
and exact owned containers. A running checkpoint is not a successful soak.
