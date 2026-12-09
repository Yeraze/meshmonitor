/**
 * @vitest-environment jsdom
 *
 * The Workspace's node, map and MeshCore lists give a signed-out viewer of a
 * public instance the same coarse times as the node page: the server floors
 * their times to the hour, so anything under an hour reads "within the last
 * hour". Signed-in viewers keep minutes.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { SOURCE_IDS } from '../__fixtures__/athens';
import { renderChat } from '../chat/__tests__/renderChat';
import { HELTEC, renderMeshCore } from '../meshcore/__tests__/renderMeshCore';
import { withRowLayout } from '../nodes/__tests__/rowLayout';

vi.mock('../../contexts/WebSocketContext', async (orig) => (await import('../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../App', async () => ({ default: (await import('./pageStub')).pageStub('app') }));

const read = { read: true, write: false };
const grants = { nodes: read, dashboard: read, messages: read, connection: read, channel_0: { ...read, viewOnMap: true } };
const anonPublic = {
  anonymous: true,
  permissions: { global: { meshcore: read }, bySource: { [SOURCE_IDS.g2]: grants, 'src-heltec': grants } },
  publicInstance: {},
};
const g2 = `/source/${SOURCE_IDS.g2}`;

withRowLayout();

const roverRow = async () => {
  const table = await screen.findByRole('table', {}, { timeout: 8000 });
  return (await within(table).findByText('Athens Rover')).closest('tr')!;
};
const roverItem = async () => {
  const list = await screen.findByRole('list', { name: 'Nodes' }, { timeout: 8000 });
  return within(list).findByRole('button', { name: /Athens Rover/ });
};

describe('coarse times for signed-out viewers in the Workspace lists', () => {
  it('the nodes table shows coarse times to a signed-out viewer', async () => {
    renderChat(`${g2}/nodes`, anonPublic);
    const row = await roverRow();
    expect(row).toHaveTextContent('within the last hour');
    expect(row).not.toHaveTextContent('10 minutes ago');
  });

  it('the phone nodes list shows coarse times to a signed-out viewer', async () => {
    renderChat(`${g2}/nodes`, { ...anonPublic, phone: true });
    const row = await roverItem();
    expect(row).toHaveTextContent('within the last hour');
  });

  it('a signed-in viewer still sees minutes in the nodes table on a public instance', async () => {
    renderChat(`${g2}/nodes`, { publicInstance: {} });
    expect(await roverRow()).toHaveTextContent('10 minutes ago');
  });

  it('the map node list is coarse', async () => {
    renderChat(`${g2}/map`, { ...anonPublic, phone: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Node list' }, { timeout: 8000 }));
    const list = await screen.findByRole('list', { name: 'On the map' });
    expect(await within(list).findByRole('button', { name: /Athens Rover/ })).toHaveTextContent('within the last hour');
  });

  it('the MeshCore nodes table is coarse', async () => {
    renderMeshCore(`${HELTEC}/nodes`, anonPublic);
    const row = (await screen.findByRole('link', { name: 'Kifisia Weather' })).closest('tr')!;
    expect(row).toHaveTextContent('within the last hour');
    expect(row).not.toHaveTextContent(/\d+ minutes ago/);
  });
});
