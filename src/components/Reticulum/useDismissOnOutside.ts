/**
 * Closes a popover on a pointer press outside it or on Escape. Uses
 * `pointerdown` so a tap closes it on touch screens too.
 */
import { useEffect, type RefObject } from 'react';

export function useDismissOnOutside(
  open: boolean,
  refs: ReadonlyArray<RefObject<HTMLElement | null>>,
  onClose: () => void,
): void {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: Event) => {
      const target = e.target as Node | null;
      if (target && refs.some(r => r.current?.contains(target))) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
    // refs are stable ref objects; onClose is read fresh each open.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #6709 refs array is recreated each render but holds stable ref objects
  }, [open, onClose]);
}
