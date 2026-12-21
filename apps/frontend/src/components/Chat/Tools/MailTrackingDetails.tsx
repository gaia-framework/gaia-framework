import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useServices } from '../../../hooks/useServices';
import type { mailTrackingPreview } from './mailTrackingPreview';
import type { MailScheduleReview } from './useMailScheduleReview';

type Verification = { scheduleKey?: string; confirm: MailScheduleReview['confirm'] };

const mailbox = z.object({
  provider: z.enum(['google', 'microsoft']),
  providerAccountId: z.string().trim().min(1),
  timeZone: z.string().trim().min(1),
});
const briefingDetails = mailbox.extend({
  weekdaysOnly: z.boolean(),
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  lookbackHours: z.union([z.literal(12), z.literal(24)]),
});
const followUpDetails = mailbox.extend({
  expectedEmail: z.string().email(),
  dueAt: z.string().datetime(),
  messageId: z.string().min(1),
});

function ScheduleDetails({ id, briefing, scheduleKey, confirm }: Readonly<Verification & { id: string; briefing: boolean }>) {
  const { insightsService } = useServices();
  const [detail, setDetail] = useState('');
  useEffect(() => {
    let active = true;
    let release: (() => void) | undefined;
    async function check() {
      if (briefing) {
        const schedule = briefingDetails.optional().parse((await insightsService.mailBriefings()).items.find(item => item.id === id));
        if (schedule) return [schedule.provider, schedule.providerAccountId, schedule.weekdaysOnly ? 'Weekdays' : 'Every day',
          schedule.localTime, schedule.timeZone, 'Last ' + schedule.lookbackHours + ' hours'].join(' · ');
      } else {
        const watch = followUpDetails.optional().parse((await insightsService.mailFollowUps()).items.find(item => item.id === id));
        if (watch) return [watch.provider, watch.providerAccountId, watch.expectedEmail,
          watch.dueAt, watch.timeZone, 'Sent message ' + watch.messageId].join(' · ');
      }
    }
    void check().then(result => {
      if (!active) return;
      setDetail(result ?? 'This schedule is no longer available. Reject this request and check Personal desk.');
      if (result && scheduleKey) release = confirm(scheduleKey);
    })
      .catch(() => { if (active) setDetail('Couldn’t verify this schedule. Reject this request and check Personal desk.'); });

    return () => {
      active = false;
      release?.();
    };
  }, [insightsService, id, briefing, scheduleKey, confirm]);

  return <p className="text-break" role="status">{detail || 'Checking your current schedule…'}</p>;
}

export default function MailTrackingDetails({ preview, scheduleKey, confirm }: Readonly<Verification & { preview: ReturnType<typeof mailTrackingPreview> }>) {
  if (!preview) return <p role="alert">The exact mail settings are unavailable. Reject this request and ask GAIA to prepare it again.</p>;
  const { stop } = preview;
  return <section className="approval-message__arguments" aria-label={preview.title}>
    {stop && <ScheduleDetails key={scheduleKey} {...stop} scheduleKey={scheduleKey} confirm={confirm} />}
    <dl>
      {Object.entries(preview.fields).map(([key, value]) => <div key={key}>
        <dt>{key}</dt><dd className="text-break"><bdi>{value}</bdi></dd>
      </div>)}
    </dl>
    <p>This changes your private checks. No email will be sent.</p>
  </section>;
}
