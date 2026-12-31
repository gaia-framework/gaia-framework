import { expect, it, vi } from 'vitest';
import reportWebVitals from './reportWebVitals';
import logger from './utils/logger';

vi.mock('web-vitals', () => { throw new Error('Telemetry chunk unavailable'); });
vi.mock('./utils/logger', () => ({ default: { warn: vi.fn() } }));

it('skips initialization without a callable reporter', () => {
  expect(reportWebVitals()).toBeUndefined();
  expect(reportWebVitals(Object.create(Function.prototype))).toBeUndefined();
});

it('contains telemetry initialization failure without preventing startup', async () => {
  await expect(reportWebVitals(vi.fn())).resolves.toBeUndefined();
  expect(logger.warn).toHaveBeenCalledWith('Web vitals could not be initialized.');
});
