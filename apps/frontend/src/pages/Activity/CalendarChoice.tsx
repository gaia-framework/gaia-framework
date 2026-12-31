import { useState } from 'react';
import { useServices } from '../../hooks/useServices';

type Appointment = { label: string; title: string; startsAt: string };

export function CalendarChoice({ add }: Readonly<{ add: (label: string) => void }>) {
  const { activityService } = useServices();
  const [items, setItems] = useState<Appointment[]>();
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    setStatus('');
    setItems(undefined);
    try {
      const result = await activityService.appointments();
      setItems(result.items);
      if (result.incomplete)
        setStatus('Some appointments are unavailable. Check calendar access or try again.');
      else if (!result.items.length)
        setStatus(
          'No upcoming appointments. Check your calendar selection and meeting category in Insights.',
        );
    } catch {
      setStatus('Unable to read the selected calendars. Try again or enter your checks below.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="activity-picker">
      <button type="button" disabled={loading} onClick={() => void load()}>
        {loading ? 'Checking calendars…' : 'Choose an appointment'}
      </button>
      <small>Next seven days · Calendars selected in Insights</small>
      {status && <p role="status">{status}</p>}
      {items?.length ? (
        <label>
          {"Verify this appointment before proceeding"}
          <select
            defaultValue=""
            onChange={(e) => {
              if (!e.target.value) return;
              add(e.target.value);
              setItems(undefined);
              setStatus('Appointment added. GAIA will recheck its time before proceeding.');
            }}
          >
            <option value="">Select a date and event</option>
            {items.map((item) => (
              <option key={item.label} value={item.label}>
                {new Date(item.startsAt).toLocaleString()} · {item.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}
