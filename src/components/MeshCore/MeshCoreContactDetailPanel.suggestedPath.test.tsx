/**
 * @vitest-environment jsdom
 *
 * MeshCoreContactDetailPanel — Suggest Path (#6634). The suggestion is read
 * from stored evidence and applied through the same out-path callback as
 * Define Path…; nothing is applied until the user clicks Apply.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MeshCoreContactDetailPanel } from './MeshCoreContactDetailPanel';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers';
import type { PathSuggestion } from '../../server/services/meshcorePathSuggester.js';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ timeFormat: '24', dateFormat: 'MM/DD/YYYY' }),
}));
vi.mock('../../contexts/SourceContext', () => ({
  useSource: () => ({ sourceId: 'test-source', sourceName: 'Test' }),
}));
vi.mock('./MeshCoreRemoteConsole', () => ({ MeshCoreRemoteConsole: () => null }));

const PK = 'e'.repeat(64);
const R1 = 'a1'.padEnd(64, '0');
const R3 = 'c3'.padEnd(64, '0');

const evidence = { heard: 2, neighbor: 0, trace: 0, learned: 0, delivered: 1, failed: 0, avgSnr: null, lastSeen: 1 };
const suggestion = (o: Partial<PathSuggestion> = {}): PathSuggestion => ({
  reason: 'ok',
  suggestion: {
    hops: [
      { publicKey: R1, name: 'North Tower', token: 'a1', ambiguous: false },
      { publicKey: R3, name: 'Hilltop', token: 'c3', ambiguous: true },
    ],
    outPath: 'a1,c3',
    hashBytes: 1,
    cost: 2.4,
    reliability: 0.82,
    edges: [{ from: 'x', to: R1, reliability: 0.9, cost: 1.2, evidence }],
  },
  current: { outPath: 'd4', pathLen: 1, evaluation: null },
  sameAsCurrent: false,
  stats: { links: 12, droppedAmbiguous: 0, dmAttempts: 3 },
  ...o,
});

function renderPanel(onSuggestPath: (pk: string) => Promise<PathSuggestion | null>, onSetOutPath = vi.fn().mockResolvedValue(true)) {
  const contact: MeshCoreContact = { publicKey: PK, advName: 'Alice', advType: 1, pathLen: 1, outPath: 'd4' };
  render(
    <MeshCoreContactDetailPanel
      contact={contact}
      publicKey={PK}
      onSetOutPath={onSetOutPath}
      onSuggestPath={onSuggestPath}
      canWriteNodes
      isCompanion
    />,
  );
  return { onSetOutPath };
}

describe('MeshCoreContactDetailPanel Suggest Path', () => {
  it('shows the suggested route and applies it only on Apply', async () => {
    const onSuggest = vi.fn().mockResolvedValue(suggestion());
    const { onSetOutPath } = renderPanel(onSuggest);
    fireEvent.click(screen.getByRole('button', { name: 'Suggest Path' }));
    expect(onSuggest).toHaveBeenCalledWith(PK);
    expect(await screen.findByText('North Tower')).toBeTruthy();
    expect(screen.getByText('Hilltop')).toBeTruthy();
    expect(screen.getByText(/82%/)).toBeTruthy();
    // One hop ID is shared with another repeater.
    expect(screen.getByText(/shared with another repeater/)).toBeTruthy();
    expect(onSetOutPath).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(onSetOutPath).toHaveBeenCalledWith(PK, 'a1,c3', 1));
    await waitFor(() => expect(screen.queryByText('North Tower')).toBeNull());
  });

  it('explains when there is not enough data', async () => {
    renderPanel(vi.fn().mockResolvedValue(suggestion({ reason: 'no_route', suggestion: null })));
    fireEvent.click(screen.getByRole('button', { name: 'Suggest Path' }));
    expect(await screen.findByText(/Not enough path data/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  it('offers no Apply when the contact already uses the path', async () => {
    renderPanel(vi.fn().mockResolvedValue(suggestion({ sameAsCurrent: true })));
    fireEvent.click(screen.getByRole('button', { name: 'Suggest Path' }));
    expect(await screen.findByText(/already uses this path/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  it('reports a failed load', async () => {
    renderPanel(vi.fn().mockResolvedValue(null));
    fireEvent.click(screen.getByRole('button', { name: 'Suggest Path' }));
    expect(await screen.findByText('Could not load a suggestion.')).toBeTruthy();
  });

  it('opens the path editor pre-filled from Edit…', async () => {
    renderPanel(vi.fn().mockResolvedValue(suggestion()));
    fireEvent.click(screen.getByRole('button', { name: 'Suggest Path' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit…' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });
});
