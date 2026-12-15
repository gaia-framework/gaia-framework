import { useEffect, useRef, useState } from 'react';
import type { ReminderTiming } from '@gaia-framework/browser-sdk';

export type Schedule = { reminderTiming: ReminderTiming; remindAt?: string };
interface Props {
  deadline?: string;
  zone: string;
  busy: boolean;
  choose: (value: Schedule) => void;
  cancel: () => void;
}

function choices(at: number, zone: string, now: number) {
  const options: [ReminderTiming, string][] = [];
  if (!Number.isFinite(at)) {
    options.push(['in_1h', 'In one hour']);
  } else {
    if (at > now) options.push(['deadline', 'At the deadline']);
    if (at - 900000 > now) options.push(['before_15m', '15 minutes before']);
    if (at - 3600000 > now) options.push(['before_1h', '1 hour before']);
    const local = new Intl.DateTimeFormat('sv-SE', {
      timeZone: zone,
      dateStyle: 'short',
      timeStyle: 'short',
      hourCycle: 'h23',
    });
    const morning = local.format(at).split(' ')[0] + ' 09:00';
    if (local.format(now) < morning && morning <= local.format(at))
      options.push(['morning', '9 AM on the day · ' + zone]);
  }
  options.push(['custom', 'Custom time']);
  return options;
}

export default function ReminderPicker({ deadline, zone, busy, choose, cancel }: Readonly<Props>) {
  const at = Date.parse(deadline ?? '');
  const options = choices(at, zone, Date.now());
  const [timing, setTiming] = useState<ReminderTiming>(options[0][0]);
  const [custom, setCustom] = useState('');
  const picker = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    picker.current?.focus();
  }, []);
  const instant = Date.parse(custom);
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const invalid =
    timing === 'custom' && (!(instant > Date.now()) || instant > at || instant > Date.now() + 365 * 86400000);
  const preview = () =>
    choose(
      timing === 'custom'
        ? { reminderTiming: timing, remindAt: new Date(instant).toISOString() }
        : { reminderTiming: timing },
    );
  return (
    <fieldset disabled={busy} className="insight-review insight-reminder">
      <legend>When should GAIA remind you?</legend>
      {deadline && (
        <span>
          Due {new Date(deadline).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} ·{' '}
          {local}
        </span>
      )}
      <label>
        Reminder time
        <select ref={picker} value={timing} onChange={(e) => setTiming(e.target.value as ReminderTiming)}>
          {options.map(([id, title]) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      {timing === 'custom' && (
        <label>
          Local time · {local}
          <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
          {custom && invalid && (
            <small role="alert">Choose a future time within a year, no later than the deadline.</small>
          )}
        </label>
      )}
      <small>After preview, you can open a new chat to approve the reminder.</small>
      <div className="insight-actions">
        <button disabled={invalid || !options.some(([key]) => key === timing)} onClick={preview}>
          Preview reminder
        </button>
        <button onClick={cancel}>Cancel</button>
      </div>
    </fieldset>
  );
}
