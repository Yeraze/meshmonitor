/**
 * @vitest-environment jsdom
 *
 * useDialogA11y's focus trap: Tab wraps between the first and last controls
 * Tab can actually reach, so a control it skips (tabindex -1, disabled,
 * aria-disabled, inert or hidden) is never the "last" one focus leaves from.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useDialogA11y } from './useDialogA11y';

function Dialog({ children }: { children: ReactNode }) {
  const { contentRef, onKeyDown } = useDialogA11y(vi.fn());
  return (
    <div ref={contentRef} role="dialog" tabIndex={-1} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

describe('useDialogA11y focus trap', () => {
  it.each([
    ['a link with tabindex -1', <a key="x" href="#x" tabIndex={-1}>skip</a>],
    ['an aria-disabled link', <a key="x" href="#x" aria-disabled="true">skip</a>],
    ['a link inside an inert block', <div key="x" inert><a href="#x">skip</a></div>],
    ['a disabled button with a tabindex', <button key="x" type="button" disabled tabIndex={0}>skip</button>],
    ['a button with tabindex -1', <button key="x" type="button" tabIndex={-1}>skip</button>],
  ])('Tab from the last reachable control wraps to the first, past %s', (_label, skipped) => {
    render(
      <Dialog>
        <button type="button">first</button>
        <button type="button">last</button>
        {skipped}
      </Dialog>,
    );
    const last = screen.getByRole('button', { name: 'last' });
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'first' }));
  });

  it('Shift+Tab from the first control wraps to the last reachable one', () => {
    render(
      <Dialog>
        <button type="button">first</button>
        <a href="#y">last</a>
        <a href="#x" tabIndex={-1}>skip</a>
      </Dialog>,
    );
    const first = screen.getByRole('button', { name: 'first' });
    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'last' }));
  });
});
