import { afterEach, expect, it, vi } from 'vitest';
import { OrderedDesktopPointer, type DesktopPointerSample } from './OrderedDesktopPointer';

afterEach(() => { vi.useRealTimers(); });

it('delivers a second click during acknowledgement of the first and bounds concurrent updates', async () => {
  vi.useFakeTimers();
  const samples: DesktopPointerSample[] = [];
  const acknowledgements: Array<(accepted: boolean) => void> = [];
  const first = { x: 40, y: 28 };
  const second = { x: 41, y: 28 };
  const pointer = new OrderedDesktopPointer(first, async (_, sample) => {
    samples.push(sample);
    return new Promise<boolean>(resolve => acknowledgements.push(resolve));
  });
  pointer.start();
  pointer.append(first, false);
  await vi.advanceTimersByTimeAsync(1);
  pointer.append(second, true);
  pointer.append(second, false);
  await vi.advanceTimersByTimeAsync(300);
  expect(samples.map(sample => sample.buttonEdges)).toEqual([[first, first], [first, first, second, second], [first, first, second, second]]);
  expect(samples.map(sample => sample.sequence)).toEqual([1, 2, 3]);
  // Closing the gesture frees the next queued key or wheel action even while both click replies are outstanding.
  expect(samples[2].release).toBe(true);

  acknowledgements[1](true);
  await vi.advanceTimersByTimeAsync(10);
  expect(samples[2]).toMatchObject({ sequence: 3, release: true, buttonEdges: [first, first, second, second] });
  acknowledgements[2](true);
  acknowledgements[0](false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(samples).toHaveLength(3);
});

it('reoffers an unaccepted prefix without creating another press or speculative duplicate', async () => {
  vi.useFakeTimers();
  const point = { x: 20, y: 30 };
  const samples: DesktopPointerSample[] = [];
  const acks: Array<(accepted: boolean) => void> = [];
  const gesture = new OrderedDesktopPointer(point, async (_, sample) => {
    samples.push(sample);
    return new Promise<boolean>(resolve => acks.push(resolve));
  }, false);
  gesture.start();
  gesture.append(point, true);
  gesture.append(point, false);
  await vi.advanceTimersByTimeAsync(110);
  expect(samples).toHaveLength(1);
  acks[0](false);
  await vi.advanceTimersByTimeAsync(10);
  expect(samples.map(sample => sample.sequence)).toEqual([1, 2]);
  expect(samples.map(sample => sample.buttonEdges)).toEqual([[point, point], [point, point]]);
  acks[1](true);
  await vi.advanceTimersByTimeAsync(50);
  expect(samples).toHaveLength(2);
  gesture.stop();
});

it('backs off an unchanged refused prefix and prioritizes new motion and the final release', async () => {
  vi.useFakeTimers();
  const first = { x: 10, y: 12 }, next = { x: 18, y: 12 };
  const samples: DesktopPointerSample[] = [];
  const pointer = new OrderedDesktopPointer(first, async (id, sample) => {
    expect(id).toBe(pointer.id);
    samples.push(sample);
    return sample.release;
  });
  pointer.start();
  await vi.advanceTimersByTimeAsync(2350);
  expect(samples).toHaveLength(15);
  expect(samples.every(sample => !sample.release && sample.buttonEdges?.length === 1)).toBe(true);

  pointer.move({ ...first });
  await vi.advanceTimersByTimeAsync(20);
  expect(samples).toHaveLength(15);
  pointer.move(next);
  await vi.advanceTimersByTimeAsync(12);
  expect(samples.at(-1)).toMatchObject({ ...next, sequence: 16, buttonEdges: [first] });

  // Even after another run of refusals, closing the gesture sends the release immediately.
  await vi.advanceTimersByTimeAsync(600);
  pointer.finish();
  await vi.advanceTimersByTimeAsync(1);
  expect(samples.at(-1)).toMatchObject({ ...next, release: true, buttonEdges: [first, next] });
  const closed = samples.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(samples).toHaveLength(closed);
});

it('sends a release while the hover and press are both awaiting their receipts', async () => {
  vi.useFakeTimers();
  const point = { x: 10, y: 12 };
  const samples: DesktopPointerSample[] = [];
  const acks: Array<(accepted: boolean) => void> = [];
  const gesture = new OrderedDesktopPointer(point, async (_, sample) => {
    samples.push(sample);
    return new Promise<boolean>(resolve => acks.push(resolve));
  }, false);
  gesture.start();
  gesture.move(point);
  await vi.advanceTimersByTimeAsync(20);
  gesture.append(point, true);
  await vi.advanceTimersByTimeAsync(20);
  gesture.append(point, false);
  await vi.advanceTimersByTimeAsync(1);
  expect(samples.map(s => s.buttonEdges?.length)).toEqual([0, 1, 2]);
  gesture.append(point, true);
  gesture.append(point, false);
  await vi.advanceTimersByTimeAsync(20);
  expect(samples).toHaveLength(3);
  acks[0](false);
  await vi.advanceTimersByTimeAsync(1);
  expect(samples.map(s => s.buttonEdges?.length)).toEqual([0, 1, 2, 4]);
  gesture.stop();
  for (const ack of acks.slice(1)) ack(true);
});

it('immediately closes a fully released click that waited in the ordered input queue', async () => {
  vi.useFakeTimers();
  const point = { x: 19, y: 27 };
  const samples: DesktopPointerSample[] = [];
  let acknowledge!: (accepted: boolean) => void;
  const gesture = new OrderedDesktopPointer(point, async (_, sample) => {
    samples.push(sample);
    return new Promise<boolean>(resolve => { acknowledge = resolve; });
  });
  gesture.append(point, false);
  // The original command cannot start until the previous input has its durable receipt.
  await vi.advanceTimersByTimeAsync(400);
  expect(samples).toHaveLength(0);
  gesture.start();
  await vi.advanceTimersByTimeAsync(1);
  expect(samples).toEqual([{ ...point, sequence: 1, release: true, buttonEdges: [point, point] }]);
  acknowledge(true);
  await vi.advanceTimersByTimeAsync(400);
  expect(samples).toHaveLength(1);
});

it('keeps an open queued tap available for the second click', async () => {
  vi.useFakeTimers();
  const point = { x: 14, y: 32 };
  const samples: DesktopPointerSample[] = [];
  const gesture = new OrderedDesktopPointer(point, async (_, sample) => {
    samples.push(sample);
    return true;
  });
  gesture.append(point, false);
  await vi.advanceTimersByTimeAsync(70);
  gesture.start();
  await vi.advanceTimersByTimeAsync(40);
  expect(samples).toHaveLength(0);
  expect(gesture.append(point, true)).toBe(true);
  expect(gesture.append(point, false)).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(samples[0]).toMatchObject({ release: false, buttonEdges: [point, point, point, point] });
  await vi.advanceTimersByTimeAsync(300);
  expect(samples.filter(s => s.release)).toHaveLength(1);
  expect(samples.at(-1)).toMatchObject({ release: true, buttonEdges: [point, point, point, point] });
});
