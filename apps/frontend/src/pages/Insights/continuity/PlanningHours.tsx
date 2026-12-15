import { useId, useState } from 'react';
import type { InsightContinuity, InsightContinuityChange } from '@gaia-framework/browser-sdk';
import InsightTimeZone from '../InsightTimeZone';
import { zoneKey } from '../timeZones';
import './PlanningHours.css';

type Hours = NonNullable<InsightContinuity['workSchedule']>;
type Day = Hours[number] & { enabled: boolean };
interface Props {
  hours: Hours;
  zone: string;
  canEditZone: boolean;
  busy: boolean;
  planning: boolean;
  revision: number;
  save: (change: InsightContinuityChange, revision: number) => Promise<boolean>;
}

const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function week(hours?: Hours): Day[] {
  return names.map((_, index) => {
    const day = index + 1;
    const current = hours?.find((shift) => shift.day === day);
    return {
      day,
      start: current?.start ?? '09:00',
      end: current?.end ?? '17:00',
      enabled: hours ? !!current : day <= 5,
    };
  });
}

function problem(rows: Day[]) {
  if (!rows.some((row) => row.enabled)) return 'Choose at least one workday.';
  for (const { day, start, end, enabled } of rows) {
    if (!enabled) continue;
    const name = names[day - 1];
    if (!start || !end) return 'Set both times for ' + name + '.';
    if (start === end) return name + ' needs a different end time.';
    const next = rows[day % 7];
    if (end < start && next.enabled && end > next.start)
      return name + ' overlaps ' + names[day % 7] + '. Adjust either shift.';
  }
}

function overview(hours: Hours) {
  const first = hours[0];
  if (!first) return 'Set working hours';
  const matching = hours.every((h) => h.start === first.start && h.end === first.end);
  if (!matching) return hours.length + ' workdays with custom hours';
  const range = hours.every((h, i) => h.day === first.day + i);
  const days =
    range && hours.length > 2
      ? names[first.day - 1].slice(0, 3) + '–' + names[hours.at(-1)!.day - 1].slice(0, 3)
      : hours.map((h) => names[h.day - 1].slice(0, 3)).join(', ');
  return days + ' · ' + first.start + '–' + first.end + (first.end < first.start ? ' next day' : '');
}

function Shift({ row, update }: Readonly<{ row: Day; update: (change: Partial<Day>) => void }>) {
  const name = names[row.day - 1];
  return (
    <div className="work-shift">
      <label>
        <input
          type="checkbox"
          aria-label={name}
          checked={row.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
        />
        <span>
          {name.slice(0, 3)}
          <span className="work-day-suffix">{name.slice(3)}</span>
        </span>
      </label>
      {row.enabled ? (
        <div className="work-times">
          <input
            type="time"
            aria-label={name + ' start'}
            required
            value={row.start}
            onChange={(e) => update({ start: e.target.value })}
          />
          <span aria-hidden="true">–</span>
          <input
            type="time"
            aria-label={name + ' end'}
            required
            value={row.end}
            onChange={(e) => update({ end: e.target.value })}
          />
          {row.end && row.end < row.start && <small>Ends next day</small>}
        </div>
      ) : (
        <small>Off</small>
      )}
    </div>
  );
}

export function PlanningHours({ hours, zone, canEditZone, planning, busy, revision, save }: Readonly<Props>) {
  const [edit, setEdit] = useState<{ revision: number; rows: Day[]; timeZone: string }>();
  const id = useId();
  const invalid =
    edit &&
    (edit.revision !== revision
      ? 'Settings changed. Cancel and reopen to use the latest schedule.'
      : problem(edit.rows));
  const invalidZone = canEditZone && edit && !zoneKey(edit.timeZone);
  const first = edit?.rows.find((row) => row.enabled);
  function update(day: number, change: Partial<Day>) {
    setEdit(
      (current) =>
        current && { ...current, rows: current.rows.map((r) => (r.day === day ? { ...r, ...change } : r)) },
    );
  }
  async function submit() {
    if (!edit || invalid || invalidZone || busy) return;
    const workSchedule = edit.rows
      .filter((r) => r.enabled)
      .map(({ day, start, end }) => ({ day, start, end }));
    const change: InsightContinuityChange = { action: 'settings', workSchedule };
    if (canEditZone && edit.timeZone !== zone) change.timeZone = edit.timeZone;
    if (await save(change, edit.revision)) setEdit(undefined);
  }
  return (
    <section className="insight-panel planning-hours" aria-labelledby={id}>
      <div className="goal-heading">
        <h3 id={id}>Working hours</h3>
        {!edit && (
          <button disabled={busy} onClick={() => setEdit({ revision, rows: week(hours), timeZone: zone })}>
            Edit hours
          </button>
        )}
      </div>
      {!edit && <p>{overview(hours)}</p>}
      {(!edit || !canEditZone) && <small>{zone} · All destinations</small>}
      {!edit && !zoneKey(zone) && <p role="alert">Choose a supported time zone to resume planning.</p>}
      {!planning && <small>Enable deadline planning in Insights settings to use these hours.</small>}
      {edit && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {canEditZone && (
            <InsightTimeZone
              value={edit.timeZone}
              change={(timeZone) => setEdit({ ...edit, timeZone })}
              disabled={busy}
            />
          )}
          <p>Earlier end times continue overnight.</p>
          <fieldset disabled={busy}>
            <legend className="visually-hidden">Workdays and hours in {edit.timeZone}</legend>
            {edit.rows.map((row) => (
              <Shift key={row.day} row={row} update={(change) => update(row.day, change)} />
            ))}
            <div className="insight-actions">
              {first && (
                <button
                  type="button"
                  disabled={!first.start || !first.end || first.end === first.start}
                  onClick={() =>
                    setEdit({
                      ...edit,
                      rows: edit.rows.map((r) =>
                        r.enabled ? { ...r, start: first.start, end: first.end } : r,
                      ),
                    })
                  }
                >
                  Copy {names[first.day - 1]} to selected days
                </button>
              )}
              <button type="button" onClick={() => setEdit({ ...edit, rows: week() })}>
                Restore default
              </button>
            </div>
            {invalid && <p role="alert">{invalid}</p>}
            <div className="insight-actions">
              <button type="submit" className="insight-primary" disabled={!!invalid || !!invalidZone || busy}>
                Save hours
              </button>
              <button type="button" onClick={() => setEdit(undefined)}>
                Cancel
              </button>
            </div>
          </fieldset>
        </form>
      )}
    </section>
  );
}
