import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import RunFailureNotice from './RunFailureNotice';

describe('RunFailureNotice', () => {
  it.each([
    ['provider_authentication_failed', 'The model provider rejected the configured credentials. Ask your GAIA administrator to check the provider configuration.'],
    ['provider_access_denied', 'The configured provider account is not permitted to use this model. Ask your GAIA administrator to check model access and API-key restrictions.'],
    ['provider_model_unavailable', 'The selected model is unavailable to the configured provider account or API endpoint. Check model availability or choose another model.'],
  ])('renders restored %s failures without a retry action', (code, message) => {
    const onRetry = vi.fn();
    render(<RunFailureNotice failure={{
      runId: 'restored-run', code, message, retryable: false, createdAt: 1, retryDraft: 'saved prompt',
    }} onRetry={onRetry} />);
    expect(screen.getByRole('status')).toHaveTextContent(message);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('announces the sanitized failure message', () => {
    render(<RunFailureNotice failure={{
      runId: 'run-1',
      code: 'provider_request_rejected',
      message: 'The model provider rejected this request.',
      retryable: false,
      createdAt: 1,
    }} />);

    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Response not completed');
    expect(notice).toHaveTextContent('The model provider rejected this request.');
    expect(notice).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('distinguishes an output limit from other incomplete responses', () => {
    const message = 'Ask for a shorter answer or split the request into steps.';
    render(<RunFailureNotice failure={{
      runId: 'truncated', code: 'llm_output_limit_reached', message, retryable: true, createdAt: 1,
    }} />);

    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Output limit reached');
    expect(notice).toHaveTextContent(message);
    expect(notice).not.toHaveTextContent('Response not completed');
  });

  it('restores a retryable request through the explicit action', () => {
    const failure = {
      runId: 'run-2',
      code: 'provider_unavailable',
      message: 'The selected model provider is temporarily unavailable.',
      retryable: true,
      createdAt: 2,
      retryDraft: 'Try this again',
    };
    const onRetry = vi.fn();

    render(<RunFailureNotice failure={failure} onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(onRetry).toHaveBeenCalledOnce();
    expect(onRetry).toHaveBeenCalledWith(failure);
  });
});
