import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, type PacketColumnId, type PacketColumns } from './usePacketColumns';
import styles from './PacketColumns.module.css';

const KEYBOARD_STEP = 10;

function useColumnLabel() {
  const { t } = useTranslation();
  return (id: PacketColumnId): string => {
    if (id === 'number') return '#';
    if (id === 'source') return t('unified.packets.column_source', 'Source');
    return t(`packet_monitor.column.${id}`);
  };
}

/** Header row of a packet table; drag a column's right edge to resize it. */
export function PacketTableHead<Id extends PacketColumnId>({ columns }: { columns: PacketColumns<Id> }) {
  const { t } = useTranslation();
  const label = useColumnLabel();
  const drag = useRef<{ id: Id; startX: number; startWidth: number } | null>(null);

  return (
    <thead>
      <tr>
        {columns.visible.map(id => (
          <th key={id} title={label(id)}>
            {label(id)}
            <span
              className={styles.resizer}
              role="separator"
              aria-orientation="vertical"
              aria-label={t('packet_monitor.columns.resize', { column: label(id), defaultValue: 'Resize {{column}}' })}
              aria-valuenow={columns.widthOf(id)}
              aria-valuemin={MIN_COLUMN_WIDTH}
              aria-valuemax={MAX_COLUMN_WIDTH}
              tabIndex={0}
              title={t('packet_monitor.columns.resize_hint', 'Drag to resize, double-click to reset')}
              onPointerDown={e => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                // The rendered width, as the filling column can be wider than its setting.
                const startWidth = e.currentTarget.parentElement!.getBoundingClientRect().width;
                drag.current = { id, startX: e.clientX, startWidth };
              }}
              onPointerMove={e => {
                const d = drag.current;
                if (d?.id === id && e.clientX !== d.startX) columns.setWidth(id, d.startWidth + e.clientX - d.startX);
              }}
              onPointerUp={() => { drag.current = null; }}
              onPointerCancel={() => { drag.current = null; }}
              onDoubleClick={() => columns.resetWidth(id)}
              onKeyDown={e => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                columns.setWidth(id, columns.widthOf(id) + (e.key === 'ArrowRight' ? KEYBOARD_STEP : -KEYBOARD_STEP));
              }}
            />
          </th>
        ))}
      </tr>
    </thead>
  );
}

/** Strip under the toolbar to show, hide and reorder the columns. */
export function PacketColumnsMenu<Id extends PacketColumnId>({ columns }: { columns: PacketColumns<Id> }) {
  const { t } = useTranslation();
  const label = useColumnLabel();

  return (
    <div className={styles.menu} role="group" aria-label={t('packet_monitor.columns.title', 'Columns')}>
      {columns.order.map((id, i) => {
        const left = t('packet_monitor.columns.move_left', { column: label(id), defaultValue: 'Move {{column}} left' });
        const right = t('packet_monitor.columns.move_right', { column: label(id), defaultValue: 'Move {{column}} right' });
        return (
          <span key={id} className={styles.item}>
            <button type="button" className={styles.move} disabled={i === 0} onClick={() => columns.move(id, -1)} title={left} aria-label={left}>
              <ChevronLeft size={14} />
            </button>
            <label>
              <input
                type="checkbox"
                checked={columns.isVisible(id)}
                disabled={columns.isVisible(id) && columns.visible.length === 1}
                onChange={() => columns.toggle(id)}
              />
              {label(id)}
            </label>
            <button type="button" className={styles.move} disabled={i === columns.order.length - 1} onClick={() => columns.move(id, 1)} title={right} aria-label={right}>
              <ChevronRight size={14} />
            </button>
          </span>
        );
      })}
      <button type="button" className="clear-filters-btn" onClick={columns.reset}>
        {t('packet_monitor.columns.reset', 'Reset columns')}
      </button>
    </div>
  );
}
