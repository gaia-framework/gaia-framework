import type { LLMInfo } from '@gaia-framework/browser-sdk';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Base64File } from '../../../types';
import { AudioReview, useAudioReview } from './AudioReview';

const model: LLMInfo = {
  id: 'test/audio', type: 'llm', displayName: 'Audio', provider: 'test', providerModel: 'audio',
  inputModalities: ['text', 'audio'], inputLimits: { audioSegmentSeconds: 60 },
};
const recording: Base64File = { type: 'audio/wav', data: '', durationSeconds: 95 };

function Composer({ files, enabled = true }: Readonly<{ files: Base64File[]; enabled?: boolean }>) {
  const { controls, issue, options } = useAudioReview(files, enabled ? model : undefined);
  if (!controls) return null;

  return <>
    <AudioReview controls={controls} busy={false} />
    {issue && <p role="alert">{issue}</p>}
    <output aria-label="Audio request">{JSON.stringify(options)}</output>
  </>;
}

const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('standalone recording review', () => {
  it('preserves a decimal selection across model switches and resets it for a new file', () => {
    const { container, rerender } = render(<Composer files={[recording]} />);
    expect(screen.getByText(/Extra requests/)).toBeVisible();
    change('Audio review', 'range');
    change('Audio start (s)', '0.25');
    change('Audio end (s)', '97');
    expect(screen.getByRole('alert')).toBeVisible();
    change('Audio end (s)', '4.5');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Extra requests/)).toBeNull();
    rerender(<Composer files={[recording]} enabled={false} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<Composer files={[recording]} />);
    expect(JSON.parse(screen.getByLabelText('Audio request').textContent!)).toEqual({
      review: 'range', startSeconds: 0.25, endSeconds: 4.5,
    });
    rerender(<Composer files={[{ ...recording }]} />);
    expect(screen.getByLabelText('Audio review')).toHaveValue('all');
  });

  it('offers ranges only for a single recording and warns about combined duration', () => {
    render(<Composer files={[recording, { ...recording }]} />);
    expect(screen.queryByLabelText('Audio review')).toBeNull();
    expect(screen.getByText(/Extra requests/)).toBeVisible();
    expect(screen.getByLabelText('Audio request')).toBeEmptyDOMElement();
  });
});
