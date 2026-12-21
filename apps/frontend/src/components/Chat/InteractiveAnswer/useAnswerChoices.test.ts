import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Entry, Storage } from './AnswerHistory';
import { carryChoices, readChoices, writeChoices } from './answerChoices';
import { useAnswerChoices } from './useAnswerChoices';

const controls = [
  { id: 'rate', label: 'Rate', kind: 'slider', value: '30|10|50|5', items: [] },
  { id: 'food', label: 'Meals', kind: 'checkbox', value: 'false', items: [] },
  { id: 'hotel', label: 'Lodging', kind: 'options', value: '80', items: [
    { label: 'Inn', value: '80', detail: '' }, { label: 'Hotel', value: '140', detail: '' },
  ] },
  { id: 'pack', label: 'Checklist', kind: 'checklist', value: '', items: [
    { label: 'Passport', value: '', detail: '' }, { label: 'Phone', value: '', detail: '' },
  ] },
] as const;

const entry: Entry = {
  anchor: 'answer',
  parts: [{ message: 'msg', invocation: 'tool', controls: controls.map(item => ({ ...item, items: [...item.items] })) }],
};
const choices = entry.parts[0].controls;
const empty = { revision: 0, values: {} };
const before = { revision: 2, values: { rate: '40', hotel: '1', pack: '10', food: 'true' } };

function service() {
  const get = vi.fn().mockResolvedValue(empty);
  const put = vi.fn().mockImplementation(async (_c, _m, _i, { revision, values }) => ({ revision: revision + 1, values }));
  const storage: Storage = { conversation: 'chat', api: { getInteractiveState: get, putInteractiveState: put } };
  return { get, put, storage };
}

