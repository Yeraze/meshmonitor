/**
 * @vitest-environment jsdom
 *
 * Taking a starred chart off a dashboard (Workspace Done, Classic remove)
 * re-reads the source's favourites before it writes them back, so a star
 * added elsewhere since the page loaded is kept (#6365).
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import Dashboard from '../../../components/Dashboard/Dashboard';
import { SettingsProvider } from '../../../contexts/SettingsContext';
import { renderWorkspace } from '../../test/renderWorkspace';
import { athensFixture } from '../../__fixtures__/athens';
import { dashboardFixtures, dashboardSettings, type DashboardLog } from '../../__fixtures__/dashboard';
import type { FixtureHandler } from '../../__fixtures__/fixtureApi';
import { boardLoaded, G2, renderDashboard } from './renderDashboard';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const BATTERY = { nodeId: '!a1b2c301', telemetryType: 'batteryLevel' };
const ADDED_ELSEWHERE = { nodeId: '!a1b2c302', telemetryType: 'voltage' };

/** `GET /api/settings` whose favourites gain a star once `server.addStar()` runs, as another tab or user would. */
function laterStar() {
  const server = { list: [BATTERY] as Array<typeof BATTERY>, addStar: () => { server.list = [BATTERY, ADDED_ELSEWHERE]; } };
  const get: FixtureHandler = (u) => ({
    ...athensFixture.settings,
    ...(u.searchParams.get('sourceId') === 'src-g2' ? { ...dashboardSettings, telemetryFavorites: JSON.stringify(server.list) } : {}),
  });
  return { server, get };
}

function favouriteWrites(log: DashboardLog) {
  return log.writes.filter((w) => w.path === '/api/settings' && w.body && 'telemetryFavorites' in w.body);
}

describe('removing a starred chart keeps stars added elsewhere', () => {
  it('Workspace: Done re-reads the list and removes only the chart taken off', async () => {
    const { server, get } = laterStar();
    const { log } = renderDashboard(`${G2}/dashboard`, { fixtures: { 'GET /api/settings': get } });
    await boardLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const list = await screen.findByRole('list', { name: 'Your board' });
    const row = within(list).getAllByRole('listitem').find((r) => within(r).queryByRole('button', { name: 'Remove Kifisia Rooftop' }))!;
    fireEvent.click(within(row).getByRole('button', { name: 'Remove Kifisia Rooftop' }));
    server.addStar();
    const done = screen.getByRole('button', { name: 'Done' });
    await waitFor(() => expect(done).toBeEnabled());
    fireEvent.click(done);
    await waitFor(() => expect(favouriteWrites(log)).toHaveLength(1));
    const [write] = favouriteWrites(log);
    expect(write.search).toBe('?sourceId=src-g2');
    expect(JSON.parse(write.body?.telemetryFavorites as string)).toEqual([ADDED_ELSEWHERE]);
  });

  it('Classic: the chart remove button re-reads the list and removes only that chart', async () => {
    const { server, get } = laterStar();
    const log: DashboardLog = { writes: [] };
    const fixtures = { ...dashboardFixtures(log), 'GET /api/settings': get };
    const classic = renderWorkspace(<SettingsProvider baseUrl=""><Dashboard baseUrl="" /></SettingsProvider>, { route: `${G2}/dashboard`, fixtures });
    await within(classic.container).findByRole('button', { name: 'Remove from dashboard' }, { timeout: 8000 });
    await act(async () => new Promise((r) => setTimeout(r, 100)));
    server.addStar();
    await act(async () => {
      fireEvent.click(within(classic.container).getByRole('button', { name: 'Remove from dashboard' }));
    });
    await waitFor(() => expect(favouriteWrites(log)).toHaveLength(1));
    expect(JSON.parse(favouriteWrites(log)[0].body?.telemetryFavorites as string)).toEqual([ADDED_ELSEWHERE]);
  });
});
