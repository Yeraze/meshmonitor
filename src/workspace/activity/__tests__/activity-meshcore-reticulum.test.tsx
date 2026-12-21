/**
 * @vitest-environment jsdom
 *
 * Activity on a MeshCore device: the phone tab and the desktop bell open the
 * shared feed (the same `GET /api/sources/:id/activity` the server answers for
 * MeshCore), rows name MeshCore channels and open MeshCore's conversation URLs,
 * and a viewer without message read gets neither. A Reticulum device has no
 * feed yet (the server has no LXMF query), so no tab and no bell.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { meshcoreFixtures, type MeshCoreLog } from '../../__fixtures__/meshcore';
import { MC } from '../../__fixtures__/meshcoreKeys';
import { renderWorkspace, type RenderWorkspaceOptions } from '../../test/renderWorkspace';
import { renderChat } from '../../chat/__tests__/renderChat';
import { ToastProvider } from '../../../components/ToastContainer';
import WorkspaceShell from '../../shell/WorkspaceShell';
import WorkspaceSource from '../../source/WorkspaceSource';
import type { ActivityItem } from '../../../types/activity';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const HELTEC = `/source/${SOURCE_IDS.heltec}`;
const RNS = `/source/${SOURCE_IDS.rns}`;
const NOW = Date.now();

const items: ActivityItem[] = [
  { kind: 'reply', id: 'mc-r1', targetMessageId: 'mc-own-1', targetText: 'Heading to Glyfada', conversation: { type: 'channel', channel: 1 },
    fromId: MC.glyfada, fromName: 'Glyfada Beach', text: 'Coast road is clear', timestamp: NOW - 60_000 },
  { kind: 'mention', id: 'mc-m1', targetMessageId: null, conversation: { type: 'dm', peerId: MC.nikos },
    fromId: MC.nikos, fromName: 'Nikos', text: '@[Heltec MeshCore] are you up?', timestamp: NOW - 120_000 },
];

function Probe() {
  const { pathname } = useLocation();
  return <output data-testid="path">{pathname}</output>;
}

function renderHeltec(route: string, opts: RenderWorkspaceOptions = {}) {
  const log: MeshCoreLog = { writes: [] };
  Element.prototype.scrollIntoView ??= () => {};
  return renderWorkspace(
    <ToastProvider>
      <WorkspaceShell>
        <Routes>
          <Route path="source/:sourceId/*" element={<WorkspaceSource />} />
        </Routes>
      </WorkspaceShell>
      <Probe />
    </ToastProvider>,
    {
      route,
      ...opts,
      fixtures: {
        ...meshcoreFixtures(log),
        'GET /api/sources/:id/activity': (url) => ({
          success: true,
          data: { items: url.pathname.split('/')[3] === SOURCE_IDS.heltec && !url.searchParams.has('before') ? items : [], nextBefore: null, nextBeforeId: null },
        }),
        ...opts.fixtures,
      },
    },
  );
}

const feed = () => screen.findByRole('list', { name: 'Activity' }, { timeout: 8000 });
const tabBar = () => screen.findByRole('navigation', { name: 'Tabs' }, { timeout: 8000 });
const activityFetched = () => vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('/activity'));

describe('Activity on a MeshCore device', () => {
  it('the phone tab leads to the feed, which lists its items with MeshCore channel names', async () => {
    renderHeltec(`${HELTEC}/activity`, { phone: true });
    const list = within(await feed());
    const rows = await list.findAllByRole('button');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('Glyfada Beach replied in #athens');
    expect(rows[0]).toHaveTextContent('to you: Heading to Glyfada');
    expect(rows[1]).toHaveTextContent('Nikos mentioned you in a DM');
    expect(within(await tabBar()).getByRole('link', { name: /^Activity/ })).toHaveAttribute('href', `${HELTEC}/activity`);
    // The feed draws its own header, as on a Meshtastic device.
    expect(screen.getByRole('heading', { name: 'Activity' })).toBeInTheDocument();
    expect(screen.queryByTestId('page-app')).toBeNull();
  });

  it('a channel row opens the MeshCore channel', async () => {
    renderHeltec(`${HELTEC}/activity`, { phone: true });
    fireEvent.click(await within(await feed()).findByRole('button', { name: /Glyfada Beach replied/ }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(`${HELTEC}/channel/1`));
  });

  it('a DM row opens the MeshCore DM with that contact', async () => {
    renderHeltec(`${HELTEC}/activity`, { phone: true });
    fireEvent.click(await within(await feed()).findByRole('button', { name: /Nikos mentioned you/ }));
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent(`${HELTEC}/dm/${MC.nikos}`));
  });

  it('the desktop bell opens the panel with the same feed', async () => {
    renderHeltec(`${HELTEC}/nodes`);
    const side = within(await screen.findByRole('complementary', { name: 'Heltec MeshCore' }, { timeout: 8000 }));
    fireEvent.click(await side.findByRole('button', { name: /^Activity/ }));
    const panel = within(await screen.findByRole('dialog', { name: /Activity/ }));
    expect(panel.getByRole('heading', { name: 'Activity · Heltec MeshCore' })).toBeInTheDocument();
    expect(await panel.findByRole('button', { name: /Glyfada Beach replied in #athens/ })).toBeInTheDocument();
    expect(panel.getByRole('link', { name: 'Settings › Notifications' })).toHaveAttribute('href', `${HELTEC}/settings/notifications`);
  });

  it('without message read: no bell, a disabled tab, and no feed request', async () => {
    const permissions = { bySource: { [SOURCE_IDS.heltec]: { nodes: { read: true, write: false } } } };
    renderHeltec(`${HELTEC}/nodes`, { phone: true, permissions });
    const bar = within(await tabBar());
    expect(bar.getByRole('link', { name: /^Activity/ })).toHaveAttribute('aria-disabled', 'true');
    expect(bar.getByRole('link', { name: /^Activity/ })).not.toHaveAttribute('href');
    expect(activityFetched()).toBe(false);
  });

  it('without message read, the desktop sidebar has no bell', async () => {
    const permissions = { bySource: { [SOURCE_IDS.heltec]: { nodes: { read: true, write: false } } } };
    renderHeltec(`${HELTEC}/nodes`, { permissions });
    const side = within(await screen.findByRole('complementary', { name: 'Heltec MeshCore' }, { timeout: 8000 }));
    await side.findByText(/Connected/);
    expect(side.queryByRole('button', { name: /^Activity/ })).toBeNull();
  });
});

describe('Activity on a Reticulum device', () => {
  it('has no tab: the feed has no LXMF query yet', async () => {
    renderChat(`${RNS}/destinations`, { phone: true });
    const bar = within(await tabBar());
    expect(bar.getByRole('link', { name: /^Activity/ })).toHaveAttribute('aria-disabled', 'true');
    expect(activityFetched()).toBe(false);
  });

  it('has no bell on desktop', async () => {
    renderChat(`${RNS}/destinations`);
    const side = within(await screen.findByRole('complementary', { name: 'Reticulum node' }, { timeout: 8000 }));
    await side.findByText(/Connected|Disconnected|Connecting/);
    expect(side.queryByRole('button', { name: /^Activity/ })).toBeNull();
  });
});