describe('Personal answer choices', () => {
  it('accepts only compatible controls in updated layouts and matches reordered choices by label', () => {
    const after = structuredClone(choices);
    after[0].value = '30|10|35|5';
    after[1].label = 'VIP rail pass';
    after[2].items.reverse();
    after[2].items[0].value = '170';
    after[3].items.reverse();
    const revised = carryChoices(choices, after, readChoices(choices, before.values));
    expect(Object.fromEntries(revised)).toEqual({ hotel: '170', pack: '01' });
    expect(writeChoices(after, revised)).toEqual({ hotel: '0', pack: '01' });
    expect(readChoices(choices, { rate: '41', hotel: '-1', food: 'yes', pack: '111' }).size).toBe(0);
  });

  it('keeps a reworded slider only when its ID and entire scale still match', () => {
    const earlier = { ...choices[0], label: 'Daily food · USD per day' };
    const current = { ...earlier, label: 'Daily food · USD' };
    const saved = readChoices([earlier], before.values);
    const carry = (control: typeof current) => carryChoices([earlier], [control], saved);

    expect(carry(current).get('rate')).toBe('40');
    expect(carry({ ...current, id: 'fare' }).size).toBe(0);
    expect(carry({ ...current, value: '30|10|60|5' }).size).toBe(0);
    expect(carry({ ...current, value: '30|10|50|10' }).size).toBe(0);
    expect(carry({ ...current, value: '20|10|50|5' }).size).toBe(0);
  });

  it('keeps edits during streaming, excludes text and dates and flushes a pending change on navigation', async () => {
    const { storage, put } = service();
    const draft = { ...entry, parts: [{ ...entry.parts[0], message: '' }] };
    const view = renderHook((current: Entry) => useAnswerChoices(storage, current), { initialProps: draft });
    act(() => {
      view.result.current.change('name', 'Private');
      view.result.current.change('date', '2026-01-01');
      view.result.current.change('food', 'true');
    });
    expect(put).not.toHaveBeenCalled();
    view.rerender(entry);
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    expect(put).toHaveBeenCalledWith('chat', 'msg', 'tool', { revision: 0, values: { food: 'true' } });
    act(() => view.result.current.reset());
    expect(view.result.current.inputs.get('name')).toBe('Private');
    view.unmount();
    expect(put).toHaveBeenLastCalledWith('chat', 'msg', 'tool', { revision: 1, values: {} });
  });

  it('never overwrites a concurrent edit and explicitly reloads after a conflict', async () => {
    const { storage, put, get } = service();
    put.mockRejectedValueOnce({ status: 409 });
    const { result } = renderHook(() => useAnswerChoices(storage, entry));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => result.current.change('rate', '20'));
    await waitFor(() => expect(result.current.status).toBe('conflict'));
    get.mockResolvedValueOnce(before);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('saved'));
    expect(result.current.inputs.get('rate')).toBe('40');
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('keeps the original revision after a network failure while saving', async () => {
    const { storage, put, get } = service();
    get.mockResolvedValueOnce(before);
    put.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce({ status: 409 });
    const { result } = renderHook(() => useAnswerChoices(storage, entry));
    await waitFor(() => expect(result.current.status).toBe('saved'));
    act(() => result.current.change('rate', '20'));
    await waitFor(() => expect(result.current.status).toBe('error'));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('conflict'));
    expect(get).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[1]).toEqual(put.mock.calls[0]);
  });

  it('respects another device’s edits and reset when loading older messages', async () => {
    const { storage, put, get } = service();
    get.mockResolvedValueOnce(before)
      .mockResolvedValueOnce({ revision: 3, values: { rate: '25' } })
      .mockResolvedValueOnce({ revision: 4, values: {} });
    const view = renderHook((current: Entry) => useAnswerChoices(storage, current), { initialProps: entry });
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    act(() => view.result.current.change('notes', 'Local only'));

    view.rerender({ ...entry, previous: { anchor: 'earlier', parts: entry.parts } });
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    expect(Object.fromEntries(view.result.current.inputs)).toEqual({ rate: '25', notes: 'Local only' });

    view.rerender(entry);
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    expect(Object.fromEntries(view.result.current.inputs)).toEqual({ notes: 'Local only' });
    expect(put).not.toHaveBeenCalled();
  });

  it('waits for a pending write before refreshing and keeps edits made during the new read', async () => {
    const { storage, put, get } = service();
    const write = Promise.withResolvers<{ revision: number; values: Record<string, string> }>();
    const read = Promise.withResolvers<typeof before>();
    put.mockReturnValueOnce(write.promise);
    get.mockResolvedValueOnce(empty).mockReturnValueOnce(read.promise);
    const view = renderHook((current: Entry) => useAnswerChoices(storage, current), { initialProps: entry });
    await waitFor(() => expect(view.result.current.status).toBe('ready'));
    act(() => view.result.current.change('rate', '40'));
    view.rerender({ ...entry, previous: { anchor: 'old', parts: entry.parts } });
    expect(get).toHaveBeenCalledTimes(1);

    await act(async () => write.resolve({ revision: 1, values: { rate: '40' } }));
    await waitFor(() => expect(view.result.current.status).toBe('loading'));
    act(() => view.result.current.change('rate', '45'));
    await act(async () => read.resolve(before));
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    expect(put).toHaveBeenLastCalledWith('chat', 'msg', 'tool', {
      revision: 2, values: { ...before.values, rate: '45' },
    });
  });

  it('keeps a conflict visible when the transcript reconnects during a save', async () => {
    const { storage, put, get } = service();
    const write = Promise.withResolvers<never>();
    put.mockReturnValueOnce(write.promise);
    get.mockResolvedValueOnce(before).mockResolvedValueOnce({ revision: 3, values: { rate: '50' } });
    const view = renderHook((current: Entry) => useAnswerChoices(storage, current), { initialProps: entry });
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    act(() => view.result.current.change('rate', '20'));

    view.rerender({ ...entry, previous: { anchor: 'old', parts: entry.parts } });
    await act(async () => write.reject({ status: 409 }));
    expect(view.result.current.status).toBe('conflict');
    view.rerender(entry);
    expect(view.result.current.status).toBe('conflict');
    expect(get).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenCalledTimes(1);
    act(() => view.result.current.retry());
    await waitFor(() => expect(view.result.current.inputs.get('rate')).toBe('50'));
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('inherits saved choices once and respects an explicit reset after reload', async () => {
    const { storage, put, get } = service();
    const current = { ...entry, previous: { anchor: 'old', parts: [{ ...entry.parts[0], message: 'earlier' }] } };
    get.mockResolvedValueOnce(empty).mockResolvedValueOnce(before);
    const view = renderHook(() => useAnswerChoices(storage, current));
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    expect(put).toHaveBeenCalledWith('chat', 'msg', 'tool', { revision: 0, values: before.values });
    view.unmount();

    get.mockResolvedValueOnce({ revision: 2, values: {} });
    const { result } = renderHook(() => useAnswerChoices(storage, current));
    await waitFor(() => expect(result.current.status).toBe('saved'));
    expect(result.current.inputs.size).toBe(0);
    expect(get).toHaveBeenCalledTimes(3);
  });
});
