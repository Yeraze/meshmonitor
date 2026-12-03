/**
 * @vitest-environment jsdom
 *
 * Node Status widget Uptime column (#6675): the latest reported uptime for a
 * node that sent one, '-' only for a node that never did. Rows come through
 * the real dashboard adapters, so the field names the routes send are checked
 * end to end on the client side.
 */
import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';

vi.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), transform: null, transition: null, isDragging: false }),
}));
vi.mock('@dnd-kit/utilities', () => ({ CSS: { Transform: { toString: () => null } } }));
vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  return createReactI18nextMock((key: string) => key);
});
vi.mock('../hooks/useTelemetry', () => ({ useNodeVoltages: () => new Map<string, number>() }));
vi.mock('../services/api', () => ({ default: { get: vi.fn() } }));

import NodeStatusWidget from './NodeStatusWidget';
import { meshcoreDashboardSource, meshtasticDashboardSource } from './Dashboard/dataSources';
import api from '../services/api';
import type { NodeInfo } from './TelemetryChart';

const UPTIME_COLUMN = 4;

function uptimeCell(name: string): string {
  const row = screen.getByText(name).closest('tr')!;
  return row.querySelectorAll('td')[UPTIME_COLUMN].textContent ?? '';
}

function renderWidget(list: NodeInfo[]) {
  const nodes = new Map(list.map((n) => [n.user!.id as string, n]));
  render(
    <NodeStatusWidget
      id="w"
      nodeIds={[...nodes.keys()]}
      nodes={nodes as never}
      baseUrl=""
      onRemove={vi.fn()}
      onAddNode={vi.fn()}
      onRemoveNode={vi.fn()}
      voltageFallback={false}
    />,
  );
}

describe('NodeStatusWidget uptime (#6675)', () => {
  it('Meshtastic: shows the uptime /api/nodes attaches, and - for a node without one', async () => {
    (api.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      { nodeNum: 1, user: { id: '!00000001', longName: 'Reporter' }, deviceMetrics: { batteryLevel: 80 }, uptimeSeconds: 90_061, lastHeard: 2 },
      { nodeNum: 2, user: { id: '!00000002', longName: 'Silent' }, deviceMetrics: { batteryLevel: 50 }, lastHeard: 1 },
    ]);
    renderWidget(await meshtasticDashboardSource.fetchNodes('s'));
    expect(uptimeCell('Reporter')).toBe('1d 1h 1m');
    expect(uptimeCell('Silent')).toBe('-');
  });

  it('MeshCore: shows the uptime the nodes route attaches, and - for a node without one', async () => {
    (api.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      data: [
        { publicKey: 'a1'.repeat(32), name: 'Hill Repeater', advType: 2, lastHeard: Date.now(), uptimeSecs: 3700 },
        { publicKey: 'c3'.repeat(32), name: 'Phone', advType: 1, lastHeard: Date.now() - 1000 },
      ],
    });
    renderWidget(await meshcoreDashboardSource.fetchNodes('s'));
    expect(uptimeCell('Hill Repeater')).toBe('1h 1m');
    expect(uptimeCell('Phone')).toBe('-');
  });
});
