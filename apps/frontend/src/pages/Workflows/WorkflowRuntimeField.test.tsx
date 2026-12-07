import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { runtimeAcceptsWork, WorkflowRuntimeField } from './WorkflowRuntimeField';

const native = { id: 'native', engine: 'native' as const };
const cloud = { id: 'temporal-cloud', engine: 'temporal' as const };

it('shows one runtime directly and prevents admission when it drains', () => {
  const caps = { defaultProfile: native.id, runtimeProfiles: [{ ...native, acceptingNewExecutions: false }] };
  render(<WorkflowRuntimeField caps={caps} value="" change={vi.fn()} />);
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.getByLabelText('Runtime')).toHaveTextContent('native · draining');
  expect(runtimeAcceptsWork(caps, '')).toBe(false);
});

it('shows the default once and allows selection of other accepting profiles', async () => {
  const caps = { defaultProfile: native.id, runtimeProfiles: [native, cloud] };
  const change = vi.fn();
  render(<WorkflowRuntimeField caps={caps} value="" change={change} />);
  expect(screen.getAllByRole('option')).toHaveLength(2);
  expect(screen.getByRole('combobox')).toHaveValue(native.id);
  await userEvent.selectOptions(screen.getByRole('combobox'), cloud.id);
  expect(change).toHaveBeenCalledWith(cloud.id);
  expect(runtimeAcceptsWork(caps, cloud.id)).toBe(true);
});
