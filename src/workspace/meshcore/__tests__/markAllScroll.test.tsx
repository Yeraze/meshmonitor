/**
 * @vitest-environment jsdom
 *
 * Mark all as Read in the MeshCore sidebar takes the open thread to its newest
 * message, as Classic's channel and room views do (and the Meshtastic channel
 * thread's own button). The DM list gains Classic's Mark all as Read too. Both
 * are read marks: nothing is sent on the mesh.
 */
import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { MC } from '../../__fixtures__/meshcore';
import { announceMarkedAll } from '../markedAllSignal';
import { loadDmLastRead } from '../../../components/MeshCore/meshcoreUnreadStore';
import { HELTEC, renderMeshCore, requests } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

function spyScroll() {
  const scrollTo = vi.fn();
  const had = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
  onTestFinished(() => {
    if (had) Object.defineProperty(HTMLElement.prototype, 'scrollTo', had);
    else delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  });
  return scrollTo;
}
const threadLog = () => screen.getAllByRole('log')[0];

describe('MeshCore Mark all as Read and the open thread', () => {
  it('marking all channels read scrolls the open channel thread to its newest message', async () => {
    const scrollTo = spyScroll();
    // Channel 0 unread while channel 1 is open.
    renderMeshCore(`${HELTEC}/channel/1`, {
      fixtures: { 'GET /api/read-state': () => ({ success: true, data: { meshcore_channel: { 0: 0 }, meshcore_room: {}, meshcore_dm: {} } }) },
    });
    await screen.findAllByRole('log');
    fireEvent.click(await screen.findByRole('button', { name: 'Channel list options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Mark all as Read' }));
    await waitFor(() => expect(scrollTo.mock.contexts).toContain(threadLog()));
    expect(scrollTo).toHaveBeenCalledWith({ top: threadLog().scrollHeight, behavior: 'smooth' });
  });

  it("another device's mark does not move this thread", async () => {
    const scrollTo = spyScroll();
    renderMeshCore(`${HELTEC}/channel/1`);
    await screen.findAllByRole('log');
    scrollTo.mockClear();
    act(() => announceMarkedAll('some-other-source', 'channel'));
    expect(scrollTo.mock.contexts).not.toContain(threadLog());
  });

  it('marking all rooms read does not move an open channel thread', async () => {
    const scrollTo = spyScroll();
    renderMeshCore(`${HELTEC}/channel/1`);
    await screen.findAllByRole('log');
    scrollTo.mockClear();
    act(() => announceMarkedAll('src-heltec', 'room'));
    expect(scrollTo.mock.contexts).not.toContain(threadLog());
    act(() => announceMarkedAll('src-heltec', 'channel'));
    expect(scrollTo.mock.contexts).toContain(threadLog());
  });

  it('the direct message list has Mark all as Read', async () => {
    const { log } = renderMeshCore(`${HELTEC}/channel/1`);
    fireEvent.click(await screen.findByRole('button', { name: 'Direct message list options' }));
    const item = await screen.findByRole('menuitem', { name: 'Mark all as Read' });
    expect(item).toBeEnabled();
    fireEvent.click(item);
    await waitFor(() => expect(requests('POST', /\/api\/read-state/)).toBeGreaterThan(0));
    expect(log.writes.filter((w) => w.path.includes('/meshcore/'))).toEqual([]);
  });

  it("Mark all includes a muted peer's backlog, as Classic (muting hides the dot, not the backlog)", async () => {
    renderMeshCore(`${HELTEC}/channel/1`, {
      fixtures: {
        // Glyfada Beach's DM is the only unread one, and it is muted.
        'GET /api/push/preferences': (u: URL) =>
          u.searchParams.get('sourceId') === 'src-heltec' ? { mutedChannels: [], mutedDMs: [{ nodeUuid: MC.glyfada, muteUntil: null }] } : undefined,
      },
    });
    await screen.findAllByRole('log');
    // Let the mute list land before opening the menu.
    await waitFor(() => expect(requests('GET', /\/api\/push\/preferences/)).toBeGreaterThan(0));
    await act(() => new Promise((r) => setTimeout(r, 300)));
    fireEvent.click(await screen.findByRole('button', { name: 'Direct message list options' }));
    const item = await screen.findByRole('menuitem', { name: 'Mark all as Read' });
    expect(item).toBeEnabled();
    const before = loadDmLastRead('src-heltec')[MC.glyfada] ?? 0;
    fireEvent.click(item);
    await waitFor(() => expect(loadDmLastRead('src-heltec')[MC.glyfada] ?? 0).toBeGreaterThan(before));
  });
});
