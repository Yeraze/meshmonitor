/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MAX_COLUMN_WIDTH, MIN_COLUMN_WIDTH, normalizeLayout, usePacketColumns } from './usePacketColumns';
import { PacketColumnsMenu, PacketTableHead } from './PacketColumns';

const IDS = ['number', 'slot', 'content', 'size'] as const;
const KEY = 'testColumns';
const template = (style: React.CSSProperties) => (style as Record<string, string>)['--packet-columns'];

beforeEach(() => localStorage.clear());

describe('normalizeLayout', () => {
  it('drops unknown columns and bad widths, and clamps the rest', () => {
    expect(
      normalizeLayout(
        { order: ['size', 'gone', 'size', 'number', 'slot', 'content'], hidden: ['gone', 'slot'], widths: { slot: 1, size: 9999, content: 'x' } },
        IDS,
      ),
    ).toEqual({
      order: ['size', 'number', 'slot', 'content'],
      hidden: ['slot'],
      widths: { slot: MIN_COLUMN_WIDTH, size: MAX_COLUMN_WIDTH },
    });
  });

  it('puts a column the stored layout lacks after its default neighbour', () => {
    expect(normalizeLayout({ order: ['size', 'slot', 'number'] }, IDS).order).toEqual(['size', 'slot', 'content', 'number']);
    expect(normalizeLayout({ order: ['size', 'slot', 'content'] }, IDS).order[0]).toBe('number');
  });

  it('never hides every column', () => {
    expect(normalizeLayout({ hidden: [...IDS] }, IDS).hidden).toEqual([]);
  });
});

describe('usePacketColumns', () => {
  it('makes the table as wide as its columns and lets Content take the rest', () => {
    const { result } = renderHook(() => usePacketColumns(KEY, IDS));
    expect(template(result.current.tableStyle)).toBe('52px 56px minmax(200px, 1fr) 54px');
    expect(result.current.tableStyle.minWidth).toBe('362px');

    act(() => result.current.toggle('content'));
    expect(template(result.current.tableStyle)).toBe('52px 56px minmax(54px, 1fr)');
  });

  it('restores the saved layout, and survives junk in storage', () => {
    const first = renderHook(() => usePacketColumns(KEY, IDS));
    act(() => first.result.current.move('slot', -1));
    act(() => first.result.current.setWidth('slot', 90));
    act(() => first.result.current.toggle('size'));

    const second = renderHook(() => usePacketColumns(KEY, IDS));
    expect(second.result.current.visible).toEqual(['slot', 'number', 'content']);
    expect(second.result.current.widthOf('slot')).toBe(90);

    act(() => second.result.current.reset());
    expect(second.result.current.visible).toEqual([...IDS]);
    expect(second.result.current.widthOf('slot')).toBe(56);

    localStorage.setItem(KEY, '{nope');
    expect(renderHook(() => usePacketColumns(KEY, IDS)).result.current.visible).toEqual([...IDS]);
  });
});

describe('column controls', () => {
  function Harness() {
    const columns = usePacketColumns(KEY, IDS);
    return (
      <>
        <PacketColumnsMenu columns={columns} />
        <table style={columns.tableStyle}><PacketTableHead columns={columns} /></table>
      </>
    );
  }

  it('hides a column from the header, but not the last one', () => {
    render(<Harness />);
    expect(screen.getAllByRole('columnheader')).toHaveLength(4);
    for (const box of screen.getAllByRole('checkbox').slice(0, 3)) fireEvent.click(box);
    expect(screen.getAllByRole('columnheader')).toHaveLength(1);
    expect(screen.getAllByRole('checkbox')[3]).toBeDisabled();
  });

  it('resizes with the arrow keys and resets on double-click', () => {
    render(<Harness />);
    const handle = screen.getAllByRole('separator')[1];
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(handle).toHaveAttribute('aria-valuenow', '66');
    fireEvent.doubleClick(handle);
    expect(handle).toHaveAttribute('aria-valuenow', '56');
  });
});
