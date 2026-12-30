/**
 * @vitest-environment jsdom
 *
 * The MQTT section gates the form on `configuration:write` for the active
 * source, the permission `POST /api/config/mqtt` checks. The fieldset is
 * `disabled` and a banner is rendered when the caller lacks the grant. Quick
 * configure also writes the source's `mqttLink`, so it needs `sources:write`
 * as well.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// --- mocks ---------------------------------------------------------------

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

const hasPermissionMock = vi.fn();
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ hasPermission: hasPermissionMock }),
}));

vi.mock('../../contexts/SourceContext', () => ({
  useSource: () => ({ sourceId: 'src-a', sourceName: 'A' }),
}));

vi.mock('../../contexts/CsrfContext', () => ({
  useCsrf: () => ({ getToken: () => 'csrf' }),
}));

vi.mock('../../hooks/useSaveBar', () => ({
  useSaveBar: vi.fn(),
}));

const { sourcesRef } = vi.hoisted(() => ({ sourcesRef: { current: [] as unknown[] } }));
vi.mock('../../hooks/useDashboardData', () => ({
  useDashboardSources: () => ({ data: sourcesRef.current }),
}));

vi.mock('../../init', () => ({ appBasename: '' }));

vi.mock('../../utils/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import MQTTConfigSection from './MQTTConfigSection';

// Minimal stable props — values don't matter for this test, only the
// permission gating behavior.
const baseProps = {
  mqttEnabled: false,
  mqttAddress: '',
  mqttUsername: '',
  mqttPassword: '',
  mqttEncryptionEnabled: false,
  mqttJsonEnabled: false,
  mqttRoot: '',
  tlsEnabled: false,
  proxyToClientEnabled: false,
  mapReportingEnabled: false,
  mapPublishIntervalSecs: 0,
  mapPositionPrecision: 13,
  mapShouldReportLocation: false,
  setMqttEnabled: vi.fn(),
  setMqttAddress: vi.fn(),
  setMqttUsername: vi.fn(),
  setMqttPassword: vi.fn(),
  setMqttEncryptionEnabled: vi.fn(),
  setMqttJsonEnabled: vi.fn(),
  setMqttRoot: vi.fn(),
  setTlsEnabled: vi.fn(),
  setProxyToClientEnabled: vi.fn(),
  setMapReportingEnabled: vi.fn(),
  setMapPublishIntervalSecs: vi.fn(),
  setMapPositionPrecision: vi.fn(),
  setMapShouldReportLocation: vi.fn(),
  isSaving: false,
  onSave: vi.fn(async () => {}),
};

beforeEach(() => {
  hasPermissionMock.mockReset();
  sourcesRef.current = [];
});

describe('MQTTConfigSection — permission gate (PR-C)', () => {
  it('permitted user: fieldset is NOT disabled and no banner is rendered', () => {
    hasPermissionMock.mockReturnValue(true);
    render(<MQTTConfigSection {...baseProps} />);

    // The section's own permission fieldset, inside ConfigSection's body one (#5818).
    const fieldset = document.querySelector('fieldset fieldset');
    expect(fieldset).not.toBeNull();
    expect((fieldset as HTMLFieldSetElement).disabled).toBe(false);

    expect(screen.queryByTestId('mqtt-permission-banner')).toBeNull();
  });

  it('denied user: fieldset IS disabled and the permission banner renders', () => {
    hasPermissionMock.mockReturnValue(false);
    render(<MQTTConfigSection {...baseProps} />);

    // The section's own permission fieldset, inside ConfigSection's body one (#5818).
    const fieldset = document.querySelector('fieldset fieldset');
    expect(fieldset).not.toBeNull();
    expect((fieldset as HTMLFieldSetElement).disabled).toBe(true);

    const banner = screen.getByTestId('mqtt-permission-banner');
    expect(banner).toBeInTheDocument();
    expect(banner.textContent).toMatch(/permission/i);
  });

  it('gates the form on configuration/write, the permission the save route checks', () => {
    hasPermissionMock.mockReturnValue(true);
    render(<MQTTConfigSection {...baseProps} />);
    expect(hasPermissionMock).toHaveBeenCalledWith('configuration', 'write', { sourceId: 'src-a' });
  });

  const grant = (allowed: string[]) =>
    hasPermissionMock.mockImplementation((resource: string, action: string) => allowed.includes(`${resource}:${action}`));
  const withProxyTarget = () => {
    sourcesRef.current = [
      { id: 'src-a', name: 'A', type: 'meshtastic_tcp', enabled: true, config: {} },
      { id: 'brk', name: 'B', type: 'mqtt_broker', enabled: true, config: {} },
    ];
  };

  it('configuration:write without sources:write: form editable, quick configure disabled', () => {
    grant(['configuration:write']);
    withProxyTarget();
    render(<MQTTConfigSection {...baseProps} />);
    expect((document.querySelector('fieldset fieldset') as HTMLFieldSetElement).disabled).toBe(false);
    expect(screen.queryByTestId('mqtt-permission-banner')).toBeNull();
    expect((document.getElementById('mqttQuickConfig') as HTMLSelectElement).disabled).toBe(true);
  });

  it('sources:write without configuration:write: form locked (its save would be refused)', () => {
    grant(['sources:write']);
    render(<MQTTConfigSection {...baseProps} />);
    expect((document.querySelector('fieldset fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    expect(screen.getByTestId('mqtt-permission-banner')).toBeInTheDocument();
  });

  it('both grants: quick configure enabled', () => {
    grant(['configuration:write', 'sources:write']);
    withProxyTarget();
    render(<MQTTConfigSection {...baseProps} />);
    expect((document.getElementById('mqttQuickConfig') as HTMLSelectElement).disabled).toBe(false);
  });
});

describe('MQTTConfigSection — bridged-node MQTT Client Proxy recommendation', () => {
  beforeEach(() => hasPermissionMock.mockReturnValue(true));

  it('renders the bridged-node recommendation note when isBridged is true', () => {
    render(<MQTTConfigSection {...baseProps} isBridged={true} />);
    const note = screen.getByTestId('mqtt-bridged-note');
    expect(note).toBeInTheDocument();
  });

  it('does not render the note when isBridged is false', () => {
    render(<MQTTConfigSection {...baseProps} isBridged={false} />);
    expect(screen.queryByTestId('mqtt-bridged-note')).toBeNull();
  });

  it('does not render the note when isBridged is omitted (defaults to false)', () => {
    render(<MQTTConfigSection {...baseProps} />);
    expect(screen.queryByTestId('mqtt-bridged-note')).toBeNull();
  });
});

describe('MQTTConfigSection — node MQTT settings guide', () => {
  beforeEach(() => hasPermissionMock.mockReturnValue(true));

  it('opens with the guide, including the log-in-by-itself paragraph', () => {
    render(<MQTTConfigSection {...baseProps} />);
    expect(screen.getByTestId('mqtt-node-settings-guide')).toBeInTheDocument();
    expect(screen.getByTestId('mqtt-node-settings-guide-direct')).toBeInTheDocument();
  });

  it('drops the log-in-by-itself paragraph on a bridged node, which has no network of its own', () => {
    render(<MQTTConfigSection {...baseProps} isBridged={true} />);
    expect(screen.getByTestId('mqtt-node-settings-guide')).toBeInTheDocument();
    expect(screen.queryByTestId('mqtt-node-settings-guide-direct')).toBeNull();
    expect(screen.getByTestId('mqtt-bridged-note')).toBeInTheDocument();
  });
});

// The rule itself is table-tested in src/utils/mqttProxyLink.test.ts; these pin
// that the form feeds it its own (unsaved) values.
describe('MQTTConfigSection — "nothing logs into MQTT" warning (#5013)', () => {
  const WARNING = 'mqtt-proxy-link-warning';
  const node = (config: unknown = {}) => ({ id: 'src-a', name: 'A', type: 'meshtastic_tcp', enabled: true, config });
  const broker = (enabled = true) => ({ id: 'brk', name: 'B', type: 'mqtt_broker', enabled, config: {} });
  const linked = { mqttLink: { enabled: true, mqttBrokerSourceId: 'brk' } };
  const proxyOn = { ...baseProps, mqttEnabled: true, proxyToClientEnabled: true };

  beforeEach(() => hasPermissionMock.mockReturnValue(true));

  it('shows with proxy on and no link, with a link to the docs section', () => {
    sourcesRef.current = [node(), broker()];
    render(<MQTTConfigSection {...proxyOn} />);
    const alert = screen.getByTestId(WARNING);
    expect(alert.querySelector('a')).toHaveAttribute(
      'href', 'https://meshmonitor.org/features/mqtt-broker#why-no-mqtt-traffic',
    );
  });

  it('offers turning Proxy to Client off first, for a node with its own network', () => {
    sourcesRef.current = [node(), broker()];
    render(<MQTTConfigSection {...proxyOn} />);
    const items = screen.getByTestId(WARNING).querySelectorAll('li');
    expect(items[0]).toHaveAttribute('data-testid', 'mqtt-proxy-warning-turn-off');
  });

  it('does not offer turning Proxy to Client off on a bridged node, which has no network of its own', () => {
    sourcesRef.current = [node(), broker()];
    render(<MQTTConfigSection {...proxyOn} isBridged={true} />);
    expect(screen.getByTestId(WARNING)).toBeInTheDocument();
    expect(screen.queryByTestId('mqtt-proxy-warning-turn-off')).toBeNull();
  });

  it('hides with a link to an enabled MQTT source', () => {
    sourcesRef.current = [node(linked), broker()];
    render(<MQTTConfigSection {...proxyOn} />);
    expect(screen.queryByTestId(WARNING)).toBeNull();
  });

  it('shows when the linked source is disabled', () => {
    sourcesRef.current = [node(linked), broker(false)];
    render(<MQTTConfigSection {...proxyOn} />);
    expect(screen.getByTestId(WARNING)).toBeInTheDocument();
  });

  it('hides with proxy off, or with MQTT off', () => {
    sourcesRef.current = [node(), broker()];
    const { unmount } = render(<MQTTConfigSection {...proxyOn} proxyToClientEnabled={false} />);
    expect(screen.queryByTestId(WARNING)).toBeNull();
    unmount();
    render(<MQTTConfigSection {...proxyOn} mqttEnabled={false} />);
    expect(screen.queryByTestId(WARNING)).toBeNull();
  });

  it('hides when a Virtual Node client carries MQTT', () => {
    sourcesRef.current = [node(), broker()];
    render(<MQTTConfigSection {...proxyOn} proxyClientAttached />);
    expect(screen.queryByTestId(WARNING)).toBeNull();
  });
});

// MapReportSettings.should_report_location (fw 2.6.8+): the local form used to
// have no control for it, and Save sent it as false.
describe('MQTTConfigSection — Report Location consent', () => {
  const mapOn = { ...baseProps, mqttEnabled: true, mapReportingEnabled: true };

  beforeEach(() => hasPermissionMock.mockReturnValue(true));

  it('shows the loaded consent under Map Reporting', () => {
    render(<MQTTConfigSection {...mapOn} mapShouldReportLocation />);
    expect(screen.getByRole('checkbox', { name: /^mqtt_config\.map_report_location/ })).toBeChecked();
  });

  it('ticking it calls the setter with the new value', () => {
    const setMapShouldReportLocation = vi.fn();
    render(<MQTTConfigSection {...mapOn} setMapShouldReportLocation={setMapShouldReportLocation} />);
    const box = screen.getByRole('checkbox', { name: /^mqtt_config\.map_report_location/ });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(setMapShouldReportLocation).toHaveBeenCalledWith(true);
  });

  it('shows the zero hint for a stored precision of 0', () => {
    render(<MQTTConfigSection {...mapOn} mapPositionPrecision={0} />);
    expect(screen.getByText('zero_hint.map_position_precision')).toBeInTheDocument();
  });
});
