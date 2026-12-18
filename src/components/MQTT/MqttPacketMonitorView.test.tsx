/**
 * @vitest-environment jsdom
 *
 * Tests for the MQTT Packet Monitor view: initial load + envelope unwrap,
 * enable banner + capture toggle, Clear permission gating, gateway filter
 * wiring, and pause skipping the poll tick.
 *
 * See docs/internal/dev-notes/MQTT_PACKET_MONITOR_PHASE2_SPEC.md §5.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { MqttGroupedPacket, MqttGateway } from './mqttPacketTypes';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

let hasPermissionImpl: (resource: string, action: string) => boolean = () => true;
let isAdminImpl = true;
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: (resource: string, action: string) => hasPermissionImpl(resource, action),
    authStatus: { user: { isAdmin: isAdminImpl } },
  }),
}));

const csrfFetchMock = vi.fn();
vi.mock('../../hooks/useCsrfFetch', () => ({
  useCsrfFetch: () => csrfFetchMock,
}));

let nodesFixture: Array<{ nodeNum: number; user?: { longName?: string; shortName?: string } }> = [];
vi.mock('../../hooks/useServerData', () => ({
  useNodes: () => ({ nodes: nodesFixture, isLoading: false, error: null }),
}));

import MqttPacketMonitorView from './MqttPacketMonitorView';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const basePacket = (overrides: Partial<MqttGroupedPacket> = {}): MqttGroupedPacket => ({
  packetId: 1001,
  fromNode: 111111111,
  fromNodeId: '!069f76f7',
  toNode: 0xffffffff,
  toNodeId: '!ffffffff',
  channel: 0,
  channelId: 'LongFast',
  portnum: 1,
  portnumName: 'TEXT_MESSAGE_APP',
  encrypted: 0,
  ingestOutcome: 'ingested',
  payloadSize: 12,
  payloadPreview: 'hello world',
  gatewayCount: 2,
  receptionCount: 3,
  firstHeard: 1700000000000,
  lastHeard: 1700000005000,
  bitfield: 1,
  okToMqttViolation: 0,
  ...overrides,
});

const baseGateway = (overrides: Partial<MqttGateway> = {}): MqttGateway => ({
  gatewayId: '!aabbccdd',
  gatewayNodeNum: 2864434397,
  receptionCount: 5,
  lastHeard: 1700000005000,
  ...overrides,
});

const packetsEnvelope = (packets: MqttGroupedPacket[], extra: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    packets,
    total: packets.length,
    offset: 0,
    limit: 5000,
    enabled: true,
    maxCount: 5000,
    maxAgeHours: 24,
    ...extra,
  },
});

const gatewaysEnvelope = (gateways: MqttGateway[]) => ({
  success: true,
  data: { gateways },
});

/** Route the mock csrfFetch by URL shape: gateways vs. packets list. */
function installFetchRouter(opts: {
  packets?: MqttGroupedPacket[];
  gateways?: MqttGateway[];
  enabled?: boolean;
} = {}) {
  const { packets = [], gateways = [], enabled = true } = opts;
  csrfFetchMock.mockImplementation(async (url: string) => {
    if (url.includes('/gateways')) {
      return jsonResponse(gatewaysEnvelope(gateways));
    }
    return jsonResponse(packetsEnvelope(packets, { enabled }));
  });
}

