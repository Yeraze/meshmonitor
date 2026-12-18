/**
 * @vitest-environment jsdom
 *
 * #6365: node notes are the signed-in users' private notes ("Add a private
 * note about this node…"). The Admin tab showed the stored note read-only to
 * anyone who could read the node, signed-out viewers included. A signed-out
 * viewer gets no Notes card; signed-in read-only viewers keep theirs.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';
import { kifisia } from './nodePageFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const read = { read: true, write: false };
const permissions = { bySource: { [SOURCE_IDS.g2]: { nodes: read, dashboard: read, messages: read, channel_0: { ...read, viewOnMap: true } } } };

describe('node notes for a signed-out viewer', () => {
  it('the Admin tab shows no notes', async () => {
    renderChat(`${kifisia}/admin`, { anonymous: true, permissions, publicInstance: {} });
    await screen.findByText('Remote Admin', {}, { timeout: 5000 });
    expect(screen.queryByRole('region', { name: 'Notes' })).toBeNull();
    expect(screen.queryByText(/Antenna swapped to the 5 dBi/)).toBeNull();
  });

  it('a signed-in reader still sees them', async () => {
    renderChat(`${kifisia}/admin`, { permissions });
    expect(await screen.findByText(/Antenna swapped to the 5 dBi/, {}, { timeout: 5000 })).toBeInTheDocument();
  });
});
