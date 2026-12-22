import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ToolInvocationContent from './ToolInvocationContent';

const messageStyles = readFileSync(resolve(process.cwd(), 'src/components/Chat/Messages/Message.css'), 'utf8');

const service = vi.hoisted(() => ({ listImageModels: vi.fn().mockResolvedValue({ models: [] }) }));
vi.mock('../../../hooks/useServices', () => ({ useServices: () => ({ mediaService: { ...service, getMedia: vi.fn() } }) }));

describe('Inline image result spacing', () => {
  it.each(['generate_image', 'edit_image', 'layerize_image'])('removes extra top and horizontal insets only for inline %s results', (functionName) => {
    render(<>
      <style>{messageStyles}</style>
      <div className="message assistant"><ToolInvocationContent fallbackId="image" item={{
        type: 'tool_invocation', toolInvocationId: 'image', toolId: 'images', functionName, status: 'completed',
        displayResult: { value: { layerDocumentId: 'prepared', images: [{ type: 'image', mediaId: 'saved', url: '/saved.png' }] }, redactions: [], collapsed: [] },
      }} /></div>
      <div className="tool-invocation-block"><div className="tool-invocation-details">
        <section className="tool-result-media" data-testid="nested-media" />
      </div></div>
    </>);

    const openLayers = screen.queryByRole('button', { name: 'Open layers' });
    expect(Boolean(openLayers)).toBe(functionName === 'layerize_image');

    const inline = getComputedStyle(screen.getByRole('region', { name: 'Tool output files' }));
    expect(inline.marginInline).toBe('0px');
    expect(inline.marginBlockStart).toBe('0px');
    expect(inline.paddingInline).toBe('0px');
    expect(inline.paddingBlockStart).toBe('0px');
    expect(inline.paddingBottom).toBe('12px');
    expect(inline.gap).toBe('0.55rem');

    const nested = getComputedStyle(screen.getByTestId('nested-media'));
    expect(nested.marginInline).not.toBe('0px');
    expect(nested.paddingInline).not.toBe('0px');
    expect(nested.marginLeft).toBe('5.6px');
    expect(nested.paddingLeft).toBe('12px');
    expect(nested.marginTop).toBe('5.6px');
    expect(nested.paddingTop).toBe('12px');
  });
});
