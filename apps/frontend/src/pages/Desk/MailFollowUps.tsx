import { useEffect, useState } from 'react';
import type { DeskEntry, MailFollowUp } from '@gaia-framework/core-sdk';
import { useServices } from '../../hooks/useServices';
import { AccountHint, type Account } from './DeskForm';
import DeskMessageLink from './DeskMessageLink';
import { validDeskAddress } from './deskAddress';

const states: Record<MailFollowUp['status'], string> = {
  waiting: 'Waiting for a reply', due: 'Time to follow up', reply: 'Reply received',
  check: 'Check this thread', unavailable: 'Mailbox unavailable', expired: 'Tracking ended',
};

function localDeadline(value: string) {
  const date = new Date(value);
  const now = Date.now();
  if (!Number.isFinite(date.valueOf()) || date.valueOf() <= now || date.valueOf() > now + 90 * 86400000) return;
  const wallTime = (at: Date) => new Date(at.valueOf() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  if (wallTime(date) !== value) return;

  // A time during the repeated hour does not specify which instant was intended.
  const tomorrow = new Date(date.valueOf() + 86400000);
  const shift = tomorrow.getTimezoneOffset() - date.getTimezoneOffset();
  if (shift > 0 && wallTime(new Date(date.valueOf() + shift * 60000)) === value) return;

  return date;
}

export default function MailFollowUps({ accounts, close, accountsReady = true }: Readonly<{ accounts: Account[]; accountsReady?: boolean; close: () => void }>) {
  const { insightsService, integrationsService } = useServices();
  const [items, setItems] = useState<MailFollowUp[]>([]);
  const [account, setAccount] = useState<Account>();
  const [entries, setEntries] = useState<DeskEntry[]>([]);
  const [selected, setSelected] = useState<DeskEntry>();
  const [time, setTime] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const deadline = localDeadline(time);
  const readable = accounts.filter(item => item.permissions.includes(item.provider === 'google' ? 'gmail.read' : 'outlook.read'));

  useEffect(() => {
    let active = true;
    setBusy(true);
    void insightsService.mailFollowUps().then(result => {
      if (active) setItems(result.items);
    }).catch(() => {
      if (active) setMessage('Follow-ups are unavailable. Check your connection and Insights settings.');
    }).finally(() => {
      if (active) setBusy(false);
    });

    return () => { active = false; };
  }, [insightsService]);

  async function change(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await work();
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
      if (status === 403) setMessage('Enable Insights, follow-ups and access to this mailbox before tracking.');
      else if (status === 409) setMessage('This thread changed or is already tracked. Reopen follow-ups to check.');
      else setMessage('Could not confirm the change. Check Insights and mailbox access, then reopen follow-ups for the latest status.');
    } finally {
      setBusy(false);
    }
  }

  function loadSent(next?: Account) {
    setAccount(next);
    setTime('');
    setEntries([]);
    setSelected(undefined);
    setMessage('');
    if (!next) return;
    void change(async () => {
      const results = await integrationsService.desk.searchDesk({
        provider: next.provider, providerAccountId: next.id, source: 'mail', query: 'in:sent',
      });
      const eligible = results.entries.filter(entry => entry.followUpEmail && entry.version && validDeskAddress(entry.followUpEmail));
      setEntries(eligible);
      if (eligible.length === 0) setMessage('No eligible recent messages. Choose a sent message with one recipient.');
    });
  }

  async function add() {
    if (!account || !selected?.version || !selected.followUpEmail || !deadline) return;
    const result = await insightsService.followMail({
      provider: account.provider, providerAccountId: account.id, messageId: selected.id, version: selected.version,
      expectedEmail: selected.followUpEmail, dueAt: deadline.toISOString(), timeZone: zone,
    });
    setItems(current => [result, ...current.filter(item => item.id !== result.id)]);
    setSelected(undefined);
    setTime('');
    setMessage('Follow-up added to Insights.');
  }

  async function stop(id: string) {
    await insightsService.cancelMailFollowUp(id);
    setItems(current => current.filter(item => item.id !== id));
    setMessage('Follow-up removed.');
  }

  return <section className="desk-form">
    <div className="desk-line"><h2 tabIndex={-1}>Mail follow-ups</h2><button disabled={busy} onClick={close}>Done</button></div>
    <p>Ask Insights to check for a reply to a specific sent message. GAIA won’t send a reminder to the recipient.</p>
    <fieldset disabled={busy}>
      {readable.length ? <label>{"Check sent mail in"}
        <select title={account?.label} value={account ? readable.indexOf(account) : -1} onChange={event => loadSent(readable[Number(event.target.value)])}>
          <option value={-1}>Choose a mailbox</option>
          {readable.map((item, index) => <option key={item.provider + item.id} value={index}>{item.label}</option>)}
        </select>
      </label> : accountsReady && <p>Enable mailbox reading in Integrations and follow-ups in Insights to get started.</p>}
      <AccountHint account={account} />
      {entries.length > 0 && <div className="desk-results">{entries.map(entry =>
        <button key={entry.id} aria-pressed={selected?.id === entry.id} onClick={() => setSelected(entry)}>
          <strong>{entry.title}</strong><span>{entry.followUpEmail} · {entry.detail}</span>
        </button>)}</div>}
      {selected && <>
        <label>Check for a reply from {selected.followUpEmail}
          <input type="datetime-local" required value={time} onChange={event => setTime(event.target.value)} />
        </label>
        <span>{deadline ? deadline.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Choose a future time in the next 90 days, outside any clock change'} · {zone}</span>
        <button className="desk-primary" disabled={!deadline} onClick={() => void change(add)}>Add follow-up</button>
      </>}
    </fieldset>
    <div role="status">{busy ? 'Checking…' : message}</div>
    {items.map(item => <div className="desk-row" key={item.id}>
      <div><strong>{item.expectedEmail}</strong><span>{states[item.status]} · {new Date(item.dueAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · {zone}</span>
        <span>{accounts.find(a => a.provider === item.provider && a.id === item.providerAccountId)?.label ?? item.provider}</span>
        <DeskMessageLink source={{ provider: item.provider, providerAccountId: item.providerAccountId, messageId: item.messageId }} />
      </div>
      <button disabled={busy} onClick={() => void change(() => stop(item.id))}>Remove</button>
    </div>)}
  </section>;
}
