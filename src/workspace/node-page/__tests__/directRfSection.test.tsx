/**
 * @vitest-environment jsdom
 *
 * Classic's Direct RF section (how often this node was heard directly over
 * RF, zero hops) on the node page's Links tab and on a MeshCore contact page,
 * desktop and phone. It reads one route and sends nothing.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MC } from '../../__fixtures__/meshcore';
import { renderChat } from '../../chat/__tests__/renderChat';
import { HELTEC, renderMeshCore } from '../../meshcore/__tests__/renderMeshCore';
import { kifisia } from './nodePageFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const now = Date.now();
const asked: string[] = [];
const fixtures = {
  'GET /api/sources/:id/direct-rf-contacts/node/:nodeKey': (url: URL) => {
    asked.push(decodeURIComponent(url.pathname.split('/').pop()!));
    return {
      success: true,
      data: {
        sourceId: 'x', nodeKey: 'k', from: now - 30 * 86_400_000, to: now, retentionDays: 90,
        summary: {
          nodeKey: 'k', nodeNum: null, protocol: 'meshtastic', name: null, shortName: null,
          firstHeardAt: now - 5 * 86_400_000, lastHeardAt: now - 3_600_000, receptionCount: 37, daysHeard: 4,
          bestSnr: 9.5, avgSnr: 4.1, bestRssi: -80, avgRssi: -95, distanceKm: null,
        },
        daily: [],
      },
    };
  },
};
const section = () => screen.findByRole('heading', { name: /Direct RF \(last \d+ days\)/ }, { timeout: 8000 });

describe('Direct RF section', () => {
  it('the Links tab shows how often the node was heard directly', async () => {
    asked.length = 0;
    renderChat(`${kifisia}/links`, { fixtures });
    await section();
    expect(screen.getByText('37')).toBeInTheDocument();
    expect(asked).toContain('!a1b2c301');
  });

  it.each([false, true])('a MeshCore contact page shows it too (phone: %s)', async (phone) => {
    asked.length = 0;
    renderMeshCore(`${HELTEC}/node/${MC.glyfada}`, { phone, fixtures });
    await section();
    expect(asked).toContain(MC.glyfada);
  });
});
