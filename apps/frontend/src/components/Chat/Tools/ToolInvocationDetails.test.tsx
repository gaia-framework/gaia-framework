import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ToolInvocationDetails from './ToolInvocationDetails';

vi.mock('../../../hooks/useServices', () => ({
  useServices: () => ({ mediaService: { getMedia: vi.fn() } }),
}));

describe('ToolInvocationDetails', () => {
  it('renders typed runtime outputs as downloadable media', () => {
    render(<ToolInvocationDetails item={{
      type: 'tool_invocation',
      toolInvocationId: 'tool-1',
      toolId: 'runtime_executor',
      functionName: 'execute_runtime',
      status: 'completed',
      displayResult: {
        value: {
          runtimeType: 'node',
          outputs: [{
            type: 'file',
            mediaId: 'media-1',
            url: 'https://media.example/output.zip',
            urlExpiresAt: '2099-01-01T00:00:00.000Z',
            fileName: 'output.zip',
            mimeType: 'application/zip',
            fileSize: 2048,
          }],
        },
        redactions: [],
        collapsed: [],
      },
    }} />);

    expect(screen.getByRole('link', { name: /output.zip/i })).toHaveAttribute(
      'href',
      'https://media.example/output.zip',
    );
    expect(screen.getByText('application/zip · 2.0 KB')).toBeInTheDocument();
    expect(screen.getByText('Result')).toBeInTheDocument();
  });
});
