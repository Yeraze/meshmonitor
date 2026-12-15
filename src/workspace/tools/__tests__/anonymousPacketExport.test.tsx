/**
 * @vitest-environment jsdom
 *
 * A public instance refuses file exports to signed-out viewers, so, as in
 * Classic's packet monitors, the Workspace's Meshtastic and MeshCore packet
 * pages offer them no Export. Signed-in viewers keep it.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { withRowLayout } from '../../nodes/__tests__/rowLayout';
import { HELTEC, renderMeshCore } from '../../meshcore/__tests__/renderMeshCore';
import { G2, renderTools } from './renderTools';
import { renderWorkspace } from '../../test/renderWorkspace';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { captureOn } from '../../__fixtures__/packets';
import PacketsPopout from '../PacketsPopout';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));

const read = { read: true, write: false };
const grants = { nodes: read, packetmonitor: read, connection: read, channel_0: { ...read, viewOnMap: true } };
const anonPublic = {
  anonymous: true,
  permissions: { global: { meshcore: read }, bySource: { [G2.split('/').pop()!]: grants, 'src-heltec': grants } },
  publicInstance: {},
};
const meshtasticExport = 'Export packets to JSONL';

describe('packet export for signed-out viewers', () => {
  withRowLayout();

  it('the packet monitor offers no Export to a signed-out viewer', async () => {
    renderTools(`${G2}/packetmonitor`, anonPublic);
    await screen.findAllByText('Nikos T-Echo', {}, { timeout: 8000 });
    expect(screen.queryByRole('button', { name: meshtasticExport })).toBeNull();
  });

  it('nor in the phone menu', async () => {
    renderTools(`${G2}/packetmonitor`, { ...anonPublic, phone: true });
    await screen.findAllByText('Nikos T-Echo', {}, { timeout: 8000 });
    fireEvent.click(screen.getByRole('button', { name: 'More packet actions' }));
    await screen.findByRole('menu', { name: 'More packet actions' });
    expect(screen.queryByRole('menuitem', { name: meshtasticExport })).toBeNull();
  });

  it('a signed-in viewer has Export on a public instance', async () => {
    renderTools(`${G2}/packetmonitor`, { publicInstance: {} });
    await screen.findAllByText('Nikos T-Echo', {}, { timeout: 8000 });
    expect(screen.getByRole('button', { name: meshtasticExport })).toBeInTheDocument();
  });

  it('the MeshCore packets page offers no Export to a signed-out viewer', async () => {
    renderMeshCore(`${HELTEC}/packets`, anonPublic);
    await screen.findByRole('button', { name: 'Refresh' });
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('a signed-in viewer has Export on the MeshCore packets page on a public instance', async () => {
    renderMeshCore(`${HELTEC}/packets`, { publicInstance: {} });
    await screen.findByRole('button', { name: 'Refresh' });
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });

  describe('the packet monitor window', () => {
    const renderWindow = (opts: Parameters<typeof renderWorkspace>[1]) =>
      renderWorkspace(<PacketsPopout />, { route: `/packet-monitor?sourceId=${SOURCE_IDS.g2}`, ...opts, fixtures: captureOn });

    it('offers no Export to a signed-out viewer', async () => {
      renderWindow(anonPublic);
      await screen.findAllByText('Hearing you direct from Marousi', {}, { timeout: 8000 });
      expect(screen.queryByRole('button', { name: meshtasticExport })).toBeNull();
    });

    it('nor on the phone', async () => {
      renderWindow({ ...anonPublic, phone: true });
      await screen.findAllByText('Nikos T-Echo', {}, { timeout: 8000 });
      expect(screen.queryByRole('button', { name: meshtasticExport })).toBeNull();
    });

    it('a signed-in viewer keeps Export on a public instance', async () => {
      renderWindow({ publicInstance: {} });
      await screen.findAllByText('Hearing you direct from Marousi', {}, { timeout: 8000 });
      expect(screen.getByRole('button', { name: meshtasticExport })).toBeInTheDocument();
    });
  });
});
