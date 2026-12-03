import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, ListGroup, Spinner } from 'react-bootstrap';
import { FiBookOpen, FiDownload, FiFileText, FiRefreshCw, FiTrash2 } from 'react-icons/fi';
import type { EmbeddingService } from '../../services/EmbeddingService';
import FileUpload from './FileUpload';
import './KnowledgeImports.css';
import ResourceProjectDialog from '../../pages/Projects/ResourceProjectDialog';
import ProjectAssociation from '../../pages/Projects/ProjectAssociation';

type ImportPage = Awaited<ReturnType<EmbeddingService['listImports']>>;

export default function KnowledgeImports({
  embeddingService,
  projectId,
}: Readonly<{ embeddingService: EmbeddingService; projectId?: string }>) {
  const [page, setPage] = useState<ImportPage>({ items: [], hasMore: false });
  const [moving, setMoving] = useState<ImportPage['items'][number] | null>(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const activeList = useRef<AbortController | null>(null);
  const activeDelete = useRef<AbortController | null>(null);
  const activeAction = useRef<AbortController | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [actionKind, setActionKind] = useState<'download' | 'retry'>('download');

  const refresh = useCallback(
    async (nextOffset = 0, quiet = false) => {
      if (quiet && activeList.current) return;

      activeList.current?.abort();
      const controller = new AbortController();
      activeList.current = controller;
      if (!quiet) {
        setLoading(true);
        setError('');
      }

      try {
        const result = await embeddingService.listImports(nextOffset, controller.signal, projectId);
        if (controller.signal.aborted) return;

        setPage(result);
        setError('');
        setOffset(nextOffset);
        if (!quiet) setConfirmation(null);
      } catch {
        if (!controller.signal.aborted) setError('Could not load your knowledge. Try Refresh.');
      } finally {
        if (activeList.current === controller) activeList.current = null;
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [embeddingService, projectId],
  );

  useEffect(() => {
    void refresh();
    return () => {
      activeList.current?.abort();
      activeDelete.current?.abort();
      activeAction.current?.abort();
    };
  }, [refresh]);

  const processing = page.items.some((item) =>
    ['uploading', 'queued', 'extracting', 'indexing'].includes(item.status),
  );
  useEffect(() => {
    if (!processing) return;

    const timer = setInterval(() => void refresh(offset, true), 3000);
    return () => clearInterval(timer);
  }, [processing, offset, refresh]);

  const act = async (id: string, name: string, retry = false) => {
    if (activeAction.current) return;

    const controller = new AbortController();
    activeAction.current = controller;
    setActionId(id);
    setActionKind(retry ? 'retry' : 'download');
    setError('');

    try {
      if (retry) {
        await embeddingService.retryDocument(id, controller.signal);
        if (!controller.signal.aborted) await refresh(offset);
      } else {
        const blob = await embeddingService.downloadDocument(id, controller.signal);
        if (controller.signal.aborted) return;

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error_) {
      if (!controller.signal.aborted)
        setError(error_ instanceof Error ? error_.message : 'Document operation failed.');
    } finally {
      activeAction.current = null;
      if (!controller.signal.aborted) setActionId(null);
    }
  };

  const remove = async (id: string) => {
    if (activeDelete.current) return;

    const controller = new AbortController();
    activeDelete.current = controller;
    setDeleting(true);
    setError('');

    try {
      await embeddingService.deleteImport(id, controller.signal);
      if (!controller.signal.aborted) await refresh();
    } catch {
      if (!controller.signal.aborted)
        setError('Could not confirm deletion. Refresh the list before retrying.');
    } finally {
      activeDelete.current = null;
      if (!controller.signal.aborted) setDeleting(false);
    }
  };

  return (
    <section aria-label="Your knowledge" className="knowledge-panel">
      <FileUpload projectId={projectId} embeddingService={embeddingService} onUploaded={() => void refresh()} />
      <div className="knowledge-references">
        <div className="knowledge-library-heading">
          <div>
            <h6>Your references</h6>
            <p>{projectId ? 'References saved in this project.' : 'Your personal and project references. Access in chats follows each project’s memory mode.'}</p>
          </div>
          <Button
            size="sm"
            variant="outline-secondary"
            disabled={loading || deleting}
            onClick={() => void refresh()}
          >
            <FiRefreshCw aria-hidden="true" /> Refresh
          </Button>
        </div>
        {error && <Alert variant="danger">{error}</Alert>}
        {loading && (
          <output className="knowledge-loading">
            <Spinner size="sm" aria-hidden="true" /> Loading knowledge…
          </output>
        )}
        {!loading && !error && page.items.length === 0 && (
          <div className="knowledge-empty">
            <FiBookOpen aria-hidden="true" />
            <strong>No knowledge imported yet.</strong>
            <p>Add a manual or a set of notes to get started.</p>
          </div>
        )}
        <ListGroup
          className="knowledge-document-list"
          as="ul"
          aria-label="Imported references"
          aria-busy={loading}
        >
          {page.items.map((item) => (
            <ListGroup.Item key={item.id} as="li">
              <div className="knowledge-document-row">
                <span className="knowledge-document-icon" aria-hidden="true">
                  <FiFileText />
                </span>
                <div className="knowledge-document-copy">
                  <strong>{item.sourceName ?? 'Earlier text import'}</strong>
                  <span>
                    Added{' '}
                    {new Date(item.createdAt).toLocaleDateString(undefined, {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                    })}
                  </span>
                  <ProjectAssociation projectId={item.projectId} />
                  <span className={`knowledge-document-status is-${item.status ?? 'ready'}`}>
                    <DocumentStatus status={item.status ?? 'ready'} />
                  </span>
                  {!item.originalAvailable && <span>Text-only reference · no original file</span>}
                  {item.errorCode && (
                    <span className="knowledge-document-error">{documentError(item.errorCode)}</span>
                  )}
                  {item.status === 'failed' && item.provider === 'azure' && (
                    <span>Retrying may start another billable Azure analysis.</span>
                  )}
                </div>
                <div className="knowledge-document-actions">
                  {['ready', 'failed'].includes(item.status ?? 'ready') && <Button size="sm" variant="outline-secondary" disabled={loading || deleting || Boolean(actionId)} onClick={() => setMoving(item)}>Move</Button>}
                  {item.originalAvailable && item.status !== 'uploading' && (
                    <Button
                      size="sm"
                      variant="outline-secondary"
                      disabled={Boolean(actionId)}
                      onClick={() => void act(item.id, item.sourceName ?? 'document')}
                    >
                      {actionId === item.id && actionKind === 'download' ? (
                        <>
                          <Spinner size="sm" aria-hidden="true" /> Downloading…
                        </>
                      ) : (
                        <>
                          <FiDownload aria-hidden="true" /> Download
                        </>
                      )}
                    </Button>
                  )}
                  {item.status === 'failed' && canRetryDocument(item.errorCode) && (
                    <Button
                      size="sm"
                      variant="outline-secondary"
                      disabled={Boolean(actionId)}
                      onClick={() => void act(item.id, '', true)}
                    >
                      {actionId === item.id && actionKind === 'retry' ? (
                        <>
                          <Spinner size="sm" aria-hidden="true" /> Retrying…
                        </>
                      ) : (
                        'Retry processing'
                      )}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline-danger"
                    className="knowledge-delete"
                    aria-label={`Delete ${item.sourceName ?? 'Earlier text import'}`}
                    disabled={loading || deleting}
                    onClick={() => setConfirmation(item.id)}
                  >
                    <FiTrash2 aria-hidden="true" /> <span>Delete</span>
                  </Button>
                </div>
              </div>
              {confirmation === item.id && (
                <div className="knowledge-delete-confirmation" role="alert">
                  <strong>Remove this document from your knowledge?</strong>
                  <p>
                    Processing will stop, its original file will be removed and its text will leave knowledge
                    search. Existing chat messages will stay.
                  </p>
                  <div className="knowledge-confirmation-actions">
                    <Button size="sm" variant="danger" disabled={deleting} onClick={() => void remove(item.id)}>
                      {deleting ? 'Deleting…' : 'Confirm delete'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline-secondary"
                      disabled={deleting}
                      onClick={() => setConfirmation(null)}
                    >
                      Keep document
                    </Button>
                  </div>
                </div>
              )}
            </ListGroup.Item>
          ))}
        </ListGroup>
        <div className="knowledge-pagination">
          {!loading && page.items.length > 0 && (offset > 0 || page.hasMore) && (
            <span>
              Showing {offset + 1}–{offset + page.items.length}
            </span>
          )}
          {offset > 0 && (
            <Button
              size="sm"
              variant="outline-secondary"
              disabled={loading || deleting}
              onClick={() => void refresh(Math.max(0, offset - 20))}
            >
              Previous
            </Button>
          )}
          {page.hasMore && (
            <Button
              size="sm"
              variant="outline-secondary"
              disabled={loading || deleting}
              onClick={() => void refresh(offset + 20)}
            >
              Next
            </Button>
          )}
        </div>
      </div>
      {moving && <ResourceProjectDialog name={moving.sourceName ?? 'Earlier text import'} projectId={moving.projectId} onClose={() => setMoving(null)} onMove={async destination => {
        await embeddingService.moveDocument(moving.id, destination);
        await refresh();
      }} />}
    </section>
  );
}

function documentError(code: string): string {
  switch (code) {
    case 'document_ocr_required':
      return 'This PDF appears to contain a scanned page without a readable body text layer. Upload a text-based copy, or upload it again after your administrator enables OCR.';
    case 'document_incomplete_extraction':
      return 'The service did not return every page. Split the PDF into smaller files, or ask your administrator to check the document processing service limits before retrying.';
    case 'document_too_much_text':
      return 'Too much text. Split this document into smaller files.';
    case 'document_too_many_pages':
      return 'Too many pages. Split the PDF into files of up to 500 pages.';
    case 'document_invalid_pdf':
      return 'The PDF could not be read. Check that it opens and is not password protected.';
    case 'document_no_text':
      return 'No readable text was found. Upload a document with text or use OCR for a scan.';
    case 'processing_interrupted':
      return 'Processing was interrupted. You can retry when you are ready.';
    default:
      return 'Processing failed. Try again, or contact your administrator if it keeps happening.';
  }
}

function canRetryDocument(code: string | null): boolean {
  return ![
    'document_ocr_required',
    'document_invalid_pdf',
    'document_too_much_text',
    'document_too_many_pages',
    'document_no_text',
  ].includes(code ?? '');
}

function DocumentStatus({ status }: Readonly<{ status: string }>) {
  const labels: Record<string, string> = {
    uploading: 'Saving original…',
    queued: 'Waiting to process…',
    extracting: 'Reading document…',
    indexing: 'Preparing for search…',
    ready: 'Ready',
    failed: 'Needs attention',
    deleting: 'Removing…',
  };
  const busy = ['uploading', 'queued', 'extracting', 'indexing'].includes(status);

  return (
    <>
      {busy && <Spinner size="sm" aria-hidden="true" />} {labels[status] ?? status}
    </>
  );
}
