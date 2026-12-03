import assert from 'node:assert/strict';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

type PaidRequestKind = 'model' | 'search' | 'extract';
interface Reservation { kind: PaidRequestKind; cents: number; at: string }
interface CarryForward { cents: number; at: string; reason: string; sourceSha256: string }
interface Ledger { version: 1; ceilingCents: number; carryForward?: CarryForward; reservations: Reservation[] }

const maximumCeilingCents = 96970;

export async function reserveWebAcceptanceRequest(directory: string, kind: PaidRequestKind,
  ceilingCents = Number(process.env.GAIA_WEB_ACCEPTANCE_CEILING_CENTS ?? 2000),
  cents = kind === 'model' ? 25 : 5): Promise<void> {
  assert(Number.isSafeInteger(ceilingCents) && ceilingCents >= 2000 && ceilingCents <= maximumCeilingCents, 'Invalid explicitly authorized acceptance ceiling');
  assert(isReservationCost(kind, cents), 'Invalid web acceptance reservation cost');
  await mkdir(directory, { recursive: true });

  const lockPath = join(directory, 'budget.lock');
  const deadline = Date.now() + 5000;
  let lock;

  while (!lock) {
    try { lock = await open(lockPath, 'wx'); }
    catch (error) {
      if (!(error instanceof Error && 'code' in error
        && (error.code === 'EEXIST' || (process.platform === 'win32' && error.code === 'EPERM')))) throw error;

      assert(Date.now() < deadline, 'Cannot acquire web acceptance ledger lock; inspect before retrying');
      await delay(25);
    }
  }

  try {
    const ledgerPath = join(directory, 'budget.json');
    const ledger: unknown = await readFile(ledgerPath, 'utf8').then(text => JSON.parse(text)).catch(error => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;

      return { version: 1, ceilingCents: 2000, reservations: [] };
    });

    assertLedger(ledger);

    const reserved = reservedCents(ledger);

    assert(reserved + cents <= ceilingCents, 'Web acceptance reservation ceiling exhausted');
    ledger.ceilingCents = Math.max(ledger.ceilingCents, ceilingCents);
    ledger.reservations.push({ kind, cents, at: new Date().toISOString() });

    const pending = await open(`${ledgerPath}.pending`, 'wx');

    try {
      await pending.writeFile(JSON.stringify(ledger, null, 2));
      await pending.sync();
    } finally { await pending.close(); }

    await rename(`${ledgerPath}.pending`, ledgerPath);
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

function assertLedger(value: unknown): asserts value is Ledger {
  assert(value && typeof value === 'object' && 'version' in value && value.version === 1
    && 'ceilingCents' in value && Number.isSafeInteger(value.ceilingCents)
    && Number(value.ceilingCents) >= 2000 && Number(value.ceilingCents) <= maximumCeilingCents
    && 'reservations' in value && Array.isArray(value.reservations), 'Invalid web acceptance ledger');

  for (const request of value.reservations) {
    assert(request && typeof request === 'object' && ['model', 'search', 'extract'].includes(request.kind)
      && isReservationCost(request.kind, request.cents) && typeof request.at === 'string', 'Invalid web acceptance reservation');
  }

  if ('carryForward' in value) assertCarryForward(value.carryForward);

  const ledger = value as Ledger;

  assert(reservedCents(ledger) <= ledger.ceilingCents, 'Invalid web acceptance ledger total');
}

function isReservationCost(kind: unknown, cents: unknown): boolean {
  return kind === 'model' ? cents === 25 || cents === 50 || cents === 75 : (kind === 'search' || kind === 'extract') && cents === 5;
}

function assertCarryForward(value: unknown): asserts value is CarryForward {
  assert(value && typeof value === 'object'
    && 'cents' in value && Number.isSafeInteger(value.cents)
    && Number(value.cents) >= 0 && Number(value.cents) <= maximumCeilingCents
    && 'at' in value && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at))
    && new Date(value.at).toISOString() === value.at
    && 'reason' in value && typeof value.reason === 'string' && value.reason.trim().length > 0
    && 'sourceSha256' in value && typeof value.sourceSha256 === 'string' && /^[a-f\d]{64}$/i.test(value.sourceSha256),
    'Invalid web acceptance carry-forward');
}

function reservedCents(ledger: Ledger): number {
  return ledger.reservations.reduce((total, request) => total + request.cents, ledger.carryForward?.cents ?? 0);
}
