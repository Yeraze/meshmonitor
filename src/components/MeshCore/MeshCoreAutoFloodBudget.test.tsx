/**
 * @vitest-environment jsdom
 *
 * Daily automatic-flood budget panel (#6748): the input, the warning above
 * 24, the floods-per-day estimate, and the last-24 h counters.
 */
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MeshCoreAutoFloodBudget, MeshCoreAutoPathfindingImpactWarning, MeshCoreAutoPathfindingLowValueWarning, type AutoFloodStatsView } from './MeshCoreAutoFloodBudget';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

const stats: AutoFloodStatsView = {
  budget: 12,
  sent: { total: 4, pathDiscovery: 3, neighbours: 1, telemetry: 0 },
  answered: 2,
  gaveUpContacts: 5,
  skipped: { pathKnown: 40, gaveUp: 6, budget: 7 },
  floodCandidates: 30,
};

function renderPanel(over: Partial<React.ComponentProps<typeof MeshCoreAutoFloodBudget>> = {}) {
  const onBudgetChange = vi.fn();
  render(
    <MeshCoreAutoFloodBudget
      budget={12}
      onBudgetChange={onBudgetChange}
      canWrite
      intervalMinutes={5}
      repeatHours={24}
      pathDiscoveryEnabled
      stats={stats}
      {...over}
    />,
  );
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

  it('estimates floods per hour from the settings, capped by the budget', () => {
    renderPanel();
    const text = screen.getByTestId('meshcore-auto-flood-estimate').textContent;
    expect(text).toMatch(/Approximately 0.5 floods per hour/);
    expect(text).toMatch(/12 per day, up to 12 in the busiest hour/);
    expect(text).toMatch(/30 companions with no known path/);
  });

  it('updates the estimate live as the settings change', () => {
    const { rerender } = render(
      <MeshCoreAutoFloodBudget budget={48} onBudgetChange={vi.fn()} canWrite intervalMinutes={10}
        repeatHours={24} pathDiscoveryEnabled stats={stats} />,
    );
    // 30 candidates once a day, interval 10 min: 30/day, 6 in the busiest hour.
    expect(screen.getByTestId('meshcore-auto-flood-estimate').textContent).toMatch(/Approximately 1.3 floods per hour \(30 per day, up to 6/);
    rerender(
      <MeshCoreAutoFloodBudget budget={4} onBudgetChange={vi.fn()} canWrite intervalMinutes={10}
        repeatHours={24} pathDiscoveryEnabled stats={stats} />,
    );
    expect(screen.getByTestId('meshcore-auto-flood-estimate').textContent).toMatch(/Approximately 0.17 floods per hour \(4 per day, up to 4/);
  });

  it('shows zero discovery floods and the budget ceiling when path discovery is off', () => {
    renderPanel({ pathDiscoveryEnabled: false });
    const text = screen.getByTestId('meshcore-auto-flood-estimate').textContent;
    expect(text).toMatch(/Approximately 0 floods per hour/);
    expect(text).toMatch(/up to the budget of 12 per day/);
  });

  it('shows no estimate before the stats load', () => {
    renderPanel({ stats: null });
    expect(screen.queryByTestId('meshcore-auto-flood-estimate')).toBeNull();
  });

  it('shows the last-24 h counters', () => {
    renderPanel();
    expect(screen.getByText('Floods sent').previousSibling?.textContent).toBe('4');
    expect(screen.getByText('Discoveries answered').previousSibling?.textContent).toBe('2');
    expect(screen.getByText('Skipped: path known').previousSibling?.textContent).toBe('40');
    expect(screen.getByText('Skipped: gave up').previousSibling?.textContent).toBe('6');
    expect(screen.getByText('Skipped: budget spent').previousSibling?.textContent).toBe('7');
    expect(screen.getByText(/5 contacts ignored a discovery/)).toBeTruthy();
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

describe('MeshCoreAutoPathfindingImpactWarning', () => {
  it('warns that floods are re-broadcast by every repeater', () => {
    render(<MeshCoreAutoPathfindingImpactWarning />);
    const note = screen.getByTestId('meshcore-pathfinding-impact-warning');
    expect(note.getAttribute('role')).toBe('note');
    expect(note.textContent).toMatch(/Mesh impact/);
    expect(note.textContent).toMatch(/Every repeater that hears a flood re-broadcasts it/);
  });
});

describe('MeshCoreAutoPathfindingLowValueWarning', () => {
  it('says the same data arrives passively', () => {
    render(<MeshCoreAutoPathfindingLowValueWarning />);
    const note = screen.getByTestId('meshcore-pathfinding-low-value-warning');
    expect(note.textContent).toMatch(/collects and shows the same paths and neighbor data passively/);
    expect(note.textContent).toMatch(/adds significantly to mesh congestion/);
  });
});

