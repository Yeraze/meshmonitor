/**
 * @vitest-environment jsdom
 *
 * An LXMF conversation's header has Classic's mute menu for signed-in users:
 * muting writes this source's push preferences under the peer's hash in lower
 * case (the server's mute key). Opening the thread writes nothing; signed-out
 * viewers get no menu.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { RNS } from '../../__fixtures__/reticulum';
import { RNS_URL, renderReticulum } from './renderReticulum';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const KIFISIA = `${RNS_URL}/dm/${RNS.kifisia}`;
const posts: Array<Record<string, unknown>> = [];
const fixtures = {
  'GET /api/push/preferences': (u: URL) => (u.searchParams.get('sourceId') === 'src-rns' ? { mutedChannels: [], mutedDMs: [] } : undefined),
  'POST /api/push/preferences': (_u: URL, init?: RequestInit) => {
    posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return { success: true };
  },
};
const read = { read: true, write: false };

describe('LXMF conversation mute', () => {
  it('mutes this peer for an hour, keyed by its hash in lower case', async () => {
    posts.length = 0;
    renderReticulum(KIFISIA, { fixtures });
    await screen.findByText('Bringing water either way', {}, { timeout: 8000 });
    expect(posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Mute notifications' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mute for 1 hour' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    const dm = (posts[0].mutedDMs as Array<{ nodeUuid: string; muteUntil: number | null }>)[0];
    expect(posts[0].sourceId).toBe('src-rns');
    expect(dm.nodeUuid).toBe(RNS.kifisia.toLowerCase());
    expect(dm.muteUntil).toBeGreaterThan(Date.now());
  });

  it('a signed-out viewer gets no mute menu', async () => {
    renderReticulum(KIFISIA, { fixtures, anonymous: true, permissions: { bySource: { 'src-rns': { nodes: read, messages: read, connection: read } } } });
    await screen.findByText('Bringing water either way', {}, { timeout: 8000 });
    expect(screen.queryByRole('button', { name: 'Mute notifications' })).toBeNull();
  });
});
