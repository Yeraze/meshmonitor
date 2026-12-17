/**
 * @vitest-environment jsdom
 *
 * #6365: two settings pages kept unsaved edits the leave guard did not know
 * about. The MQTT bridge page only claimed the dock, which does nothing
 * without the radio frame (a bridge has none), and the backup schedule
 * reported only to today's save bar. A link out now asks first on both.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { g2, renderSettings } from './renderSettings';
import { BRIDGE, bridgeFixtures } from './meshmonitorFixtures';
import { maintenanceFixtures, reloadFixtures } from './maintenanceFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));
vi.mock('../../../components/BBoxMapEditor', () => ({ default: () => <div data-testid="bbox-editor" /> }));

afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };
const sheet = () => screen.findByRole('dialog', { name: 'Discard unsaved changes?' }, T);

describe('leave guard for the bridge page and the backup schedule', () => {
  it('an unsaved bridge edit asks before a link leaves; Keep editing keeps it', async () => {
    renderSettings(`/source/${BRIDGE}/settings/mqtt-bridge`, { fixtures: bridgeFixtures() });
    const url = await screen.findByDisplayValue('mqtts://mqtt.athensmesh.gr:8883', {}, T);
    fireEvent.change(url, { target: { value: 'mqtts://mqtt.athensmesh.gr:8884' } });
    // Home on the rail leaves the device's settings.
    fireEvent.click(screen.getAllByRole('link').find((a) => a.getAttribute('href') === '/overview' || a.getAttribute('href') === '/')!);
    const s = await sheet();
    fireEvent.click(within(s).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByDisplayValue('mqtts://mqtt.athensmesh.gr:8884')).toBeInTheDocument();
  }, 30_000);

  it('an unsaved backup schedule asks before a link leaves', async () => {
    renderSettings(`${g2}/settings/maintenance/backup`, { fixtures: { ...maintenanceFixtures, ...reloadFixtures() } });
    const auto = await screen.findByRole('switch', { name: 'Enable Automatic Backups' }, T);
    // The stored schedule (on) has loaded.
    await waitFor(() => expect(auto).toBeChecked(), T);
    fireEvent.click(auto);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings' })).getByRole('link', { name: 'LoRa' }));
    const s = await sheet();
    expect(s).toHaveTextContent('Enable Automatic Backups');
  }, 30_000);
});
