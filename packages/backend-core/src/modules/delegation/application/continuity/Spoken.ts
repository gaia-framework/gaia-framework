import { randomUUID, createHash } from 'node:crypto';
import type { VoiceRequest } from '../../../proactive-intelligence/application/continuity/SpokenBriefing.js';
import type { DelegationService } from '../DelegationService.js';
import type { Assignment } from '../../domain/Assignment.js';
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
    const status = a.auditWarning
      ? 'needs another check'
      : a.status === 'uncertain'
        ? 'has an unconfirmed result'
        : a.status === 'completed'
          ? 'is complete'
          : 'needs your attention';
    return {
      announcement: null,
      briefing: 'Your assignment “' + title + '” ' + status + '. Open Activity to review the evidence.',
    };
  }
  if (!(await reserve(key, current))) return none;
  const offerId = randomUUID();
  await store.offer(owner, offerId, seal, clock() + 60000);
  return { announcement: 'I have a short briefing for you. Would you like to hear it?', offerId, count: 1 };
}
