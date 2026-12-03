import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { EmbeddingService } from '../../services/EmbeddingService';
import KnowledgeImports from './KnowledgeImports';

vi.mock('./FileUpload', () => ({ default: () => <div>Upload control</div> }));

describe('Knowledge imports', () => {
  it('explains incomplete provider results while retaining download and explicit retry', async () => {
    const listImports = vi.fn().mockResolvedValue({
      items: [
        {
          id: 'partial',
          sourceName: 'Manual.pdf',
          status: 'failed',
          errorCode: 'document_incomplete_extraction',
          originalAvailable: true,
          provider: 'azure',
          createdAt: '2026-11-14T12:00:00Z',
        },
      ],
      hasMore: false,
    });

    render(<KnowledgeImports embeddingService={{ listImports } as unknown as EmbeddingService} />);

    expect(await screen.findByText(/did not return every page/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry processing' })).toBeInTheDocument();
  });

  it('shows original downloads only for retained documents and retries failed processing', async () => {
    const failed = {
      id: 'document-1',
      sourceName: 'Scan.pdf',
      status: 'failed',
      errorCode: 'document_indexing_failed',
      originalAvailable: true,
      provider: 'local',
      createdAt: '2026-11-14T12:00:00Z',
    };
    const listImports = vi
      .fn()
      .mockResolvedValueOnce({ items: [failed], hasMore: false })
      .mockResolvedValue({ items: [{ ...failed, status: 'ready', errorCode: null }], hasMore: false });
    const retryDocument = vi.fn().mockResolvedValue(undefined);
    render(
      <KnowledgeImports embeddingService={{ listImports, retryDocument } as unknown as EmbeddingService} />,
    );

    expect(await screen.findByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(screen.getByText(/Processing failed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry processing' }));

    await waitFor(() => expect(retryDocument).toHaveBeenCalledWith('document-1', expect.any(AbortSignal)));
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry processing' })).not.toBeInTheDocument();
  });

  it.each([
    ['document_ocr_required', /without a readable body text layer/],
    ['document_too_much_text', /Split this document into smaller files/],
  ])('keeps %s downloadable with replacement guidance instead of retry', async (errorCode, message) => {
    const listImports = vi.fn().mockResolvedValue({
      items: [
        {
          id: 'scan',
          sourceName: 'Scan.pdf',
          status: 'failed',
          errorCode,
          originalAvailable: true,
          provider: 'local',
          createdAt: '2026-11-14T12:00:00Z',
        },
      ],
      hasMore: false,
    });

    render(<KnowledgeImports embeddingService={{ listImports } as unknown as EmbeddingService} />);

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry processing' })).not.toBeInTheDocument();
  });

  it('lists legacy imports, asks before deletion and refreshes after confirmed deletion', async () => {
    const listImports = vi
      .fn()
      .mockResolvedValueOnce({
        items: [{ id: 'import-1', sourceName: null, chunkCount: 2, createdAt: '2026-11-14T12:00:00Z' }],
        hasMore: false,
      })
      .mockResolvedValue({ items: [], hasMore: false });
    const deleteImport = vi.fn().mockResolvedValue(undefined);
    const service = { listImports, deleteImport } as unknown as EmbeddingService;
    render(<KnowledgeImports embeddingService={service} />);

    expect(await screen.findByText('Earlier text import')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Earlier text import' }));
    expect(deleteImport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() => expect(deleteImport).toHaveBeenCalledWith('import-1', expect.any(AbortSignal)));
    expect(await screen.findByText('No knowledge imported yet.')).toBeInTheDocument();
  });

  it('shows a recoverable loading error without treating it as an empty library', async () => {
    const listImports = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ items: [], hasMore: false });
    render(<KnowledgeImports embeddingService={{ listImports } as unknown as EmbeddingService} />);

    expect(await screen.findByText(/Could not load your knowledge/)).toBeInTheDocument();
    expect(screen.queryByText('No knowledge imported yet.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByText('No knowledge imported yet.')).toBeInTheDocument();
  });
});
