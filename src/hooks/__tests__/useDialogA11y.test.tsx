/**
 * @vitest-environment jsdom
 *
 * useDialogA11y (shared by Classic modals and Workspace sheets): a child that
 * autofocuses keeps focus on open, Escape hands focus back to the control that
 * opened the dialog, and Tab wraps between the enabled, visible controls only.
 */
import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { useDialogA11y } from '../useDialogA11y';

function Dialog({ onClose, lastDisabled }: { onClose(): void; lastDisabled?: boolean }) {
  const { contentRef, onKeyDown } = useDialogA11y(onClose);
  return (
    <div ref={contentRef} role="dialog" aria-label="Test" tabIndex={-1} onKeyDown={onKeyDown}>
      <button type="button">First</button>
      <input aria-label="Field" autoFocus />
      <button type="button" hidden>Hidden</button>
      <button type="button" disabled={lastDisabled}>Last</button>
    </div>
  );
}

function Harness({ lastDisabled }: { lastDisabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      {open && <Dialog onClose={() => setOpen(false)} lastDisabled={lastDisabled} />}
    </>
  );
}

const openDialog = () => {
  const opener = screen.getByRole('button', { name: 'Open' });
  opener.focus();
  fireEvent.click(opener);
  return opener;
};

describe('useDialogA11y', () => {
  it('leaves focus on a child that autofocused', () => {
    render(<Harness />);
    openDialog();
    expect(screen.getByRole('textbox', { name: 'Field' })).toHaveFocus();
  });

  it('Escape closes and returns focus to the opener', () => {
    render(<Harness />);
    const opener = openDialog();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('Tab from the last enabled control wraps to the first while the last button is disabled', () => {
    render(<Harness lastDisabled />);
    openDialog();
    const dialog = screen.getByRole('dialog');
    const field = screen.getByRole('textbox', { name: 'Field' });
    field.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'First' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(field).toHaveFocus();
  });
});
