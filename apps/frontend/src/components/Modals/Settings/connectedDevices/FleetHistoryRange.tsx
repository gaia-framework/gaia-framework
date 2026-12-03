import { useEffect, useState } from 'react';
import { Button, Form } from 'react-bootstrap';

export interface FleetHistoryTimeRange {
  from?: string;
  to?: string;
}

const localInputValue = (iso?: string) => {
  if (!iso) return '';
  const date = new Date(iso);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};

export function FleetHistoryRange({ id, value, onApply }: {
  readonly id: string;
  readonly value: FleetHistoryTimeRange;
  readonly onApply: (range: FleetHistoryTimeRange) => void;
}) {
  const [from, setFrom] = useState(() => localInputValue(value.from));
  const [to, setTo] = useState(() => localInputValue(value.to));

  useEffect(() => {
    setFrom(localInputValue(value.from));
    setTo(localInputValue(value.to));
  }, [value]);

  const invalid = Boolean(from && to && new Date(from) >= new Date(to));
  const apply = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (invalid) return;

    onApply({
      from: from ? new Date(from).toISOString() : undefined,
      to: to ? new Date(to).toISOString() : undefined,
    });
  };

  return (
    <Form className="connected-devices-time-range" onSubmit={apply} aria-label={`${id} time range`}>
      <Form.Group controlId={`${id}-from`}>
        <Form.Label>From (local time)</Form.Label>
        <Form.Control type="datetime-local" value={from} onChange={event => setFrom(event.target.value)} />
      </Form.Group>
      <Form.Group controlId={`${id}-to`}>
        <Form.Label>Before (local time)</Form.Label>
        <Form.Control type="datetime-local" value={to} onChange={event => setTo(event.target.value)} aria-describedby={invalid ? `${id}-range-error` : undefined} />
      </Form.Group>
      <Button type="submit" variant="secondary" size="sm" disabled={invalid}>Apply time range</Button>
      {invalid && <span id={`${id}-range-error`} role="alert">The end must be later than the start.</span>}
    </Form>
  );
}
