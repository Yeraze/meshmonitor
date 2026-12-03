import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../icons/UiIcon';
import type { UiIconName } from '../../icons/UiIcon';
import {
  blankPixels,
  floodFill,
  isBlank,
  paintCell,
  paletteCss,
  pixelsToRgba,
  PIXEL_PAINT_BACKGROUND,
  PIXEL_PAINT_COLOR_KEYS,
  PIXEL_PAINT_HISTORY_LIMIT,
  PIXEL_PAINT_INITIAL_COLOR,
  PIXEL_PAINT_PALETTE,
  PIXEL_PAINT_SIDE,
  type PixelPaintTool,
} from '../../../utils/mcoImage/compose/pixelPaint.js';
import type { RgbaImage } from '../../../utils/mcoImage/compose/types.js';
import styles from './PixelPaint.module.css';

const SIDE = PIXEL_PAINT_SIDE;
const CELLS = Array.from({ length: SIDE * SIDE }, (_, i) => i);

const COLOR_DEFAULT: Record<(typeof PIXEL_PAINT_COLOR_KEYS)[number], string> = {
  white: 'White',
  gray: 'Gray',
  black: 'Black',
  red: 'Red',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
};

const TOOLS: ReadonlyArray<{ id: PixelPaintTool; icon: UiIconName; key: string; label: string }> = [
  { id: 'brush', icon: 'paintBrush', key: 'mco_image.paint.tool_brush', label: 'Brush' },
  { id: 'eraser', icon: 'eraser', key: 'mco_image.paint.tool_eraser', label: 'Eraser' },
  { id: 'fill', icon: 'paintFill', key: 'mco_image.paint.tool_fill', label: 'Fill' },
];

export interface PixelPaintProps {
  /** The drawing as an RGBA image, or null while it is blank. */
  onChange(image: RgbaImage | null): void;
}

/**
 * Pixel Paint (#6680): a 16 x 16 grid in MeshCore One's 8-colour palette.
 * Brush, eraser and fill; a stroke or a fill is one undo step.
 */
