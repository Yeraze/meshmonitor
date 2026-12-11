/**
 * @vitest-environment jsdom
 *
 * The device dashboard's Add widget › Telemetry chart is Classic's node picker
 * (#6599): pick a node, pick a stored metric, and it is starred through the
 * node page's own favorites write. A node with no telemetry offers Classic's
 * ask-the-node step behind Classic's confirm: nothing is sent until Send, then
 * one request, no retry. The Overview dashboard keeps the starring help.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { meshcoreFixtures } from '../../__fixtures__/meshcore';
import { MC } from '../../__fixtures__/meshcoreKeys';
import { dashboardFixtures, overviewBoard } from '../../__fixtures__/dashboard';
import { renderWorkspace } from '../../test/renderWorkspace';
import WorkspaceApp from '../../WorkspaceApp';
import { boardLoaded, renderDashboard, requests } from './renderDashboard';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const pause = () => act(async () => new Promise((r) => setTimeout(r, 50)));
const rowTitles = () => within(screen.getByRole('list', { name: 'Your board' })).getAllByTestId('row-title').map((r) => r.textContent);
const posted = (path: string | RegExp) =>
  vi.mocked(fetch).mock.calls.filter(([u, i]) => (i?.method ?? 'GET').toUpperCase() === 'POST' && new URL(String(u), 'http://localhost').pathname.match(path));

async function editReady() {
  const button = await screen.findByRole('button', { name: 'Edit' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await screen.findByRole('list', { name: 'Your board' });
}

/** Edit › Add widget › Telemetry chart › the node: the picker's metric step. */
async function pickNode(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
  const sheet = await screen.findByRole('dialog', { name: 'Add widget' });
  fireEvent.click(within(sheet).getByRole('button', { name: /Telemetry chart/ }));
  fireEvent.click(await within(sheet).findByRole('button', { name: new RegExp(`^${name}`) }));
  await within(sheet).findByRole('heading', { name: `Telemetry for ${name}` });
  return sheet;
}

const MESHTASTIC_CONFIRM = /This sends one telemetry request packet on the mesh to Hymettus Relay/;

