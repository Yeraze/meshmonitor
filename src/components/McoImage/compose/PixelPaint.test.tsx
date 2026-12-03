/** @vitest-environment jsdom */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { RgbaImage } from '../../../utils/mcoImage/compose/types.js';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../../test/mockI18n');
  return createReactI18nextMock();
});

import PixelPaint from './PixelPaint';

function setup() {
  const onChange = vi.fn<(img: RgbaImage | null) => void>();
  render(<PixelPaint onChange={onChange} />);
  const grid = screen.getByTestId('pixel-paint-grid');
  const cell = (x: number, y: number) => grid.querySelector(`[data-cell="${y * 16 + x}"]`) as HTMLElement;
  const colorAt = (x: number, y: number) => Number(cell(x, y).getAttribute('data-color'));
  const stroke = (...cells: Array<[number, number]>) => {
    const [first, ...rest] = cells;
    fireEvent.pointerDown(cell(...first), { button: 0, pointerType: 'mouse' });
    for (const c of rest) fireEvent.pointerMove(cell(...c), { pointerType: 'mouse' });
    fireEvent.pointerUp(cell(...cells[cells.length - 1]), { pointerType: 'mouse' });
  };
  const lastImage = () => onChange.mock.calls[onChange.mock.calls.length - 1][0];
  return { onChange, grid, cell, colorAt, stroke, lastImage };
}

describe('PixelPaint (#6680)', () => {
  it('starts blank: 256 white cells, undo and clear off, no image', () => {
    const { grid, onChange } = setup();
    expect(grid.querySelectorAll('[data-cell]')).toHaveLength(256);
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Clear' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('radio', { name: 'Black' }).getAttribute('aria-checked')).toBe('true');
  });

  it('draws a stroke in black and reports a 16 x 16 RGBA image', () => {
    const { colorAt, stroke, lastImage } = setup();
    stroke([1, 1], [2, 1], [3, 1]);
    expect([colorAt(1, 1), colorAt(2, 1), colorAt(3, 1), colorAt(4, 1)]).toEqual([2, 2, 2, 0]);
    const img = lastImage()!;
    expect([img.width, img.height]).toEqual([16, 16]);
    const px = (16 + 2) * 4;
    expect(Array.from(img.rgba.slice(px, px + 4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(img.rgba.slice(0, 4))).toEqual([255, 255, 255, 255]);
  });

  it('paints in the picked colour and erases back to white', () => {
    const { colorAt, stroke, lastImage } = setup();
    fireEvent.click(screen.getByRole('radio', { name: 'Red' }));
    stroke([0, 0], [1, 0]);
    expect(colorAt(0, 0)).toBe(3);
    fireEvent.click(screen.getByRole('button', { name: 'Eraser' }));
    stroke([0, 0], [1, 0]);
    expect([colorAt(0, 0), colorAt(1, 0)]).toEqual([0, 0]);
    expect(lastImage()).toBeNull();
  });

  it('undoes a whole stroke in one step, and undoes a clear', () => {
    const { colorAt, stroke } = setup();
    stroke([5, 5]);
    stroke([6, 6], [7, 6], [8, 6]);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect([colorAt(5, 5), colorAt(6, 6), colorAt(8, 6)]).toEqual([2, 0, 0]);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(colorAt(5, 5)).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(colorAt(5, 5)).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(colorAt(5, 5)).toBe(0);
    expect((screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('fills a region with one tap', () => {
    const { colorAt, cell } = setup();
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fill' }));
    fireEvent.pointerDown(cell(9, 9), { button: 0, pointerType: 'mouse' });
    fireEvent.pointerUp(cell(9, 9), { pointerType: 'mouse' });
    expect([colorAt(0, 0), colorAt(15, 15)]).toEqual([6, 6]);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(colorAt(0, 0)).toBe(0);
  });

  it('paints from the keyboard: arrows move, Space paints', () => {
    const { grid, colorAt } = setup();
    grid.focus();
    fireEvent.keyDown(grid, { key: 'ArrowRight' });
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    fireEvent.keyDown(grid, { key: ' ' });
    expect(colorAt(1, 1)).toBe(2);
    expect(colorAt(0, 0)).toBe(0);
  });

  it('ignores a move with no stroke open', () => {
    const { cell, colorAt } = setup();
    fireEvent.pointerMove(cell(4, 4), { pointerType: 'mouse' });
    expect(colorAt(4, 4)).toBe(0);
  });
});
