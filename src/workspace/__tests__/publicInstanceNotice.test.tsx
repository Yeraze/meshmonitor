/**
 * @vitest-environment jsdom
 *
 * A signed-out visitor of a public instance sees Classic's one-line notice at
 * the top of the Workspace node and chat lists (#5156); signed-in viewers and
 * instances with public mode off never do.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { SOURCE_IDS } from '../__fixtures__/athens';
import { renderChat } from '../chat/__tests__/renderChat';
import { HELTEC, renderMeshCore } from '../meshcore/__tests__/renderMeshCore';
import { withRowLayout } from '../nodes/__tests__/rowLayout';

vi.mock('../../contexts/WebSocketContext', async (orig) => (await import('../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../App', async () => ({ default: (await import('./pageStub')).pageStub('app') }));

const NOTICE = 'Public view: positions are approximate and some details are hidden. Sign in to see more.';
const read = { read: true, write: false };
const grants = { nodes: read, dashboard: read, messages: read, connection: read, channel_0: { ...read, viewOnMap: true } };
const permissions = { global: { meshcore: read }, bySource: { [SOURCE_IDS.g2]: grants, 'src-heltec': grants } };
const g2 = `/source/${SOURCE_IDS.g2}`;

withRowLayout();

const openMapList = async () => fireEvent.click(await screen.findByRole('button', { name: 'Node list' }, { timeout: 8000 }));
// One notice per screen: on desktop the Meshtastic sidebar carries it for the Nodes and Map pages; on the phone the page does.
const hosts: Array<[string, (opts: object) => unknown, string, (() => Promise<void>)?]> = [
  ['Nodes page', (o) => renderChat(`${g2}/nodes`, o), 'Athens Rover'],
  ['phone Nodes page', (o) => renderChat(`${g2}/nodes`, { phone: true, ...o }), 'Athens Rover'],
  ['Map', (o) => renderChat(`${g2}/map`, o), 'Direct messages'],
  ['phone map list', (o) => renderChat(`${g2}/map`, { phone: true, ...o }), '', openMapList],
  ['device sidebar', (o) => renderChat(`${g2}/channel/0`, o), 'Direct messages'],
  ['phone chat home', (o) => renderChat(g2, { phone: true, ...o }), 'Channels'],
  ['MeshCore sidebar', (o) => renderMeshCore(HELTEC, o), 'Channels'],
];

describe.each(hosts)('public-view notice on the %s', (_name, render, ready, after) => {
  const notices = () => screen.queryAllByText(NOTICE);
  const settle = () => (ready ? screen.findAllByText(new RegExp(ready), {}, { timeout: 8000 }) : Promise.resolve([]));

  it('shows once to a signed-out viewer of a public instance', async () => {
    render({ anonymous: true, permissions, publicInstance: {} });
    await settle();
    await after?.();
    await waitFor(() => expect(notices()).toHaveLength(1));
  });

  it('is absent when signed in', async () => {
    render({ publicInstance: {} });
    await settle();
    await after?.();
    expect(screen.queryAllByText(NOTICE)).toHaveLength(0);
  });

  it('is absent when public mode is off', async () => {
    render({ anonymous: true, permissions });
    await settle();
    await after?.();
    expect(screen.queryAllByText(NOTICE)).toHaveLength(0);
  });
});
