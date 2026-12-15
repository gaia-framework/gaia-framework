import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ReminderPicker from './ReminderPicker';

const now = Date.parse('2027-01-01T12:00:00Z');

function open(deadline?: string) {
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const choose = vi.fn();
  render(<ReminderPicker zone="UTC" deadline={deadline} busy={false} choose={choose} cancel={vi.fn()} />);
  return choose;
}

describe('Reminder times', () => {
  afterEach(() => vi.restoreAllMocks());

  it('offers all six choices when valid and distinguishes relative timing from a deadline offset', () => {
    const choose = open('2027-01-02T17:00:00Z');
    const select = screen.getByLabelText('Reminder time') as HTMLSelectElement;
    expect(Array.from(select.options, (option) => option.value)).toEqual([
      'deadline',
      'before_15m',
      'before_1h',
      'morning',
      'in_1h',
      'custom',
    ]);
    fireEvent.change(select, { target: { value: 'in_1h' } });
    fireEvent.click(screen.getByText('Preview reminder'));
    expect(choose).toHaveBeenCalledWith({ reminderTiming: 'in_1h' });
  });

  it('hides elapsed presets and relative times beyond the deadline', () => {
    open('2027-01-01T12:10:00Z');
    const select = screen.getByLabelText('Reminder time') as HTMLSelectElement;
    expect(Array.from(select.options, (option) => option.value)).toEqual(['deadline', 'custom']);
  });

  it('rejects gaps and repeated local minutes and sends an unambiguous custom instant', () => {
    // Simulate Eastern time without changing the test runner's own time zone.
    const start = Date.parse('2027-03-14T07:00:00Z');
    const end = Date.parse('2027-11-07T06:00:00Z');
    vi.spyOn(Date.prototype, 'getTimezoneOffset').mockImplementation(function (this: Date) {
      return this.getTime() >= start && this.getTime() < end ? 240 : 300;
    });
    const choose = open();
    fireEvent.change(screen.getByLabelText('Reminder time'), { target: { value: 'custom' } });
    const input = screen.getByLabelText(/Local time/);
    const button = screen.getByText('Preview reminder');
    for (const value of ['2027-03-14T02:30', '2027-11-07T01:30']) {
      fireEvent.change(input, { target: { value } });
      expect(screen.getByRole('alert')).toHaveTextContent('skipped or repeated');
      expect(button).toBeDisabled();
    }
    expect(choose).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '2027-11-07T02:30' } });
    fireEvent.click(button);
    expect(choose).toHaveBeenCalledWith({ reminderTiming: 'custom', remindAt: '2027-11-07T07:30:00.000Z' });
  });
});
