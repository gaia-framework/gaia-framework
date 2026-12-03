import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import ImageModal from './ImageModal';

describe('ImageModal', () => {
  it('renders above the application in a portal and closes from its button or backdrop', () => {
    const onClose = vi.fn();
    const view = render(<ImageModal show onClose={onClose} imageSrc="data:image/png;base64,image" />);

    const dialog = screen.getByRole('dialog', { name: 'Image preview' });
    expect(document.body).toContainElement(dialog);
    expect(view.container).not.toContainElement(dialog);
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.click(screen.getByAltText('Full-size view'));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Close image preview' }));
    expect(onClose).toHaveBeenCalledOnce();

    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);

    view.unmount();
    expect(document.body.style.overflow).toBe('');
  });

  it('closes when Escape is pressed', () => {
    const onClose = vi.fn();
    render(<ImageModal show onClose={onClose} imageSrc="data:image/png;base64,image" />);

    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Image preview' }), { key: 'Escape' });

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('moves focus into the preview and restores it to the opener', async () => {
    const user = userEvent.setup();
    const Harness = () => {
      const [show, setShow] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setShow(true)}>Open preview</button>
          <ImageModal show={show} onClose={() => setShow(false)} imageSrc="data:image/png;base64,image" />
        </>
      );
    };

    render(<Harness />);

    const opener = screen.getByRole('button', { name: 'Open preview' });
    await user.click(opener);
    expect(screen.getByRole('button', { name: 'Close image preview' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'Close image preview' }));
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
