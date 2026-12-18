/**
 * @vitest-environment jsdom
 *
 * #6365: the MeshCore device controls (Advert, Flood advert, Connect,
 * Disconnect) need a signed-in user with connection:write, as Classic's
 * status bar (canControl) and the server routes do. They were gated only on
 * loading and receive-only, so a viewer without the grant saw them.
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const readOnly = { bySource: { 'src-heltec': { connection: { read: true, write: false }, messages: { read: true, write: false }, nodes: { read: true, write: false } } } };
const controls = () =>
  ['Advert (nearby, zero-hop)', 'Flood advert', 'Disconnect', 'Connect'].flatMap((name) => screen.queryAllByRole('button', { name }));

describe('MeshCore device controls', () => {
  it('desktop: no controls without connection:write', async () => {
    renderMeshCore(`${HELTEC}/channel/1`, { permissions: readOnly });
    await screen.findAllByRole('log');
    await screen.findByText(/Connected to Heltec MeshCore/);
    expect(controls()).toEqual([]);
  }, 30_000);

  it('desktop: no controls when signed out', async () => {
    renderMeshCore(`${HELTEC}/channel/1`, { anonymous: true, permissions: readOnly, publicInstance: {} } as never);
    await screen.findAllByRole('log');
    await screen.findByText(/Connected to Heltec MeshCore/);
    expect(controls()).toEqual([]);
  }, 30_000);

  it('phone: no Device actions menu without connection:write', async () => {
    renderMeshCore(HELTEC, { phone: true, permissions: readOnly });
    await screen.findByText('Kifisia BBS');
    expect(screen.queryByRole('button', { name: 'Device actions' })).toBeNull();
  }, 30_000);

  it('an admin keeps them', async () => {
    renderMeshCore(`${HELTEC}/channel/1`);
    await screen.findAllByRole('log');
    expect(await screen.findByRole('button', { name: 'Flood advert' })).toBeInTheDocument();
  }, 30_000);
});
