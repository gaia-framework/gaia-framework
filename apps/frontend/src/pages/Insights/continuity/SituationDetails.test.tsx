import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { SituationDetails } from './SituationDetails';

const situation = {
  id: 'goal',
  title: 'Launch',
  summary: 'Review this update',
  updatedAt: '2026-12-10T10:00:00.000Z',
  history: [],
};
const update = {
  title: 'Build',
  itemId: 'ci',
  reason: 'Check the evidence',
  relationship: 'suggested' as const,
};

describe('Situation evidence', () => {
  it('asks for review and sends the exact displayed evidence revision', () => {
    const onChange = vi.fn();
    const links = [{ ...update, needsReview: true, itemRevision: 7, relation: 'blocks' as const }];
    render(
      <MemoryRouter>
        <SituationDetails
          situation={{ ...situation, links }}
          timeZone="UTC"
          onChange={onChange}
          busy={false}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText('Review changed evidence (1)'));
    const field = screen.getByRole('combobox', { name: 'Relationship to goal for Build' });
    expect((field as HTMLSelectElement).value).toBe('blocks');
    fireEvent.change(field, { target: { value: 'supports' } });
    fireEvent.click(screen.getByText('Confirm again'));
    expect(onChange).toHaveBeenCalledWith({
      action: 'situation_link',
      decision: 'confirm',
      itemId: 'ci',
      itemRevision: 7,
      relation: 'supports',
      id: 'goal',
    });
  });

  it('preserves legacy requests when a server omits item revisions', () => {
    const onChange = vi.fn();
    render(
      <MemoryRouter>
        <SituationDetails
          situation={{ ...situation, links: [update] }}
          timeZone="UTC"
          onChange={onChange}
          busy={false}
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText(/Manage links/));
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByText('Link to goal'));
    expect(onChange).toHaveBeenCalledWith({
      action: 'situation_link',
      id: 'goal',
      itemId: 'ci',
      decision: 'confirm',
    });
  });
});
