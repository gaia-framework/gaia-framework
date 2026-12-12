import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LLMInfo } from '@gaia-framework/browser-sdk';
import { describe, expect, it, vi } from 'vitest';
import ModelPicker from './ModelPicker';

vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));

const models = Array.from({ length: 18 }, (_, i) => `provider/model-${i}`);
const modelCatalog = [
  { id: models[0], provider: 'Direct', displayName: 'Shared model' },
  { id: models[1], provider: 'Gateway', displayName: 'Shared model' },
] as LLMInfo[];

describe('ModelPicker', () => {
  it('keeps a small native select with a disabled saved route when a provider is offline', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ModelPicker id="native" value="saved/model" models={['online/model', 'online/model']} onChange={onChange} />);
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('option', { name: 'saved/model' })).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByRole('combobox'), 'online/model');
    expect(onChange).toHaveBeenCalledWith('online/model');
  });

  it('filters by provider and selects the matching route despite duplicate display names', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<ModelPicker id="models" value={models[0]} models={models} modelCatalog={modelCatalog} onChange={onChange} />);
    const input = screen.getByRole('combobox');
    expect(input).toHaveValue('Shared model · Direct');
    await user.click(input);
    await user.clear(input);
    await user.type(input, 'gateway');
    expect(screen.getByRole('option')).toHaveTextContent('provider/model-1');
    expect(screen.getByRole('option')).toHaveTextContent('Shared model · Gateway');
    expect(onChange).not.toHaveBeenCalled();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith(models[1]);
  });

  it('reopens the list from the focused input and the dedicated popup button', async () => {
    const user = userEvent.setup();
    render(<ModelPicker id="models" value={models[0]} models={models} onChange={vi.fn()} />);
    const input = screen.getByRole('combobox');

    await user.tab();
    expect(input).toHaveFocus();
    expect(screen.getByRole('listbox')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await user.click(input);
    expect(screen.getByRole('listbox')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('listbox')).toBeVisible();
  });

  it('keeps Enter in the model search from submitting the previous model to a parent form', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    render(
      <form onSubmit={event => { event.preventDefault(); onSubmit(); }}>
        <ModelPicker id="task-model" value={models[0]} models={models} onChange={onChange} />
        <button type="submit">Save</button>
      </form>,
    );

    const input = screen.getByRole('combobox');
    await user.clear(input);
    await user.type(input, 'missing{Enter}');
    expect(screen.getByText('No matching models')).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, 'model-17{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenCalledWith(models[17]);
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('preserves a saved task route and allows reverting to the server default', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ModelPicker id="task" value="saved/model" models={models} onChange={onChange}
        defaultLabel="Server default" savedLabel="(saved model)" />
    );
    await user.click(screen.getByRole('combobox'));
    expect(screen.getByRole('option', { name: /saved model/ })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('option', { name: 'Server default' }));
    expect(onChange).toHaveBeenCalledWith('');
  });
});
