import { useEffect, useState } from 'react';
import { useServices } from '../../../hooks/useServices';
import type { mailTrackingPreview } from './mailTrackingPreview';

function ScheduleDetails({ id, briefing }: Readonly<{ id: string; briefing: boolean }>) {
  const { insightsService } = useServices();
  const [detail, setDetail] = useState('');
  useEffect(() => {
    let active = true;
    async function check() {
      if (briefing) {
        const schedule = (await insightsService.mailBriefings()).items.find(item => item.id === id);
        if (schedule) return [schedule.provider, schedule.providerAccountId, schedule.weekdaysOnly ? 'Weekdays' : 'Every day',
          schedule.localTime, schedule.timeZone, 'Last ' + schedule.lookbackHours + ' hours'].join(' · ');
      } else {
        const watch = (await insightsService.mailFollowUps()).items.find(item => item.id === id);
        if (watch) return [watch.provider, watch.providerAccountId, watch.expectedEmail, watch.dueAt, watch.timeZone].join(' · ');
      }

      return 'This schedule is no longer available. Reject this request and check Personal desk.';
    }
    void check().then(result => { if (active) setDetail(result); })
      .catch(() => { if (active) setDetail('Couldn’t verify this schedule. Reject this request and check Personal desk.'); });

    return () => { active = false; };
  }, [insightsService, id, briefing]);

  return <p className="text-break" role="status">{detail || 'Checking your current schedule…'}</p>;
}

export default function MailTrackingDetails({ preview }: Readonly<{ preview: ReturnType<typeof mailTrackingPreview> }>) {
  if (!preview) return <p role="alert">The exact mail settings are unavailable. Reject this request and ask GAIA to prepare it again.</p>;
  const { stop } = preview;
  return <section className="approval-message__arguments" aria-label={preview.title}>
    {stop && <ScheduleDetails key={stop.id} {...stop} />}
    <dl>
      {Object.entries(preview.fields).map(([key, value]) => <div key={key}>
        <dt>{key}</dt><dd className="text-break"><bdi>{value}</bdi></dd>
      </div>)}
    </dl>
    <p>This changes your private checks. No email will be sent.</p>
  </section>;
}