describe('MqttPacketMonitorView', () => {
  const baseUrl = '';
  const sourceId = 'source-abc';

  beforeEach(() => {
    csrfFetchMock.mockReset();
    hasPermissionImpl = () => true;
    nodesFixture = [];
    localStorage.clear();
    // shouldAdvanceTime lets real-time polling (e.g. Testing Library's
    // waitFor/findBy) progress while we still control the 5s poll interval
    // with vi.advanceTimersByTime — mirrors ToastContainer.test.tsx.
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders grouped rows from the wrapped {success,data} envelope (regression guard)', async () => {
    installFetchRouter({ packets: [basePacket()] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    // A component that read body.packets directly (the MeshCore mistake)
    // would never render this row.
    await screen.findByText('hello world');
    expect(screen.getByText('TEXT_MESSAGE_APP')).toBeTruthy();
  });

  it('shows the header count', async () => {
    installFetchRouter({ packets: [basePacket(), basePacket({ packetId: 1002, lastHeard: 1700000006000 })] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    await waitFor(() => {
      expect(document.querySelector('.mqpm-count')?.textContent).toBe('2');
    });
  });

  it('shows the enable banner when capture is disabled and POSTs the setting when enabled', async () => {
    installFetchRouter({ packets: [], enabled: false });
    csrfFetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        return jsonResponse({ success: true });
      }
      if (url.includes('/gateways')) {
        return jsonResponse(gatewaysEnvelope([]));
      }
      return jsonResponse(packetsEnvelope([], { enabled: false }));
    });
    hasPermissionImpl = (resource) => resource === 'settings';

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    const enableButton = await screen.findByText('Enable capture');
    fireEvent.click(enableButton);

    await waitFor(() => {
      const postCall = csrfFetchMock.mock.calls.find(
        ([, options]) => (options as RequestInit | undefined)?.method === 'POST'
      );
      expect(postCall).toBeTruthy();
      const [url, options] = postCall!;
      expect(url).toBe(`${baseUrl}/api/settings`);
      expect(JSON.parse((options as RequestInit).body as string)).toEqual({ mqtt_packet_log_enabled: '1' });
    });
  });

  it('shows a Stop button in the toolbar while capturing and POSTs 0 to stop (#4957)', async () => {
    csrfFetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') return jsonResponse({ success: true });
      if (url.includes('/gateways')) return jsonResponse(gatewaysEnvelope([]));
      return jsonResponse(packetsEnvelope([basePacket()], { enabled: true }));
    });
    hasPermissionImpl = () => true;

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    fireEvent.click(screen.getByTitle('Stop capturing'));

    await waitFor(() => {
      const postCall = csrfFetchMock.mock.calls.find(
        ([, options]) => (options as RequestInit | undefined)?.method === 'POST'
      );
      expect(postCall).toBeTruthy();
      const [url, options] = postCall!;
      expect(url).toBe(`${baseUrl}/api/settings`);
      expect(JSON.parse((options as RequestInit).body as string)).toEqual({ mqtt_packet_log_enabled: '0' });
    });
  });

  it('keeps showing Stop when the stop POST fails — no optimistic flip (#4957)', async () => {
    csrfFetchMock.mockImplementation(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') return jsonResponse({ error: 'boom' }, 500);
      if (url.includes('/gateways')) return jsonResponse(gatewaysEnvelope([]));
      return jsonResponse(packetsEnvelope([basePacket()], { enabled: true }));
    });
    hasPermissionImpl = () => true;

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    fireEvent.click(screen.getByTitle('Stop capturing'));

    // The POST was attempted…
    await waitFor(() => {
      const postCall = csrfFetchMock.mock.calls.find(
        ([, options]) => (options as RequestInit | undefined)?.method === 'POST'
      );
      expect(postCall).toBeTruthy();
    });
    // …but since it failed, the control must not flip to "Start capturing".
    expect(screen.getByTitle('Stop capturing')).toBeTruthy();
    expect(screen.queryByTitle('Start capturing')).toBeNull();
  });

  it('hides the Stop button without settings:write (#4957)', async () => {
    installFetchRouter({ packets: [basePacket()], enabled: true });
    hasPermissionImpl = (resource) => resource !== 'settings';

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    expect(screen.queryByTitle('Stop capturing')).toBeNull();
    expect(screen.queryByTitle('Start capturing')).toBeNull();
  });

  it('hides the Clear button without packetmonitor:write', async () => {
    installFetchRouter({ packets: [basePacket()] });
    hasPermissionImpl = (resource) => resource !== 'packetmonitor';

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    await screen.findByText('hello world');
    expect(screen.queryByTitle('Clear')).toBeNull();
  });

  it('clears the log with packetmonitor:write (confirm + DELETE)', async () => {
    installFetchRouter({ packets: [basePacket()] });
    hasPermissionImpl = () => true;
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    csrfFetchMock.mockImplementationOnce(async () => jsonResponse({ success: true, data: { deleted: 1 } }));

    fireEvent.click(screen.getByTitle('Clear'));

    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => {
      const deleteCall = csrfFetchMock.mock.calls.find(
        ([, options]) => (options as RequestInit | undefined)?.method === 'DELETE'
      );
      expect(deleteCall).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.queryByText('hello world')).toBeNull();
    });

    confirmSpy.mockRestore();
  });

  it('does not clear when the confirm dialog is dismissed', async () => {
    installFetchRouter({ packets: [basePacket()] });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    fireEvent.click(screen.getByTitle('Clear'));

    expect(confirmSpy).toHaveBeenCalled();
    const deleteCall = csrfFetchMock.mock.calls.find(
      ([, options]) => (options as RequestInit | undefined)?.method === 'DELETE'
    );
    expect(deleteCall).toBeUndefined();

    confirmSpy.mockRestore();
  });

  it('selecting a gateway in the dropdown adds gateways=<id> to the next request URL', async () => {
    installFetchRouter({ packets: [basePacket()], gateways: [baseGateway()] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    // Open the filter panel, then the gateway dropdown.
    fireEvent.click(screen.getByTitle('Filters'));
    fireEvent.click(screen.getByRole('button', { name: /Gateways/ }));

    const checkbox = await screen.findByRole('checkbox', { name: /!aabbccdd/ });
    csrfFetchMock.mockClear();
    fireEvent.click(checkbox);

    await waitFor(() => {
      const packetsCall = csrfFetchMock.mock.calls.find(([url]) => {
        const parsed = new URL(url as string, 'http://localhost');
        return parsed.searchParams.get('gateways') === '!aabbccdd';
      });
      expect(packetsCall).toBeTruthy();
    });
  });

  it('refreshes the gateway list when the dropdown is opened', async () => {
    installFetchRouter({ packets: [basePacket()], gateways: [baseGateway()] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    fireEvent.click(screen.getByTitle('Filters'));
    csrfFetchMock.mockClear();

    // Opening the dropdown (closed -> open) must refetch /gateways so the
    // list is fresh at the moment of use (regression: mount-only loading
    // left the panel permanently stale/empty on live sources).
    fireEvent.click(screen.getByRole('button', { name: /Gateways/ }));

    await waitFor(() => {
      const gatewaysCall = csrfFetchMock.mock.calls.find(
        ([url]) => typeof url === 'string' && url.includes('/gateways')
      );
      expect(gatewaysCall).toBeTruthy();
    });

    // Closing the dropdown (open -> closed) must NOT refetch.
    csrfFetchMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Gateways/ }));
    const gatewaysCallAfterClose = csrfFetchMock.mock.calls.find(
      ([url]) => typeof url === 'string' && url.includes('/gateways')
    );
    expect(gatewaysCallAfterClose).toBeUndefined();
  });

  it('Refresh reloads both the packet list and the gateway list', async () => {
    installFetchRouter({ packets: [basePacket()], gateways: [baseGateway()] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    csrfFetchMock.mockClear();
    fireEvent.click(screen.getByTitle('Refresh'));

    await waitFor(() => {
      const urls = csrfFetchMock.mock.calls.map(([url]) => url as string);
      expect(urls.some(u => u.includes('/gateways'))).toBe(true);
      expect(urls.some(u => u.includes('/mqtt/packets?'))).toBe(true);
    });
  });

  it('skips the poll tick while paused', async () => {
    installFetchRouter({ packets: [basePacket()] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    fireEvent.click(screen.getByTitle('Pause'));

    const callCountAfterInitialLoad = csrfFetchMock.mock.calls.length;

    await act(async () => {
      vi.advanceTimersByTime(15000);
    });

    expect(csrfFetchMock.mock.calls.length).toBe(callCountAfterInitialLoad);
  });

  it('polls again on the next tick while not paused', async () => {
    installFetchRouter({ packets: [basePacket()] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');

    const callCountAfterInitialLoad = csrfFetchMock.mock.calls.length;

    await act(async () => {
      vi.advanceTimersByTime(5000);
    });

    await waitFor(() => {
      expect(csrfFetchMock.mock.calls.length).toBeGreaterThan(callCountAfterInitialLoad);
    });
  });

  it('renders the ok_to_mqtt violation badge on a grouped row when okToMqttViolation is 1', async () => {
    installFetchRouter({ packets: [basePacket({ okToMqttViolation: 1, bitfield: 0 })] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    const badge = await screen.findByText('violation');
    expect(badge.className).toContain('mqpm-badge-violation');
    expect(badge.className).toContain('mqpm-badge');
    expect(screen.getByText('TEXT_MESSAGE_APP')).toBeTruthy();
  });

  it('does not render the violation badge when okToMqttViolation is 0', async () => {
    installFetchRouter({ packets: [basePacket()] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    await screen.findByText('hello world');
    expect(screen.queryByText('violation')).toBeNull();
  });

  it('does not render the violation badge for a suspected (null bitfield) row', async () => {
    installFetchRouter({ packets: [basePacket({ bitfield: null, okToMqttViolation: 0 })] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    await screen.findByText('hello world');
    expect(screen.queryByText('violation')).toBeNull();
    expect(screen.queryByText('unknown')).toBeNull();
  });

  it('the violation badge explains the at-least-one-gateway semantic in its title', async () => {
    installFetchRouter({ packets: [basePacket({ okToMqttViolation: 1, bitfield: 0 })] });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    const badge = await screen.findByText('violation');
    expect(badge.getAttribute('title')).toBe(
      'At least one gateway relayed this packet to MQTT although the sender did not opt in (ok_to_mqtt = 0). Open the packet to see which gateway.'
    );
  });

  it('the capture-disabled banner says violation detection keeps running', async () => {
    installFetchRouter({ packets: [], enabled: false });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    await screen.findByText('MQTT packet capture is off. No new packets will be recorded until you enable it.');
    // Both the disabled banner and the disabled empty state render the note
    // simultaneously (there are no packets), so assert at least one instance.
    expect(screen.getAllByText(
      'ok_to_mqtt violation detection keeps running while capture is off — turning capture on only makes the per-packet violation badge visible here. Confirmed violations are always listed in Analysis & Reports → ok_to_mqtt violations.'
    ).length).toBeGreaterThan(0);
  });

  it('the disabled empty state repeats the violation-detection note', async () => {
    installFetchRouter({ packets: [], enabled: false });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    await screen.findByText('No packets captured. Enable capture to start recording.');
    const note = screen.getByText(
      'ok_to_mqtt violation detection keeps running while capture is off — turning capture on only makes the per-packet violation badge visible here. Confirmed violations are always listed in Analysis & Reports → ok_to_mqtt violations.',
      { selector: '.mqpm-empty-note' }
    );
    expect(note).toBeTruthy();
  });

  it('the enabled empty state does not show the violation-detection note', async () => {
    installFetchRouter({ packets: [], enabled: true });

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);

    await screen.findByText('No packets captured yet. Waiting for MQTT traffic…');
    expect(screen.queryByText(
      'ok_to_mqtt violation detection keeps running while capture is off — turning capture on only makes the per-packet violation badge visible here. Confirmed violations are always listed in Analysis & Reports → ok_to_mqtt violations.'
    )).toBeNull();
  });

  it('does not save a blank or out-of-range retention limit on blur (#5649)', async () => {
    installFetchRouter({ packets: [basePacket()] });
    localStorage.setItem('mqttPacketMonitor.showFilters', 'true');

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');
    const maxCount = screen.getByLabelText('Max count') as HTMLInputElement;
    await waitFor(() => expect(maxCount.value).toBe('5000'));
    const settingsPosts = () => csrfFetchMock.mock.calls.filter(
      ([, options]) => (options as RequestInit | undefined)?.method === 'POST'
    );

    // Blank: stays blank, outlined, and nothing is written (it used to save "0").
    fireEvent.focus(maxCount);
    fireEvent.change(maxCount, { target: { value: '' } });
    fireEvent.blur(maxCount);
    expect(maxCount.value).toBe('');
    expect(maxCount).toHaveAttribute('aria-invalid', 'true');
    expect(settingsPosts()).toHaveLength(0);

    // Under the 100-row floor: same.
    fireEvent.focus(maxCount);
    fireEvent.change(maxCount, { target: { value: '5' } });
    fireEvent.blur(maxCount);
    expect(maxCount).toHaveAttribute('aria-invalid', 'true');
    expect(settingsPosts()).toHaveLength(0);

    // A valid limit saves as before.
    fireEvent.focus(maxCount);
    fireEvent.change(maxCount, { target: { value: '2000' } });
    fireEvent.blur(maxCount);
    await waitFor(() => expect(settingsPosts()).toHaveLength(1));
    expect(JSON.parse((settingsPosts()[0][1] as RequestInit).body as string))
      .toEqual({ mqtt_packet_log_max_count: '2000' });
  });

  it('a poll does not overwrite a retention limit the admin is editing, and follows the server otherwise', async () => {
    let serverMax = 5000;
    csrfFetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/gateways')) return jsonResponse(gatewaysEnvelope([]));
      return jsonResponse(packetsEnvelope([basePacket()], { maxCount: serverMax }));
    });
    localStorage.setItem('mqttPacketMonitor.showFilters', 'true');

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');
    const maxCount = screen.getByLabelText('Max count') as HTMLInputElement;
    await waitFor(() => expect(maxCount.value).toBe('5000'));

    // Not being edited: another admin's change shows on the next poll.
    serverMax = 6000;
    const polled = () => csrfFetchMock.mock.calls.filter(([url]) => String(url).includes('/mqtt/packets?')).length;
    let before = polled();
    await act(async () => { vi.advanceTimersByTime(5000); });
    await waitFor(() => expect(polled()).toBeGreaterThan(before));
    await waitFor(() => expect(maxCount.value).toBe('6000'));

    // Edited, not yet saved: the poll leaves the edit alone.
    fireEvent.focus(maxCount);
    fireEvent.change(maxCount, { target: { value: '2000' } });
    before = polled();
    await act(async () => { vi.advanceTimersByTime(5000); });
    await waitFor(() => expect(polled()).toBeGreaterThan(before));
    await act(async () => { await Promise.resolve(); });
    expect(maxCount.value).toBe('2000');

    // The blur saves the edit, not the polled value.
    csrfFetchMock.mockImplementationOnce(async () => jsonResponse({ success: true }));
    fireEvent.blur(maxCount);
    await waitFor(() => {
      const posts = csrfFetchMock.mock.calls.filter(([, o]) => (o as RequestInit | undefined)?.method === 'POST');
      expect(posts).toHaveLength(1);
      expect(JSON.parse((posts[0][1] as RequestInit).body as string)).toEqual({ mqtt_packet_log_max_count: '2000' });
    });
  });

  it('a retention limit that fails to save shows the stored value again', async () => {
    installFetchRouter({ packets: [basePacket()] });
    localStorage.setItem('mqttPacketMonitor.showFilters', 'true');

    render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');
    const maxAge = screen.getByLabelText('Max age (h)') as HTMLInputElement;
    await waitFor(() => expect(maxAge.value).toBe('24'));

    csrfFetchMock.mockImplementationOnce(async () => jsonResponse({ error: 'Forbidden' }, 403));
    fireEvent.focus(maxAge);
    fireEvent.change(maxAge, { target: { value: '48' } });
    fireEvent.blur(maxAge);
    await waitFor(() => expect(maxAge.value).toBe('24'));
  });

  it('keeps the gateway filter per source; a new source starts with none', async () => {
    installFetchRouter({ packets: [basePacket()], gateways: [baseGateway()] });
    // No old shared key here: a source without its own choice starts from that
    // key when it exists (useMqttPacketMonitor.test.tsx, #6365).
    localStorage.removeItem('mqttPacketMonitor.selectedGateways');
    localStorage.setItem('mqttPacketMonitor.selectedGateways:source-other', JSON.stringify(['!22222222']));

    const { rerender } = render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
    await screen.findByText('hello world');
    const firstUrl = new URL(csrfFetchMock.mock.calls.find(([u]) => String(u).includes('/mqtt/packets?'))![0] as string, 'http://localhost');
    expect(firstUrl.searchParams.get('gateways')).toBeNull();

    fireEvent.click(screen.getByTitle('Filters'));
    fireEvent.click(screen.getByRole('button', { name: /Gateways/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /!aabbccdd/ }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(`mqttPacketMonitor.selectedGateways:${sourceId}`) ?? '[]')).toEqual(['!aabbccdd']),
    );
    expect(JSON.parse(localStorage.getItem('mqttPacketMonitor.selectedGateways:source-other')!)).toEqual(['!22222222']);

    // Switching source reads that source's own selection.
    csrfFetchMock.mockClear();
    rerender(<MqttPacketMonitorView baseUrl={baseUrl} sourceId="source-other" />);
    await waitFor(() => {
      const urls = csrfFetchMock.mock.calls.map(([u]) => new URL(u as string, 'http://localhost'));
      expect(urls.some((u) => u.pathname.includes('/source-other/') && u.searchParams.get('gateways') === '!22222222')).toBe(true);
    });
    expect(JSON.parse(localStorage.getItem(`mqttPacketMonitor.selectedGateways:${sourceId}`)!)).toEqual(['!aabbccdd']);
  });

  it('hides the retention limits from a non-admin settings writer (#6647 follow-up)', async () => {
    isAdminImpl = false;
    try {
      installFetchRouter({ packets: [basePacket()] });
      localStorage.setItem('mqttPacketMonitor.showFilters', 'true');

      render(<MqttPacketMonitorView baseUrl={baseUrl} sourceId={sourceId} />);
      await screen.findByText('hello world');

      // The capture toggle stays; the global sweep limits are admin-only.
      expect(screen.getByLabelText('Capture enabled')).toBeTruthy();
      expect(screen.queryByLabelText('Max count')).toBeNull();
      expect(screen.queryByLabelText('Max age (h)')).toBeNull();
    } finally {
      isAdminImpl = true;
    }
  });
});
