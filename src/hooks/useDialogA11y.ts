import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

/**
 * Accessibility behaviors for mount-rendered dialogs (the `mcpm-*`/`mqpm-*`
 * styled packet/route modals, which render only while open and therefore
 * can't use `common/Modal`'s isOpen-driven variant without restyling).
 *
 * Provides the same contract as `common/Modal.tsx`:
 *   - Escape closes the dialog (document-level listener)
 *   - the content element is focused on mount unless a child already took
 *     focus (autoFocus), and focus is restored to the opener on unmount
 *   - Tab / Shift+Tab cycle within the dialog's enabled, visible controls (focus trap)
 *
 * Usage — spread onto the modal *content* element and mark it up as a dialog:
 *   const { contentRef, onKeyDown } = useDialogA11y(onClose);
 *   <div className="mcpm-modal" onClick={onClose} role="presentation">
 *     <div className="mcpm-modal-content" ref={contentRef} role="dialog"
 *          aria-modal="true" tabIndex={-1} onKeyDown={onKeyDown} ...>
 */
export function useDialogA11y(onClose: () => void): {
  contentRef: React.RefObject<HTMLDivElement | null>;
  onKeyDown: (e: React.KeyboardEvent) => void;
} {
  const contentRef = useRef<HTMLDivElement>(null);
  // The opener, read during the first render: a child's autoFocus runs before any effect.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  // Focus the dialog on mount unless focus is already inside it; restore the
  // opener's focus on unmount. Also lock body scroll while open (same contract as common/Modal).
  useEffect(() => {
    const node = contentRef.current;
    if (!node?.contains(document.activeElement)) node?.focus();
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
      // Still in the document: StrictMode's dev re-run, not a close, so focus stays inside.
      if (!node?.isConnected) opener?.focus?.();
    };
  }, [opener]);

  // Escape dismisses.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Focus trap — common/Modal.tsx's focusable query, less the controls Tab
  // never lands on (disabled, aria-disabled, tabindex -1, hidden or inert):
  // one of those as "last" let focus escape.
  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !contentRef.current) return;
    const focusable = [...contentRef.current.querySelectorAll<HTMLElement>(
      'button, [href], input:not([type="hidden"]), select, textarea, [tabindex]',
    )].filter((el) =>
      !el.matches(':disabled')
      && el.getAttribute('tabindex') !== '-1'
      && el.getAttribute('aria-disabled') !== 'true'
      && !el.closest('[hidden], [inert]'));
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }, []);

  return { contentRef, onKeyDown };
}
