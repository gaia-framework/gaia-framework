import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import InteractiveAnswer from './InteractiveAnswer';

vi.mock('./AnswerSurface', () => ({
  default: () => { throw new Error('Renderer unavailable'); },
}));

it('renders the complete saved data when the lazy renderer fails', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const value = {
      version: 1,
      title: 'Costs',
      sections: [{
        kind: 'bars', heading: 'Dollars', items: [
          { label: 'A', value: '5', detail: 'Weekdays' },
          { label: 'B', value: '8', detail: 'Weekends' },
        ],
      }],
    };
    render(<InteractiveAnswer result={{ value }} invocation="fallback" />);
    const list = await screen.findByRole('list');
    expect(list).toHaveTextContent('A · 5 — Weekdays');
    expect(list).toHaveTextContent('B · 8 — Weekends');
    expect(screen.queryByRole('button', { name: 'Text view' })).toBeNull();
  } finally {
    error.mockRestore();
  }
});
