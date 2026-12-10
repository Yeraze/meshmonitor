/**
 * "This device's Mark all as Read just ran", from the MeshCore sidebar to the
 * open thread (its sibling under the shell), as Classic's scrollToNewestSignal.
 * A window event carrying the source id and the list marked (channels or
 * rooms); a thread of that kind on that source scrolls to its newest.
 */
import { useEffect, useRef } from 'react';

const EVENT = 'meshmonitor:meshcore-marked-all';

export type MarkedAllKind = 'channel' | 'room';

export function announceMarkedAll(sourceId: string, kind: MarkedAllKind): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { sourceId, kind } }));
}

/** Calls `onMarked` when this source's sidebar marks all of `kind` read. */
export function useOnMarkedAll(sourceId: string | undefined, kind: MarkedAllKind, onMarked: () => void): void {
  const latest = useRef(onMarked);
  latest.current = onMarked;
  useEffect(() => {
    if (!sourceId) return;
    const on = (e: Event) => {
      const detail = (e as CustomEvent<{ sourceId: string; kind: MarkedAllKind }>).detail;
      if (detail?.sourceId === sourceId && detail.kind === kind) latest.current();
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [sourceId, kind]);
}
