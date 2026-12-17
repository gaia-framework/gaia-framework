import { useState } from 'react';
import { deviceZone, targetInstant, wallTime } from '../../Insights/timeZones';

export function validTimestamp(value: string) {
  if (!value) return true;
  if (value.length > 160) return false;
  const date = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!date || !Number.isFinite(Date.parse(value))) return false;
  // Date.parse silently rolls February 30 into March. Check the calendar day before applying the offset.
  return new Date(date[1]).toISOString().startsWith(date[1]);
}

function localMinute(value: string, zone: string) {
  if (!value) return '';
  if (!validTimestamp(value)) return undefined;
  const instant = Date.parse(value);
  const local = wallTime(instant, zone);
  return targetInstant(local, zone) === instant ? local : undefined;
}

type Props = { label: string; value: string; change: (value: string) => void };

export function RoutineTime({ label, value, change }: Props) {
  const zone = deviceZone();
  const local = localMinute(value, zone);
  // Retain exact seconds and offsets, even for stored times in a repeated hour.
  const [exact, setExact] = useState(local === undefined);
  const valid = validTimestamp(value);
  const raw = exact || (valid && local === undefined);
  const update = (input: string) => {
    if (raw || !input) return change(input);
    const at = targetInstant(input, zone);
    // Keep an ambiguous wall time visible but never submit it as an instant.
    change(at === undefined ? input : new Date(at).toISOString());
  };
  return (
    <div className="routine-time">
      <label>
        {raw ? label : label.replace(' (ISO with offset)', '') + ' · ' + zone}
        <input
          type={raw ? 'text' : 'datetime-local'}
          value={raw ? value : (local ?? value)}
          data-empty={!value || undefined}
          autoComplete="off"
          aria-invalid={!valid}
          placeholder={raw ? '2027-03-21T10:00:00Z' : undefined}
          onChange={(e) => update(e.target.value)}
        />
      </label>
      {!valid && (
        <small role="alert">
          {raw
            ? 'Include seconds and Z or a UTC offset, for example 2027-03-21T10:00:00Z.'
            : 'Choose a time that occurs exactly once, or specify its UTC offset.'}
        </small>
      )}
      {(!raw || local !== undefined) && (
        <button type="button" onClick={() => setExact(!raw)}>
          {raw ? 'Use local time' : 'Enter exact timestamp'}
        </button>
      )}
    </div>
  );
}
