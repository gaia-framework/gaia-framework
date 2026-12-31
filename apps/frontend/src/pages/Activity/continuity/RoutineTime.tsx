import { useState } from 'react';
import { deviceZone, targetInstant, wallTime } from '../../Insights/timeZones';

function timestampError(value: string) {
  if (!value) return;
  if (value.length > 160) return 'Use at most 160 characters.';
  const date = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!date) return 'Include seconds and Z or a UTC offset, for example 2027-03-21T10:00:00Z.';
  // Check the calendar day before applying any offset. Date.parse can roll February 30 into March.
  const day = new Date(date[1]);
  if (!Number.isFinite(day.getTime()) || !day.toISOString().startsWith(date[1]))
    return 'This date does not exist. Check the month, day and year.';
  if (!Number.isFinite(Date.parse(value))) return 'Check the time and UTC offset.';
}

export function validTimestamp(value: string) {
  return !timestampError(value);
}

function localMinute(value: string, zone: string) {
  if (!value) return '';
  if (!validTimestamp(value)) return undefined;
  const instant = Date.parse(value);
  const local = wallTime(instant, zone);
  return targetInstant(local, zone) === instant ? local : undefined;
}

type Props = { label: string; value: string; change: (value: string) => void };

export function RoutineTime({ label, value, change }: Readonly<Props>) {
  const zone = deviceZone();
  const local = localMinute(value, zone);
  // Retain exact seconds and offsets, even for stored times in a repeated hour.
  const [exact, setExact] = useState(local === undefined);
  const error = timestampError(value);
  const valid = !error;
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
          {raw ? error : 'Choose a time that occurs exactly once, or specify its UTC offset.'}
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
