import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import PromptVariableModal from './PromptVariableModal';

describe('PromptVariableModal', () => {
  it('keeps unique variables editable and submits the prompt instructions', () => {
    const onChangeVariable = vi.fn();
    const onSubmit = vi.fn();

    render(
      <PromptVariableModal
        open
        theme="dark"
        promptName="Introduction"
        variables={['name', 'style', 'name']}
        variableValues={{ name: '', style: 'friendly' }}
        onChangeVariable={onChangeVariable}
        onSubmit={onSubmit}
        onClose={vi.fn()}
        disabled={false}
      />,
    );

    expect(screen.getByText('Introduction')).toBeInTheDocument();
    expect(screen.getAllByLabelText('name')).toHaveLength(1);
    expect(screen.getByLabelText('name')).toBeInTheDocument();
    expect(screen.getByLabelText('style')).toHaveValue('friendly');

    fireEvent.change(screen.getByLabelText('name'), { target: { value: 'Example User' } });
    expect(onChangeVariable).toHaveBeenCalledWith('name', 'Example User');

    fireEvent.click(screen.getByRole('button', { name: 'Set Instructions' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });
});
