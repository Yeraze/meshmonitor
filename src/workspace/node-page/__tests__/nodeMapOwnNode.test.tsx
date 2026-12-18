/**
 * @vitest-environment jsdom
 *
 * The node page's map always draws the page's own node (#6365 follow-up),
 * even when the device map's list leaves it out: aged past the map's
 * maximum node age, or filtered by the saved node filters.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { athensFixture } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';
import { kifisia } from './nodePageFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

afterEach(() => vi.restoreAllMocks());

describe("the node page's map", () => {
  it('draws the page node even when it is too old for the device map', async () => {
    // jsdom lays nothing out; Leaflet places markers only on a map with a size.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(700);
    const longAgo = Math.floor(Date.now() / 1000) - 60 * 86_400;
    const poll = {
      ...athensFixture.poll,
      nodes: athensFixture.poll.nodes!.map((n) => (n.nodeNum === 0xa1b2c301 ? { ...n, lastHeard: longAgo, isFavorite: false } : n)),
    };
    renderChat(`${kifisia}/position`, { fixtures: { 'GET /api/poll': () => poll } });
    await screen.findByRole('heading', { level: 1, name: 'Kifisia Rooftop' }, { timeout: 5000 });
    await waitFor(
      () => {
        const pins = Array.from(document.querySelectorAll<HTMLElement>('.leaflet-marker-icon'));
        expect(pins.length).toBeGreaterThan(0);
        expect(pins.some((m) => m.textContent?.includes('KFR'))).toBe(true);
      },
      { timeout: 5000 },
    );
  });
});
