import { describe, expect, it, vi } from 'vitest';
import reportWebVitals from './reportWebVitals';

const observers = vi.hoisted(() => ({
  onCLS: vi.fn(),
  onFCP: vi.fn(),
  onINP: vi.fn(),
  onLCP: vi.fn(),
  onTTFB: vi.fn(),
}));

vi.mock('web-vitals', () => observers);

describe('reportWebVitals', () => {
  it('registers every supported Core Web Vital observer', async () => {
    const callback = vi.fn();

    await reportWebVitals(callback);

    expect(observers.onCLS).toHaveBeenCalledWith(callback);
    expect(observers.onFCP).toHaveBeenCalledWith(callback);
    expect(observers.onINP).toHaveBeenCalledWith(callback);
    expect(observers.onLCP).toHaveBeenCalledWith(callback);
    expect(observers.onTTFB).toHaveBeenCalledWith(callback);
  });
});
