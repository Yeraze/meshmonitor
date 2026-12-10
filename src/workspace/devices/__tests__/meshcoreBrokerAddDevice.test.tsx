/**
 * @vitest-environment jsdom
 *
 * Add device offers Classic's MeshCore MQTT broker: a local MQTT listener that
 * MeshCore observers publish to (no radio; it never transmits). Its connection
 * step is Classic's broker form, checked with Classic's rules before Next, and
 * Save posts today's body once. Its own "start listening" choice is the only
 * auto-start control.
 */
import { describe, it, expect } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderDevices } from './devicesHarness';

const ADD = '/server/devices?add=1';

async function toBroker() {
  const dialog = await screen.findByRole('dialog', { name: 'Add device' });
  fireEvent.click(within(dialog).getByRole('radio', { name: 'MeshCore MQTT broker' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
  await within(dialog).findByText('Listener port (TCP)');
  return dialog;
}

describe('MeshCore MQTT broker in Add device', () => {
  it('the type picker offers it, and its connection step is the broker form', async () => {
    renderDevices(ADD);
    const dialog = await toBroker();
    expect(within(dialog).getByLabelText('Listener port (TCP)')).toHaveValue(1884);
    expect(within(dialog).getByText(/No radio: this source never transmits/)).toBeInTheDocument();
  });

  it('Next applies today\'s checks: a bad region stops it with today\'s words', async () => {
    const { log } = renderDevices(ADD);
    const dialog = await toBroker();
    fireEvent.change(within(dialog).getByLabelText(/Allowed regions/), { target: { value: 'A!' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Each region must be a 2 to 8 character IATA code');
    expect(log.writes).toHaveLength(0);
  });

  it('Save posts today\'s body once; the name step adds no second auto-start switch', async () => {
    const { log } = renderDevices(ADD);
    const dialog = await toBroker();
    fireEvent.change(within(dialog).getByLabelText(/Token audience/), { target: { value: 'meshmonitor.athensmesh.gr' } });
    fireEvent.change(within(dialog).getByLabelText(/Allowed regions/), { target: { value: 'ATH' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
    fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Athens observers' } });
    expect(within(dialog).queryByLabelText('Automatically connect on startup')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(log.writes.filter((w) => w.method === 'POST' && w.path === '/api/sources')).toHaveLength(1));
    const body = log.writes.find((w) => w.path === '/api/sources')!.body as { name: string; type: string; config: Record<string, unknown> };
    expect(body.name).toBe('Athens observers');
    expect(body.type).toBe('meshcore_mqtt_broker');
    expect(body.config).toMatchObject({ listener: { port: 1884 }, regions: ['ATH'], auth: { tokenAudience: 'meshmonitor.athensmesh.gr' }, autoConnect: true });
  });
});
