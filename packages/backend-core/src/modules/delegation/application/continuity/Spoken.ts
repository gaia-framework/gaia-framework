import { randomUUID, createHash } from 'node:crypto';
import type { VoiceRequest } from '../../../proactive-intelligence/application/continuity/SpokenBriefing.js';
import type { DelegationService } from '../DelegationService.js';
import { external, outcomeConcern, type Assignment } from '../../domain/Assignment.js';
import { matches, type Repository } from './Repository.js';
import { enabled, noticeId } from './Notices.js';

type Reserve = (key: string, current: () => Promise<boolean>) => Promise<boolean>;
export interface Offer {
  announcement: string | null;
  briefing?: string;
  offerId?: string;
  count?: number;
}
const none: Offer = { announcement: null };
const digest = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');

function progress(a: Assignment) {
  if (outcomeConcern(a) || a.status === 'uncertain') return ' Check the evidence in Activity before continuing.';
  const verified = a.steps.filter((s) => s.status === 'verified' && s.verifiedAt && external(s)).length;
  const confirmed = a.steps.filter((s) => s.status === 'confirmed').length;
  const proof = verified ? ' I verified ' + verified + ' of ' + a.steps.length + ' steps.' : '';
  const owner = confirmed ? ' You confirmed ' + confirmed + (confirmed === 1 ? ' step.' : ' steps.') : '';
  const next = a.steps.find((s) => s.status !== 'verified' && s.status !== 'confirmed');
  if (next?.status === 'blocked' || next?.status === 'failed')
    return proof + owner + ' A step needs review in Activity.';
  if (a.status === 'waiting' && next?.kind === 'manual')
    return proof + owner + ' A step is waiting for your confirmation in Activity.';
  return proof + owner + ' Open Activity to review the evidence.';
}

function spokenStatus(a: Assignment) {
  if (outcomeConcern(a)) return 'needs another check';
  if (a.status === 'uncertain') return 'has an unconfirmed result';
  if (a.status === 'completed') return 'is complete';
  return 'needs your attention';
}

export async function spoken(
  store: Repository,
  app: DelegationService,
  owner: string,
  call: VoiceRequest,
  epoch: number,
  reserve: Reserve,
  clock: () => number,
): Promise<Offer> {
  if (!app.capabilities.enabled) return none;
  const data = await store.read(owner, {});
  if (data.alerts === 'inbox') return none;
  const age = clock() - 86400000;
  const eligible = (a: Assignment) =>
    matches({}, a) &&
    enabled(data, a) &&
    Date.parse(a.events[0]?.at ?? a.updatedAt) > age &&
    !!noticeId(owner, a);
  const [row] = await app.recent(owner, eligible);
  if (!row) return none;
  const a = await app.read(owner, row.id);
  const key = noticeId(owner, a);
  if (!key || !eligible(a)) return none;
  const seal = digest([call.conversationId, call.sessionId, epoch, data.revision, a.revision, key]);
  const current = async () =>
    (await store.read(owner, {})).revision === data.revision &&
    (await app.read(owner, a.id)).revision === a.revision;
  if ('offerId' in call) {
    if (
      !(await store.consume(owner, call.offerId, seal, clock())) ||
      call.answer !== 'accept' ||
      !(await current())
    )
      return none;
    const title = a.objective
      .replace(/https?:\/\/\S+/gi, 'link in Activity')
      .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
      .slice(0, 135);
    const status = spokenStatus(a);
    return {
      announcement: null,
      briefing: 'Your assignment “' + title + '” ' + status + '.' + progress(a),
    };
  }
  if (!(await reserve(key, current))) return none;
  const offerId = randomUUID();
  await store.offer(owner, offerId, seal, clock() + 60000);
  return { announcement: 'I have a short briefing for you. Would you like to hear it?', offerId, count: 1 };
}
