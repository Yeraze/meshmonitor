/**
 * The Unified Telemetry graphs, by section, with the user's own order (#6829).
 * One implementation for the Classic page and the Workspace's Overview ›
 * Telemetry: each layout passes its own class names and its chart renderer.
 *
 * A signed-in user can drag a panel by its handle within its section, or use
 * the Move up / Move down buttons (keyboard and phone friendly). Sections move
 * with their own Move up / Move down buttons. Anonymous viewers see the
 * default order and no controls.
 */
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { UiIcon } from '../icons';
import { DRAG_HANDLE_TOUCH_STYLE } from '../dragHandleStyle';
import { getTelemetryLabel } from '../TelemetryChart';
import { TELEMETRY_CATEGORY_LABELS, type TelemetryCategory } from '../../utils/telemetryCategory';
import { telemetryPanelKey } from '../../utils/telemetryPanelOrder';
import type { CombinedSeries } from '../CombinedTelemetryChart/CombinedTelemetryChart';
import type { TelemetrySection } from './useUnifiedTelemetrySeries';
import styles from './TelemetryPanelSections.module.css';

interface TelemetryPanelSectionsProps {
  sections: TelemetrySection[];
  /** Show the reorder controls (a signed-in user). */
  canReorder: boolean;
  movePanel(category: TelemetryCategory, active: string, over: string): void;
  moveSection(active: TelemetryCategory, over: TelemetryCategory): void;
  renderPanel(series: CombinedSeries): ReactNode;
  sectionClassName?: string;
  titleClassName?: string;
  gridClassName?: string;
}

interface MoveButtonsProps {
  upLabel: string;
  downLabel: string;
  onUp?: () => void;
  onDown?: () => void;
}

function MoveButtons({ upLabel, downLabel, onUp, onDown }: MoveButtonsProps) {
  return (
    <>
      <button type="button" className={styles.move} onClick={onUp} disabled={!onUp} aria-label={upLabel} title={upLabel}>
        <UiIcon name="chevronUp" size={16} />
      </button>
      <button type="button" className={styles.move} onClick={onDown} disabled={!onDown} aria-label={downLabel} title={downLabel}>
        <UiIcon name="chevronDown" size={16} />
      </button>
    </>
  );
}

interface SortablePanelProps {
  id: string;
  name: string;
  canReorder: boolean;
  onUp?: () => void;
  onDown?: () => void;
  children: ReactNode;
}

function SortablePanel({ id, name, canReorder, onUp, onDown, children }: SortablePanelProps) {
  const { t } = useTranslation();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !canReorder,
  });
  return (
    <div
      ref={setNodeRef}
      className={`${styles.panel}${isDragging ? ` ${styles.dragging}` : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-testid="telemetry-panel"
      data-panel-key={id}
    >
      {canReorder && (
        <div className={styles.toolbar}>
          <span
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            className={styles.handle}
            style={DRAG_HANDLE_TOUCH_STYLE}
            aria-label={t('unified.telemetry.reorder.drag', { name })}
            title={t('unified.telemetry.reorder.drag', { name })}
          >
            <UiIcon name="dragHandle" size={16} />
          </span>
          <MoveButtons
            upLabel={t('unified.telemetry.reorder.panel_up', { name })}
            downLabel={t('unified.telemetry.reorder.panel_down', { name })}
            onUp={onUp}
            onDown={onDown}
          />
        </div>
      )}
      {children}
    </div>
  );
}

function Section({
  section,
  label,
  canReorder,
  movePanel,
  onUp,
  onDown,
  renderPanel,
  sectionClassName,
  titleClassName,
  gridClassName,
}: {
  section: TelemetrySection;
  label: string;
  onUp?: () => void;
  onDown?: () => void;
} & Omit<TelemetryPanelSectionsProps, 'sections' | 'moveSection'>) {
  const { t } = useTranslation();
  const { category, items } = section;
  const keys = items.map(telemetryPanelKey);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) movePanel(category, String(active.id), String(over.id));
  };

  return (
    <section className={sectionClassName} aria-label={label}>
      <div className={styles.sectionHeader}>
        <h2 className={titleClassName}>{label}</h2>
        {canReorder && (onUp || onDown) && (
          <div className={styles.sectionMoves}>
            <MoveButtons
              upLabel={t('unified.telemetry.reorder.section_up', { name: label })}
              downLabel={t('unified.telemetry.reorder.section_down', { name: label })}
              onUp={onUp}
              onDown={onDown}
            />
          </div>
        )}
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={keys} strategy={rectSortingStrategy}>
          <div className={gridClassName}>
            {items.map((s, i) => (
              <SortablePanel
                key={keys[i]}
                id={keys[i]}
                name={`${getTelemetryLabel(s.type)} · ${s.nodeName}`}
                canReorder={canReorder}
                onUp={i > 0 ? () => movePanel(category, keys[i], keys[i - 1]) : undefined}
                onDown={i < keys.length - 1 ? () => movePanel(category, keys[i], keys[i + 1]) : undefined}
              >
                {renderPanel(s)}
              </SortablePanel>
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </section>
  );
}

export default function TelemetryPanelSections({ sections, moveSection, ...rest }: TelemetryPanelSectionsProps) {
  const { t } = useTranslation();
  return (
    <>
      {sections.map((section, i) => {
        const { category } = section;
        const prev = sections[i - 1]?.category;
        const next = sections[i + 1]?.category;
        return (
          <Section
            key={category}
            section={section}
            label={t(`telemetry.category.${category}`, TELEMETRY_CATEGORY_LABELS[category])}
            onUp={prev ? () => moveSection(category, prev) : undefined}
            onDown={next ? () => moveSection(category, next) : undefined}
            {...rest}
          />
        );
      })}
    </>
  );
}
