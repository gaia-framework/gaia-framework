import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegrationDownloadLink } from './IntegrationDownloadLink';

const downloads = vi.hoisted(() => ({ google: vi.fn(), microsoft: vi.fn() }));
vi.mock('../../hooks/useServices', () => ({
  useServices: () => ({
    integrationsService: {
      downloadGoogleFile: downloads.google, downloadMicrosoftFile: downloads.microsoft,
    }
  })
}));
const id = 'a'.repeat(32);
const bytes = new Uint8Array([0, 255, 13, 10, 97]);
const response = () => new Response(bytes, { headers: { 'Content-Disposition': "attachment; filename*=UTF-8''report.txt" } });

beforeEach(() => {
  downloads.google.mockReset();
  downloads.microsoft.mockReset();
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:integration');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe.each(['google', 'microsoft'] as const)('%s IntegrationDownloadLink', provider => {
  it('uses only its authenticated provider service, preserves original bytes and cleans up on unmount', async () => {
    downloads[provider].mockResolvedValue(response());
    const view = render(<IntegrationDownloadLink provider={provider} downloadId={id}>Report</IntegrationDownloadLink>);

    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));

    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledOnce());

    expect(downloads[provider]).toHaveBeenCalledWith(id, expect.any(AbortSignal));
    expect(downloads[provider === 'google' ? 'microsoft' : 'google']).not.toHaveBeenCalled();
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;

    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);

    expect(blob.type).toBe('application/octet-stream');
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    view.unmount();

    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:integration');
  });

  it('shows a safe provider-specific expired/unavailable error and retries only on an explicit click', async () => {
    downloads[provider].mockRejectedValue(new Error('PRIVATE_RESPONSE_BODY'));
    render(<IntegrationDownloadLink provider={provider} downloadId={id}>Report</IntegrationDownloadLink>);
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));

    const error = await screen.findByRole('alert');

    expect(error).toHaveTextContent('unavailable or expired');
    expect(error).toHaveTextContent(provider === 'google' ? 'Google connection' : 'Microsoft connection');
    expect(error).not.toHaveTextContent('PRIVATE_RESPONSE_BODY');
    expect(downloads[provider]).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Report' })).toBeEnabled();
    downloads[provider].mockResolvedValue(response());
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));

    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledOnce());

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('cancels a pending download and ignores its late result while a retry runs', async () => {
    let first: (value: Response) => void = () => {};
    let second: (value: Response) => void = () => {};
    downloads[provider].mockImplementationOnce(() => new Promise<Response>(resolve => { first = resolve; }))
      .mockImplementationOnce(() => new Promise<Response>(resolve => { second = resolve; }));
    render(<IntegrationDownloadLink provider={provider} downloadId={id}>Report</IntegrationDownloadLink>);
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));

    expect(screen.getByRole('status')).toHaveTextContent('Downloading');
    const signal = downloads[provider].mock.calls[0][1] as AbortSignal;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel download' }));

    expect(signal.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));

    await act(async () => { first(response()); });

    expect(URL.createObjectURL).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Downloading');

    await act(async () => { second(response()); });

    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('aborts on unmount and never creates a blob for the late response', async () => {
    let finish: (value: Response) => void = () => {};
    downloads[provider].mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
    const view = render(<IntegrationDownloadLink provider={provider} downloadId={id}>Report</IntegrationDownloadLink>);
    fireEvent.click(screen.getByRole('button', { name: 'Report' }));
    const signal = downloads[provider].mock.calls[0][1] as AbortSignal;
    view.unmount();

    expect(signal.aborted).toBe(true);

    await act(async () => { finish(response()); });

    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

it('aborts an old provider request when the same opaque id appears under another provider', async () => {
  let oldResponse: (value: Response) => void = () => {};
  let currentResponse: (value: Response) => void = () => {};
  downloads.google.mockImplementation(() => new Promise<Response>(resolve => { oldResponse = resolve; }));
  downloads.microsoft.mockImplementation(() => new Promise<Response>(resolve => { currentResponse = resolve; }));
  const view = render(<IntegrationDownloadLink provider="google" downloadId={id}>Report</IntegrationDownloadLink>);
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));
  const oldSignal = downloads.google.mock.calls[0][1] as AbortSignal;
  view.rerender(<IntegrationDownloadLink provider="microsoft" downloadId={id}>Report</IntegrationDownloadLink>);

  expect(oldSignal.aborted).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Report' }));

  expect(downloads.microsoft).toHaveBeenCalledWith(id, expect.any(AbortSignal));

  await act(async () => { oldResponse(response()); });

  expect(URL.createObjectURL).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('Downloading');

  await act(async () => { currentResponse(response()); });

  expect(URL.createObjectURL).toHaveBeenCalledOnce();
});
