/**
 * @vitest-environment jsdom
 *
 * Daily automatic-flood budget panel (#6748): the input, the warning above
 * 24, and the last-24 h counters.
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MeshCoreAutoFloodBudget, type AutoFloodStatsView } from './MeshCoreAutoFloodBudget';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

const stats: AutoFloodStatsView = {
  budget: 12,
  sent: { total: 4, neighbours: 3, telemetry: 1 },
  skipped: { budget: 7 },
};

function renderPanel(over: Partial<React.ComponentProps<typeof MeshCoreAutoFloodBudget>> = {}) {
  const onBudgetChange = vi.fn();
  render(<MeshCoreAutoFloodBudget budget={12} onBudgetChange={onBudgetChange} canWrite stats={stats} {...over} />);
  return { onBudgetChange };
}

describe('MeshCoreAutoFloodBudget', () => {
  it('shows the budget with a 0-48 range and no warning at the default', () => {
    renderPanel();
    const input = screen.getByLabelText(/Daily automatic-flood budget/) as HTMLInputElement;
    expect(input.value).toBe('12');
    expect(input.min).toBe('0');
    expect(input.max).toBe('48');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('warns about shared infrastructure above 24', () => {
    renderPanel({ budget: 25 });
    expect(screen.getByRole('note').textContent).toMatch(/re-broadcast by every repeater in range/);
  });

  it('shows the last-24 h counters', () => {
    renderPanel();
    expect(screen.getByText('Floods sent').previousSibling?.textContent).toBe('4');
    expect(screen.getByText('Neighbor requests').previousSibling?.textContent).toBe('3');
    expect(screen.getByText('Telemetry requests').previousSibling?.textContent).toBe('1');
    expect(screen.getByText('Skipped: budget spent').previousSibling?.textContent).toBe('7');
  });

  it('hides the counters before they load', () => {
    renderPanel({ stats: null });
    expect(screen.queryByText('Floods sent')).toBeNull();
  });

  it('reports edits', () => {
    const { onBudgetChange } = renderPanel();
    const input = screen.getByLabelText(/Daily automatic-flood budget/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '6' } });
    fireEvent.blur(input);
    expect(onBudgetChange).toHaveBeenCalledWith(6);
  });

  it('disables the input without write permission', () => {
    renderPanel({ canWrite: false });
    expect((screen.getByLabelText(/Daily automatic-flood budget/) as HTMLInputElement).disabled).toBe(true);
  });
});