export function PixelPaint({ onChange }: PixelPaintProps): React.ReactElement {
  const { t } = useTranslation();
  const [pixels, setPixels] = useState<Uint8Array>(blankPixels);
  const [color, setColor] = useState(PIXEL_PAINT_INITIAL_COLOR);
  const [tool, setTool] = useState<PixelPaintTool>('brush');
  const [undoStack, setUndoStack] = useState<Uint8Array[]>([]);
  const [cursor, setCursor] = useState(0);
  // The pixels before the open stroke; committed to undo when it ends.
  const strokeStart = useRef<Uint8Array | null>(null);
  const pixelsRef = useRef(pixels);
  pixelsRef.current = pixels;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    onChangeRef.current(isBlank(pixels) ? null : pixelsToRgba(pixels));
  }, [pixels]);

  const pushUndo = useCallback((prev: Uint8Array) => {
    setUndoStack((s) => {
      const next = [...s, prev];
      return next.length > PIXEL_PAINT_HISTORY_LIMIT ? next.slice(next.length - PIXEL_PAINT_HISTORY_LIMIT) : next;
    });
  }, []);

  const strokeColor = tool === 'eraser' ? PIXEL_PAINT_BACKGROUND : color;

  /** Apply the current tool at a cell. Brush and eraser extend the open stroke. */
  const applyAt = useCallback(
    (index: number, startStroke: boolean) => {
      const x = index % SIDE;
      const y = Math.floor(index / SIDE);
      const before = pixelsRef.current;
      if (tool === 'fill') {
        if (!startStroke) return;
        const next = floodFill(before, x, y, color);
        if (next !== before) {
          pushUndo(before);
          setPixels(next);
        }
        return;
      }
      if (startStroke) strokeStart.current = before;
      if (!strokeStart.current) return;
      const next = paintCell(before, x, y, strokeColor);
      if (next !== before) {
        pixelsRef.current = next;
        setPixels(next);
      }
    },
    [tool, color, strokeColor, pushUndo],
  );

  const endStroke = useCallback(() => {
    const start = strokeStart.current;
    strokeStart.current = null;
    if (start && start !== pixelsRef.current) pushUndo(start);
  }, [pushUndo]);

  const cellFromEvent = (e: React.PointerEvent): number | null => {
    // Touch input keeps targeting the first cell, so look up the cell under
    // the pointer; jsdom has no elementFromPoint, so fall back to the target.
    const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(e.clientX, e.clientY) : null;
    const el = ((hit ?? e.target) as Element | null)?.closest?.('[data-cell]');
    if (!el) return null;
    const n = Number(el.getAttribute('data-cell'));
    return Number.isInteger(n) ? n : null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const cell = cellFromEvent(e);
    if (cell === null) return;
    e.preventDefault();
    setCursor(cell);
    applyAt(cell, true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!strokeStart.current) return;
    const cell = cellFromEvent(e);
    if (cell !== null) applyAt(cell, false);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const x = cursor % SIDE;
    const y = Math.floor(cursor / SIDE);
    let next: number;
    switch (e.key) {
      case 'ArrowLeft': next = y * SIDE + Math.max(0, x - 1); break;
      case 'ArrowRight': next = y * SIDE + Math.min(SIDE - 1, x + 1); break;
      case 'ArrowUp': next = Math.max(0, y - 1) * SIDE + x; break;
      case 'ArrowDown': next = Math.min(SIDE - 1, y + 1) * SIDE + x; break;
      case ' ':
      case 'Enter':
        e.preventDefault();
        applyAt(cursor, true);
        endStroke();
        return;
      default:
        return;
    }
    e.preventDefault();
    setCursor(next);
  };

  const undo = () => {
    if (undoStack.length === 0) return;
    strokeStart.current = null;
    setPixels(undoStack[undoStack.length - 1]);
    setUndoStack((s) => s.slice(0, -1));
  };

  const clear = () => {
    if (isBlank(pixels)) return;
    strokeStart.current = null;
    pushUndo(pixels);
    setPixels(blankPixels());
  };

  const colorName = (i: number) => {
    const k = PIXEL_PAINT_COLOR_KEYS[i];
    return t(`mco_image.paint.color_${k}`, { defaultValue: COLOR_DEFAULT[k] });
  };

  return (
    <div className={styles.paint}>
      <div className={styles.toolbar}>
        <div className={styles.group} role="group" aria-label={t('mco_image.paint.tools', { defaultValue: 'Tools' })}>
          {TOOLS.map((tl) => (
            <button
              key={tl.id}
              type="button"
              className={tool === tl.id ? styles.toolActive : styles.tool}
              aria-pressed={tool === tl.id}
              title={t(tl.key, { defaultValue: tl.label })}
              aria-label={t(tl.key, { defaultValue: tl.label })}
              onClick={() => setTool(tl.id)}
            >
              <UiIcon name={tl.icon} size={16} />
            </button>
          ))}
        </div>
        <div className={styles.group}>
          <button
            type="button"
            className={styles.tool}
            onClick={undo}
            disabled={undoStack.length === 0}
            title={t('mco_image.paint.undo', { defaultValue: 'Undo' })}
            aria-label={t('mco_image.paint.undo', { defaultValue: 'Undo' })}
          >
            <UiIcon name="undo" size={16} />
          </button>
          <button
            type="button"
            className={styles.tool}
            onClick={clear}
            disabled={isBlank(pixels)}
            title={t('mco_image.paint.clear', { defaultValue: 'Clear' })}
            aria-label={t('mco_image.paint.clear', { defaultValue: 'Clear' })}
          >
            <UiIcon name="delete" size={16} />
          </button>
        </div>
      </div>

      <div className={styles.palette} role="radiogroup" aria-label={t('mco_image.paint.colors', { defaultValue: 'Colors' })}>
        {PIXEL_PAINT_PALETTE.map((_, i) => (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={color === i}
            aria-label={colorName(i)}
            title={colorName(i)}
            className={color === i ? styles.swatchActive : styles.swatch}
            // Picture content colour, not a theme colour.
            style={{ background: paletteCss(i) }}
            onClick={() => {
              setColor(i);
              if (tool === 'eraser') setTool('brush');
            }}
          />
        ))}
      </div>

      <div
        className={styles.grid}
        role="application"
        tabIndex={0}
        aria-label={t('mco_image.paint.canvas', {
          defaultValue: 'Drawing grid, {{size}} by {{size}}. Arrow keys move, Space paints.',
          size: SIDE,
        })}
        data-testid="pixel-paint-grid"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endStroke}
        onPointerCancel={endStroke}
        onPointerLeave={endStroke}
        onKeyDown={onKeyDown}
      >
        {CELLS.map((i) => (
          <div
            key={i}
            data-cell={i}
            data-color={pixels[i]}
            className={i === cursor ? styles.cellCursor : styles.cell}
            style={{ background: paletteCss(pixels[i]) }}
          />
        ))}
      </div>
    </div>
  );
}

export default PixelPaint;
