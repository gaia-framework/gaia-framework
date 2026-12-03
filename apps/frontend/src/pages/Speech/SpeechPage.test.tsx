import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import SpeechPage from './SpeechPage';

const mocks = vi.hoisted(() => ({ transcriptionCleanup: vi.fn(), translationCleanup: vi.fn() }));
vi.mock('./MyVoices', () => ({ default: () => <div>My voices workspace</div> }));
vi.mock('../../hooks/useTheme', () => ({ useTheme: () => ({ theme: 'dark' }) }));
vi.mock('../Transcription/TranscriptionPage', () => ({
  default: function MockTranscriptionPage() {
    useEffect(() => () => mocks.transcriptionCleanup(), []);
    return <div>Transcription workspace</div>;
  },
}));
vi.mock('../Translation/TranslationPage', () => ({
  default: function MockTranslationPage() {
    useEffect(() => () => mocks.translationCleanup(), []);
    return <div>Translation workspace</div>;
  },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe('Speech navigation', () => {
  it('has one page heading and unmounts inactive tools rather than hiding audio sessions', () => {
    render(
      <MemoryRouter initialEntries={['/speech/transcription']}>
        <Routes>
          <Route path="/speech/:mode" element={<SpeechPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('link', { name: /Transcription Audio/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    fireEvent.click(screen.getByRole('link', { name: /Translation Live/ }));
    expect(screen.queryByText('Transcription workspace')).not.toBeInTheDocument();
    expect(mocks.transcriptionCleanup).toHaveBeenCalledOnce();
    expect(screen.getByText('Translation workspace')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: /Transcription Audio/ }));
    expect(mocks.translationCleanup).toHaveBeenCalledOnce();
  });
  it('normalizes unknown speech modes to transcription', () => {
    render(
      <MemoryRouter initialEntries={['/speech/unknown']}>
        <Routes>
          <Route path="/speech/:mode" element={<SpeechPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('Transcription workspace')).toBeInTheDocument();
  });
});
