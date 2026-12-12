/**
 * @vitest-environment jsdom
 *
 * "Receive-only" in the device switcher and the Overview sidebar respects
 * send over MQTT (#4305): an MQTT broker that may send is not receive-only.
 * The send state is today's `/mqtt/native` status, read once per MQTT source
 * (the key chat uses, no polling, no retry).
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { ToastProvider } from '../../../components/ToastContainer';
import WorkspaceShell from '../WorkspaceShell';

const nativeAnswer = (enabled: boolean) => ({
  'GET /api/sources/:id/mqtt/native': () => ({ success: true, data: { ...athensFixture.mqttNative, enabled } }),
});
const nativeCalls = (sourceId: string) =>
  vi.mocked(fetch).mock.calls.filter(([u]) => new URL(String(u), 'http://x').pathname === `/api/sources/${sourceId}/mqtt/native`);

function renderShell(opts: Parameters<typeof renderWorkspace>[1]) {
  return renderWorkspace(
    <ToastProvider>
      <WorkspaceShell>
        <span />
      </WorkspaceShell>
    </ToastProvider>,
    opts,
  );
}

async function switcherRow() {
  fireEvent.click(await screen.findByRole('button', { name: /switch device/i }));
  const sheet = await screen.findByRole('dialog', { name: 'Devices' });
  await within(sheet).findByText('2');
  return within(sheet).getByRole('link', { name: /^Athens MQTT/ });
}

async function sidebarRow() {
  const devices = within(await screen.findByRole('list', { name: 'Devices' }));
  await devices.findByText('12 online');
  return devices.getByRole('link', { name: /Athens MQTT/ });
}

describe('Receive-only and send over MQTT', () => {
  it('the switcher drops "Receive-only" when the MQTT source may send', async () => {
    renderShell({ route: '/overview', phone: true, fixtures: nativeAnswer(true) });
    const row = await switcherRow();
    await waitFor(() => expect(row).toHaveAccessibleName('Athens MQTT, MQTT broker · Connected'));
    expect(row).not.toHaveTextContent('Receive-only');
  });

  it('the Overview sidebar drops "Receive-only" when the MQTT source may send', async () => {
    renderShell({ route: '/overview/map', fixtures: nativeAnswer(true) });
    const row = await sidebarRow();
    await waitFor(() => expect(row).not.toHaveTextContent('Receive-only'));
  });

  it('with send over MQTT off, both keep "Receive-only"', async () => {
    renderShell({ route: '/overview', phone: true, fixtures: nativeAnswer(false) });
    const row = await switcherRow();
    await waitFor(() => expect(nativeCalls(SOURCE_IDS.mqtt)).toHaveLength(1));
    expect(row).toHaveTextContent('Receive-only');
  });

  it('a failed status read keeps "Receive-only" and is not retried; a radio is never asked', async () => {
    renderShell({
      route: '/overview/map',
      fixtures: {
        'GET /api/sources/:id/mqtt/native': () =>
          new Response(JSON.stringify({ success: false, error: 'Forbidden', code: 'FORBIDDEN' }), { status: 403, headers: { 'content-type': 'application/json' } }),
      },
    });
    const row = await sidebarRow();
    await waitFor(() => expect(nativeCalls(SOURCE_IDS.mqtt)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 300));
    expect(nativeCalls(SOURCE_IDS.mqtt)).toHaveLength(1);
    expect(row).toHaveTextContent('Receive-only');
    expect(nativeCalls(SOURCE_IDS.g2)).toHaveLength(0);
  });
});
