import { useEffect, useState } from 'react';
import type { MailBriefing } from '@gaia-framework/core-sdk';
import { useServices } from '../../hooks/useServices';
import { AccountHint, type Account } from './DeskForm';

function describe(item: MailBriefing) {
  if (item.status === 'unavailable') return 'Could not check this inbox. Review mailbox access.';
  if (item.status !== 'available' || typeof item.unread !== 'number') return 'Waiting for the first check';

  return (item.partial ? 'At least ' : '') + item.unread + ' unread'
    + (item.checkedAt ? ' · Checked ' + new Date(item.checkedAt).toLocaleString() : '');
}

export default function InboxBriefings({ accounts, close, accountsReady = true }: Readonly<{ accounts: Account[]; accountsReady?: boolean; close: () => void }>) {
  const { insightsService: service } = useServices();
  const [items, setItems] = useState<MailBriefing[]>([]);
  const [selection, setSelection] = useState<Account>();
  const [time, setTime] = useState('');
  const [weekdaysOnly, setWeekdaysOnly] = useState(true);
  const [hours, setHours] = useState<12 | 24>(24);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const readable = accounts.filter(account =>
    account.permissions.includes(account.provider === 'google' ? 'gmail.read' : 'outlook.read'));
  const unused = readable.filter(account =>
    !items.some(item => item.providerAccountId === account.id && item.provider === account.provider));

  useEffect(() => {
    let active = true;
    void service.mailBriefings().then(result => {
      if (active) setItems(result.items);
    }).catch(() => {
      if (active) setError('Could not load schedules. Check your connection and Insights settings.');
    }).finally(() => {
      if (active) setBusy(false);
    });

    return () => { active = false; };
  }, [service]);

  async function change(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      setError(status === 403
        ? 'Enable personal Insights, follow-ups and read access to this mailbox before scheduling.'
        : 'Reopen inbox briefings to check your current schedules before trying again.');
    } finally {
      setBusy(false);
    }
  }

  async function schedule() {
    if (!time || !selection) return;
    const item = await service.scheduleMailBriefing({
      provider: selection.provider, providerAccountId: selection.id,
      timeZone, localTime: time, weekdaysOnly, lookbackHours: hours,
    });
    setItems(previous => [...previous, item]);
    setSelection(undefined);
    setTime('');
  }

  async function stop(id: string) {
    await service.cancelMailBriefing(id);
    setItems(previous => previous.filter(item => item.id !== id));
  }

  return <section className="desk-form">
    <div className="desk-line">
      <h2 tabIndex={-1}>Inbox briefings</h2>
      <button type="button" disabled={busy} onClick={close}>Done</button>
    </div>
    <p>Check the unread count in a selected inbox on a schedule. Results stay private. No message text is saved.</p>
    {busy && <span role="status">Checking schedules…</span>}
    {error && <p role="alert">{error}</p>}
    {items.map(item => <div className="desk-row" key={item.id}>
      <div>
        <strong>{accounts.find(account => account.provider === item.provider && account.id === item.providerAccountId)?.label ?? item.provider}</strong>
        <span>{item.weekdaysOnly ? 'Weekdays' : 'Every day'} · {item.localTime} {item.timeZone} · Last {item.lookbackHours} hours</span>
        <span>{describe(item)}</span>
      </div>
      <button disabled={busy} onClick={() => void change(() => stop(item.id))}>Stop checks</button>
    </div>)}
    {accountsReady && !busy && !readable.length && <p>Connect a mailbox and enable reading in Integrations to add a schedule.</p>}
    {!!unused.length && <fieldset disabled={busy || !!error}>
      <label>{"Mailbox"}
        <select title={selection?.label} value={selection ? unused.indexOf(selection) : -1} onChange={event => setSelection(unused[Number(event.target.value)])}>
          <option value={-1}>Choose an inbox</option>
          {unused.map((account, index) => <option key={account.provider + account.id} value={index}>{account.label}</option>)}
        </select>
      </label>
      <AccountHint account={selection} />
      <div className="desk-line">
        <label>Check at · {timeZone}<input type="time" value={time} onChange={event => setTime(event.target.value)} /></label>
        <label>{"Repeat"}
          <select value={weekdaysOnly ? 'weekdays' : 'all'} onChange={event => setWeekdaysOnly(event.target.value === 'weekdays')}>
            <option value="weekdays">Weekdays</option>
            <option value="all">Every day</option>
          </select>
        </label>
      </div>
      <label>{"Include unread messages from"}
        <select value={hours} onChange={event => setHours(event.target.value === '12' ? 12 : 24)}>
          <option value="12">The last 12 hours</option>
          <option value="24">The last 24 hours</option>
        </select>
      </label>
      <button disabled={!time || !selection} className="desk-primary" onClick={() => void change(schedule)}>Schedule checks</button>
    </fieldset>}
  </section>;
}
