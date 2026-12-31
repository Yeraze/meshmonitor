import { useCallback, useMemo, useState, type CSSProperties } from 'react';

/** Default widths in px, padding included. Content also takes any space left over. */
const DEFAULT_WIDTHS = {
  number: 52,
  source: 200,
  dir: 35,
  via: 45,
  date: 55,
  time: 110,
  from: 120,
  to: 120,
  type: 120,
  slot: 56,
  snr: 54,
  rssi: 54,
  hops: 54,
  last_hop: 80,
  size: 54,
  content: 200,
};

export type PacketColumnId = keyof typeof DEFAULT_WIDTHS;

export const MIN_COLUMN_WIDTH = 30;
export const MAX_COLUMN_WIDTH = 1200;

export interface PacketColumnLayout<Id extends PacketColumnId = PacketColumnId> {
  order: Id[];
  hidden: Id[];
  widths: Partial<Record<Id, number>>;
}

const clampWidth = (width: number): number =>
  Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, width)));

/**
 * Turn a stored layout into a usable one: drop unknown columns and bad widths,
 * and put a column the stored layout does not know (added in a later release)
 * after its default neighbour.
 */
export function normalizeLayout<Id extends PacketColumnId>(stored: unknown, ids: readonly Id[]): PacketColumnLayout<Id> {
  const raw = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
  const known = (value: unknown): Id[] =>
    Array.isArray(value) ? [...new Set(value)].filter((id): id is Id => ids.includes(id as Id)) : [];

  const order = known(raw.order);
  ids.forEach((id, i) => {
    if (!order.includes(id)) order.splice(i === 0 ? 0 : order.indexOf(ids[i - 1]) + 1, 0, id);
  });

  const hidden = known(raw.hidden);
  const widths: PacketColumnLayout<Id>['widths'] = {};
  const rawWidths = (raw.widths && typeof raw.widths === 'object' ? raw.widths : {}) as Record<string, unknown>;
  for (const id of ids) {
    const width = rawWidths[id];
    if (typeof width === 'number' && Number.isFinite(width)) widths[id] = clampWidth(width);
  }
  return { order, hidden: hidden.length < ids.length ? hidden : [], widths };
}

function readLayout<Id extends PacketColumnId>(storageKey: string, ids: readonly Id[]): PacketColumnLayout<Id> {
  try {
    return normalizeLayout(JSON.parse(localStorage.getItem(storageKey) ?? 'null'), ids);
  } catch {
    return normalizeLayout(null, ids);
  }
}

/**
 * Column order, visibility and widths of a packet table (#7008), kept in this
 * browser. One grid template drives the header and every virtual row, so they
 * cannot drift apart. `ids` must be a module constant.
 */
export function usePacketColumns<Id extends PacketColumnId>(storageKey: string, ids: readonly Id[]) {
  const [layout, setLayout] = useState(() => readLayout(storageKey, ids));

  const update = useCallback((next: PacketColumnLayout<Id>) => {
    setLayout(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Storage full or blocked: the layout still holds until the page closes.
    }
  }, [storageKey]);

  const visible = useMemo(() => layout.order.filter(id => !layout.hidden.includes(id)), [layout]);
  const widthOf = (id: Id): number => layout.widths[id] ?? DEFAULT_WIDTHS[id];

  // Content takes the spare width; with Content hidden, the last column does.
  const fill = visible.find(id => id === 'content') ?? visible[visible.length - 1];
  const tableStyle = {
    '--packet-columns': visible
      .map(id => (id === fill ? `minmax(${widthOf(id)}px, 1fr)` : `${widthOf(id)}px`))
      .join(' '),
    minWidth: `${visible.reduce((sum, id) => sum + widthOf(id), 0)}px`,
  } as CSSProperties;

  return {
    order: layout.order,
    visible,
    tableStyle,
    widthOf,
    isVisible: (id: Id) => visible.includes(id),
    setWidth: (id: Id, width: number) =>
      update({ ...layout, widths: { ...layout.widths, [id]: clampWidth(width) } }),
    resetWidth: (id: Id) => {
      const widths = { ...layout.widths };
      delete widths[id];
      update({ ...layout, widths });
    },
    /** Hide or show a column. The last visible column stays. */
    toggle: (id: Id) => {
      if (layout.hidden.includes(id)) {
        update({ ...layout, hidden: layout.hidden.filter(h => h !== id) });
      } else if (visible.length > 1) {
        update({ ...layout, hidden: [...layout.hidden, id] });
      }
    },
    /** Move a column one place left (-1) or right (1). */
    move: (id: Id, step: -1 | 1) => {
      const from = layout.order.indexOf(id);
      const to = from + step;
      if (to < 0 || to >= layout.order.length) return;
      const order = [...layout.order];
      [order[from], order[to]] = [order[to], order[from]];
      update({ ...layout, order });
    },
    reset: () => update(normalizeLayout(null, ids)),
  };
}

export type PacketColumns<Id extends PacketColumnId = PacketColumnId> = ReturnType<typeof usePacketColumns<Id>>;