describe('Device dashboard: telemetry widget node picker', () => {
  it('Telemetry chart opens the node picker and adds a stored metric as a widget', async () => {
    const { log } = renderDashboard();
    await boardLoaded();
    await editReady();
    const sheet = await pickNode('Kifisia Rooftop');
    // Battery Level is already starred; the node's other stored metrics are offered.
    expect(within(sheet).getByRole('button', { name: /Battery Level.*On the dashboard/ })).toBeInTheDocument();
    fireEvent.click(await within(sheet).findByRole('button', { name: /^Voltage/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add widget' })).toBeNull());
    const writes = log.writes.filter((w) => w.path === '/api/settings');
    expect(writes).toHaveLength(1);
    expect(writes[0].search).toBe('?sourceId=src-g2');
    expect(JSON.parse(writes[0].body?.telemetryFavorites as string)).toEqual([
      { nodeId: '!a1b2c301', telemetryType: 'batteryLevel' },
      { nodeId: '!a1b2c301', telemetryType: 'voltage' },
    ]);
    // The new chart joins the edit's rows, so Done keeps it in the board's order.
    await waitFor(() => expect(rowTitles()).toEqual(['Node Status', 'Hop Distribution', 'Live Mesh Activity', 'Kifisia Rooftop', 'Kifisia Rooftop']));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(log.writes.filter((w) => w.path === '/api/user/preferences/dashboard.src-g2')).toHaveLength(1));
    const board = log.writes.find((w) => w.path === '/api/user/preferences/dashboard.src-g2')!.body?.value as { order: string[] };
    expect(board.order).toContain('!a1b2c301-voltage');
    expect(log.writes.filter((w) => w.path === '/api/settings')).toHaveLength(1);
  });

  it('a chart the picker added, then taken off in the same edit, is unstarred on Done and stays off the board', async () => {
    const { log } = renderDashboard();
    await boardLoaded();
    await editReady();
    const sheet = await pickNode('Kifisia Rooftop');
    fireEvent.click(await within(sheet).findByRole('button', { name: /^Voltage/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add widget' })).toBeNull());
    await waitFor(() => expect(rowTitles()).toHaveLength(5));
    const rows = within(screen.getByRole('list', { name: 'Your board' })).getAllByRole('listitem');
    fireEvent.click(within(rows[4]).getByRole('button', { name: 'Remove Kifisia Rooftop' }));
    expect(rowTitles()).toEqual(['Node Status', 'Hop Distribution', 'Live Mesh Activity', 'Kifisia Rooftop']);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Your board' })).toBeNull());
    await waitFor(() => expect(log.writes.filter((w) => w.path === '/api/settings')).toHaveLength(2));
    const [star, unstar] = log.writes.filter((w) => w.path === '/api/settings');
    expect(JSON.parse(star.body?.telemetryFavorites as string)).toContainEqual({ nodeId: '!a1b2c301', telemetryType: 'voltage' });
    expect(JSON.parse(unstar.body?.telemetryFavorites as string)).toEqual([{ nodeId: '!a1b2c301', telemetryType: 'batteryLevel' }]);
    await pause();
    expect(screen.getAllByTestId('board-card')).toHaveLength(4);
    expect(screen.getAllByTestId('board-card').map((c) => within(c).getByRole('heading').textContent)).not.toContainEqual(expect.stringContaining('Voltage'));
  });

  it('a chart taken off and picked again in the same edit stays starred and back on the board after Done', async () => {
    const { log } = renderDashboard();
    await boardLoaded();
    await editReady();
    const rows = within(screen.getByRole('list', { name: 'Your board' })).getAllByRole('listitem');
    fireEvent.click(within(rows[3]).getByRole('button', { name: 'Remove Kifisia Rooftop' }));
    expect(rowTitles()).toEqual(['Node Status', 'Hop Distribution', 'Live Mesh Activity']);
    const sheet = await pickNode('Kifisia Rooftop');
    fireEvent.click(await within(sheet).findByRole('button', { name: /^Battery Level/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add widget' })).toBeNull());
    await waitFor(() => expect(rowTitles()).toEqual(['Node Status', 'Hop Distribution', 'Live Mesh Activity', 'Kifisia Rooftop']));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Your board' })).toBeNull());
    await pause();
    expect(log.writes.filter((w) => w.path === '/api/settings')).toHaveLength(0);
    expect(screen.getAllByTestId('board-card')).toHaveLength(4);
  });

  it('a chart picked and then cancelled keeps its star', async () => {
    const { log } = renderDashboard();
    await boardLoaded();
    await editReady();
    const sheet = await pickNode('Kifisia Rooftop');
    fireEvent.click(await within(sheet).findByRole('button', { name: /^Voltage/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add widget' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Your board' })).toBeNull());
    await pause();
    const writes = log.writes.filter((w) => w.path === '/api/settings');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0].body?.telemetryFavorites as string)).toContainEqual({ nodeId: '!a1b2c301', telemetryType: 'voltage' });
  });

  it('asking the node shows Classic\'s confirm first and sends one request only after Send', async () => {
    renderDashboard(undefined, { fixtures: { 'POST /api/telemetry/request': () => ({ success: true }) } });
    await boardLoaded();
    await editReady();
    const sheet = await pickNode('Hymettus Relay');
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Ask the node for telemetry' }));
    expect(within(sheet).getByText(MESHTASTIC_CONFIRM)).toBeInTheDocument();
    await pause();
    expect(requests('POST', '/api/telemetry/request')).toBe(0);

    // Cancel sends nothing.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(within(sheet).queryByText(MESHTASTIC_CONFIRM)).toBeNull();
    await pause();
    expect(requests('POST', '/api/telemetry/request')).toBe(0);

    // Send: exactly one request, then it waits for the reply without retrying.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Ask the node for telemetry' }));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send request' }));
    await within(sheet).findByText('Waiting for Hymettus Relay to reply...');
    const sent = posted('/api/telemetry/request');
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0][1]!.body))).toEqual({ destination: 0xa1b2c306, telemetryType: 'device', sourceId: 'src-g2' });
    await pause();
    expect(requests('POST', '/api/telemetry/request')).toBe(1);
  });

  it('MeshCore dashboard: confirm shows the cascade wording and one POST to .../telemetry/query', async () => {
    const query = `/api/sources/src-heltec/meshcore/nodes/${MC.glyfada}/telemetry/query`;
    renderDashboard('/source/src-heltec/telemetry', {
      fixtures: {
        ...meshcoreFixtures(),
        'POST /api/sources/:id/meshcore/nodes/:key/telemetry/query': () => ({ success: true, data: { written: 0 } }),
      },
    });
    await screen.findByTestId('device-dashboard');
    await editReady();
    const sheet = await pickNode('Glyfada Beach');
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Ask the node for telemetry' }));
    expect(within(sheet).getByText(/This sends a telemetry request on the mesh to Glyfada Beach: up to 3 tries on the known path/)).toBeInTheDocument();
    await pause();
    expect(requests('POST', /\/telemetry\/query$/)).toBe(0);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send request' }));
    await within(sheet).findByText('Glyfada Beach did not send any telemetry.');
    expect(requests('POST', query)).toBe(1);
    expect(requests('POST', /\/telemetry\/query$/)).toBe(1);
    expect(requests('POST', '/api/telemetry/request')).toBe(0);
  });

  it('a guest cannot reach ask-the-node: Add widget is not offered', async () => {
    // Even with dashboard:write granted to anonymous viewers, the board is saved to an account a guest has none of.
    renderDashboard(undefined, {
      anonymous: true,
      permissions: { bySource: { 'src-g2': { dashboard: { read: true, write: true } } } },
    });
    await screen.findByText('Node Status');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add widget' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask the node for telemetry' })).toBeNull();
  });
});

describe('Overview dashboard', () => {
  it("Overview dashboard keeps today's starring help", async () => {
    Element.prototype.scrollIntoView ??= () => {};
    renderWorkspace(<WorkspaceApp />, { route: '/overview/dashboard', fixtures: dashboardFixtures(undefined, { overview: overviewBoard }) });
    await screen.findByTestId('device-rows');
    await editReady();
    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Add widget' })).getByRole('button', { name: /Station G2/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Add widget' });
    fireEvent.click(within(sheet).getByRole('button', { name: /Telemetry chart/ }));
    expect(await within(sheet).findByText("Open the node's page.")).toBeInTheDocument();
    expect(within(sheet).queryByRole('searchbox')).toBeNull();
    expect(within(sheet).queryByText('Ask the node for telemetry')).toBeNull();
  });
});
