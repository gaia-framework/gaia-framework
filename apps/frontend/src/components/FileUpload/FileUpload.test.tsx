import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import FileUpload from './FileUpload';
import type { EmbeddingService } from '../../services/EmbeddingService';

function selectFile(name: string, text: string) {
  const file = new File([text], name);
  Object.defineProperties(file, {
    text: { value: async () => text },
    arrayBuffer: { value: async () => new ArrayBuffer(8) },
  });
  fireEvent.change(screen.getByLabelText('Document'), { target: { files: [file] } });
}

describe('Knowledge upload', () => {
  it('describes an invalid selection before upload and clears the issue when it is replaced', () => {
    const uploadDocument = vi.fn();
    render(<FileUpload embeddingService={{ uploadDocument }} />);
    selectFile('Archive.zip', 'Unsupported document');
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a PDF, Markdown or UTF-8 text file.');
    expect(screen.getByLabelText('Document')).toBeInvalid();
    expect(screen.queryByText(/Ready to add/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Add knowledge' })).toBeDisabled();

    selectFile('Manual.MD', 'Valid document');
    expect(screen.getByText('14 B · Ready to add')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Document')).toBeValid();
    expect(screen.getByRole('button', { name: 'Add knowledge' })).toBeEnabled();
    expect(uploadDocument).not.toHaveBeenCalled();
  });

  it('uploads the original once while acceptance is pending, then refreshes', async () => {
    let finish!: () => void;
    const uploadDocument = vi.fn<EmbeddingService['uploadDocument']>(
      () =>
        new Promise<{ id: string }>((resolve) => {
          finish = () => resolve({ id: 'document-1' });
        }),
    );
    const onUploaded = vi.fn();
    render(<FileUpload embeddingService={{ uploadDocument }} onUploaded={onUploaded} />);
    selectFile('Manual.md', 'A blue triangle.');

    fireEvent.click(screen.getByRole('button', { name: 'Add knowledge' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add knowledge' }));
    await waitFor(() => expect(uploadDocument).toHaveBeenCalledTimes(1));

    expect(uploadDocument).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Manual.md' }),
      expect.any(String),
      expect.any(AbortSignal),
      undefined,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Uploading document…');
    expect(screen.getByLabelText('Document')).toBeDisabled();
    await act(async () => finish());
    expect(onUploaded).toHaveBeenCalledOnce();
    expect(screen.getByText(/Document accepted/)).toBeInTheDocument();
  });

  it('sends PDFs unchanged without reading their contents in the browser', async () => {
    const uploadDocument = vi.fn().mockResolvedValue({ id: 'document-1' });
    render(<FileUpload embeddingService={{ uploadDocument }} />);
    const file = new File(['%PDF-fixture'], 'Scan.PDF');
    const read = vi.fn().mockRejectedValue(new Error('Browser must not extract'));
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    fireEvent.change(screen.getByLabelText('Document'), { target: { files: [file] } });

    fireEvent.click(screen.getByRole('button', { name: 'Add knowledge' }));

    expect(await screen.findByText(/Document accepted/)).toBeInTheDocument();
    expect(uploadDocument).toHaveBeenCalledWith(file, expect.any(String), expect.any(AbortSignal), undefined);
    expect(read).not.toHaveBeenCalled();
  });

  it('aborts an abandoned request and does not present its late result as success', async () => {
    let finish!: () => void;
    const uploadDocument = vi.fn<EmbeddingService['uploadDocument']>(
      () =>
        new Promise<{ id: string }>((resolve) => {
          finish = () => resolve({ id: 'document-1' });
        }),
    );
    const onUploaded = vi.fn();
    render(<FileUpload embeddingService={{ uploadDocument }} onUploaded={onUploaded} />);
    selectFile('Manual.txt', 'Reference text');
    fireEvent.click(screen.getByRole('button', { name: 'Add knowledge' }));
    await waitFor(() => expect(uploadDocument).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => finish());

    const signal = vi.mocked(uploadDocument).mock.calls[0]?.[2] as AbortSignal | undefined;
    expect(signal?.aborted).toBe(true);
    expect(screen.queryByText(/Document accepted/)).not.toBeInTheDocument();
    expect(screen.getByText(/Refresh the list before retrying/)).toBeInTheDocument();
  });

  it('keeps project association on the original upload request', async () => {
    const uploadDocument = vi.fn().mockResolvedValue({ id: 'document-1' });
    render(<FileUpload embeddingService={{ uploadDocument }} projectId="private-project" />);
    selectFile('Project.md', 'Synthetic project reference.');
    fireEvent.click(screen.getByRole('button', { name: 'Add knowledge' }));

    await screen.findByText(/Document accepted/);
    expect(uploadDocument).toHaveBeenCalledWith(expect.any(File), expect.any(String), expect.any(AbortSignal), 'private-project');
  });

  it('retains the selected file after a failed import and shows a useful error', async () => {
    const uploadDocument = vi.fn().mockRejectedValue(new Error('Embedding provider unavailable'));
    render(<FileUpload embeddingService={{ uploadDocument }} />);
    selectFile('Manual.txt', 'Reference text');

    fireEvent.click(screen.getByRole('button', { name: 'Add knowledge' }));

    expect(await screen.findByText('Embedding provider unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add knowledge' })).toBeEnabled();
  });
});
