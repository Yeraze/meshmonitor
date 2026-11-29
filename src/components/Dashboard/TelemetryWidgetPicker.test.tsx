/**
 * @vitest-environment jsdom
 *
 * Add Widget "More..." node picker (#6599): node search, metric list, the
 * confirm step before any mesh request, the Meshtastic 60 s reply watch (one
 * request, no retry), the MeshCore blocking cascade call, and the no-data
 * branch (Track anyway / Cancel). The API is mocked; nothing is sent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock((key: string) => key);
});

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), setBaseUrl: vi.fn(), getBaseUrl: vi.fn(() => '') }));
vi.mock('../../services/api', () => ({ default: api }));
vi.mock('../../hooks/useResolvedSourceId', () => ({ useResolvedSourceId: () => 'src-1' }));

import TelemetryWidgetPicker from './TelemetryWidgetPicker';
import AddWidgetModal from '../AddWidgetModal';
import { meshtasticDashboardSource, meshcoreDashboardSource, type DashboardDataSource } from './dataSources';
import type { FavoriteChart, NodeInfo } from './types';

const MC_KEY = 'ab'.repeat(32);

const meshtasticNodes = new Map<string, NodeInfo>([
  ['!aaaa0001', { nodeNum: 0xaaaa0001, user: { id: '!aaaa0001', longName: 'Hilltop Relay', shortName: 'HILL' }, lastHeard: 200 }],
  ['!bbbb0002', { nodeNum: 0xbbbb0002, user: { id: '!bbbb0002', longName: 'Garden Sensor', shortName: 'GRDN' }, lastHeard: 100 }],
  // No long name: the display must fall back instead of rendering blank.
  ['!cccc0003', { nodeNum: 0xcccc0003, user: { id: '!cccc0003', longName: null as unknown as string, shortName: 'CC' }, lastHeard: 50 }],
]);

const meshcoreNodes = new Map<string, NodeInfo>([
  [MC_KEY, { nodeNum: 1, user: { id: MC_KEY, longName: 'Ridge Repeater', shortName: 'Ridg' }, lastHeard: 10 }],
]);

const rows = (...types: string[]) => types.map((telemetryType) => ({ telemetryType, value: 1, timestamp: 1 }));

function renderPicker(opts: {
  nodes?: Map<string, NodeInfo>;
  dataSource?: DashboardDataSource;
  favorites?: FavoriteChart[];
} = {}) {
  const onAdd = vi.fn(async () => {});
  const onDone = vi.fn();
  const onShowHelp = vi.fn();
  const onBack = vi.fn();
  render(
    <TelemetryWidgetPicker
      nodes={opts.nodes ?? meshtasticNodes}
      dataSource={opts.dataSource ?? meshtasticDashboardSource}
      favorites={opts.favorites ?? []}
      onAdd={onAdd}
      onDone={onDone}
      onShowHelp={onShowHelp}
      onBack={onBack}
    />,
  );
  return { onAdd, onDone, onShowHelp, onBack };
}

const search = (value: string) =>
  fireEvent.change(screen.getByLabelText('dashboard.telemetry_picker.search_placeholder'), { target: { value } });

describe('TelemetryWidgetPicker', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.post.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists nodes newest first and searches long name, short name and node ID', () => {
    renderPicker();
    const titles = () => screen.getAllByRole('button').map((b) => b.textContent ?? '');
    expect(titles()[0]).toContain('Hilltop Relay');
    expect(screen.getByText('CC')).toBeTruthy(); // null long name falls back to the short name

    search('garden');
    expect(screen.queryByText('Hilltop Relay')).toBeNull();
    expect(screen.getByText('Garden Sensor')).toBeTruthy();

    search('hill');
    expect(screen.getByText('Hilltop Relay')).toBeTruthy();

    search('bbbb0002');
    expect(screen.getByText('Garden Sensor')).toBeTruthy();
    expect(screen.queryByText('Hilltop Relay')).toBeNull();

    search('zzz');
    expect(screen.getByText('dashboard.telemetry_picker.no_nodes')).toBeTruthy();
  });

  it('keeps the star-from-node-detail help reachable', () => {
    const { onShowHelp } = renderPicker();
    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.help_link/));
    expect(onShowHelp).toHaveBeenCalled();
  });

  it('lists the stored metrics for the node and picking one adds the widget', async () => {
    api.get.mockResolvedValue(rows('voltage', 'batteryLevel', 'latitude', 'voltage'));
    const { onAdd, onDone } = renderPicker({ favorites: [{ nodeId: '!aaaa0001', telemetryType: 'voltage' }] });
    fireEvent.click(screen.getByText('Hilltop Relay'));

    await screen.findByText('Battery Level');
    expect(api.get).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/telemetry\/!aaaa0001\?hours=168&sourceId=src-1$/));
    // Position rows never get a chart, so they are not offered.
    expect(screen.queryByText(/latitude/i)).toBeNull();
    // Already starred: marked, not re-added.
    expect(screen.getByText('dashboard.telemetry_picker.already_added')).toBeTruthy();

    fireEvent.click(screen.getByText('Battery Level'));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('!aaaa0001', 'batteryLevel'));
    expect(onDone).toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('no telemetry: asks for confirmation before sending anything; Cancel sends nothing', async () => {
    api.get.mockResolvedValue([]);
    renderPicker();
    fireEvent.click(screen.getByText('Garden Sensor'));
    await screen.findByText('dashboard.telemetry_picker.no_telemetry');

    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.query_button/));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(screen.getByText('dashboard.telemetry_picker.confirm_meshtastic')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('dashboard.telemetry_picker.cancel'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('Meshtastic: one request, then the reply shows up while it watches', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.get.mockResolvedValueOnce([]);
    api.post.mockResolvedValue({ success: true });
    renderPicker();
    fireEvent.click(screen.getByText('Garden Sensor'));
    await screen.findByText('dashboard.telemetry_picker.no_telemetry');
    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.query_button/));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'environment' } });
    fireEvent.click(screen.getByText('dashboard.telemetry_picker.confirm_send'));

    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith('/api/telemetry/request', {
      destination: 0xbbbb0002, telemetryType: 'environment', sourceId: 'src-1',
    });
    expect(screen.getByRole('status').textContent).toContain('dashboard.telemetry_picker.waiting');

    api.get.mockResolvedValueOnce([]).mockResolvedValue(rows('temperature'));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    await screen.findByText('Temperature');
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('Meshtastic: no reply in 60 s shows the no-data branch, never retries, and Track anyway adds the widget', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.get.mockResolvedValue([]);
    api.post.mockResolvedValue({ success: true });
    const { onAdd, onDone } = renderPicker();
    fireEvent.click(screen.getByText('Garden Sensor'));
    await screen.findByText('dashboard.telemetry_picker.no_telemetry');
    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.query_button/));
    fireEvent.click(screen.getByText('dashboard.telemetry_picker.confirm_send'));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 13; i++) {
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    }
    await screen.findByText('dashboard.telemetry_picker.no_reply');
    expect(api.post).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText('dashboard.telemetry_picker.track_anyway'));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith('!bbbb0002', 'batteryLevel'));
    expect(onDone).toHaveBeenCalled();
  });

  it('MeshCore: one blocking cascade call; nothing back offers Track anyway or Cancel', async () => {
    api.get.mockResolvedValue([]);
    api.post.mockResolvedValue({ success: true, data: { written: 0, attempts: [] } });
    const { onAdd, onDone } = renderPicker({ nodes: meshcoreNodes, dataSource: meshcoreDashboardSource });
    fireEvent.click(screen.getByText('Ridge Repeater'));
    await screen.findByText('dashboard.telemetry_picker.no_telemetry');
    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.query_button/));
    expect(screen.getByText('dashboard.telemetry_picker.confirm_meshcore')).toBeTruthy();
    // MeshCore has no telemetry-kind choice.
    expect(screen.queryByText('dashboard.telemetry_picker.kind_label')).toBeNull();
    fireEvent.click(screen.getByText('dashboard.telemetry_picker.confirm_send'));

    await screen.findByText('dashboard.telemetry_picker.no_reply');
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post).toHaveBeenCalledWith(`/api/sources/src-1/meshcore/nodes/${MC_KEY}/telemetry/query`, {});

    const cancels = screen.getAllByText('dashboard.telemetry_picker.cancel');
    fireEvent.click(cancels[cancels.length - 1]);
    expect(onDone).toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('MeshCore: a reply lists the new metrics', async () => {
    api.get.mockResolvedValueOnce([]).mockResolvedValue(rows('mc_status_battery_volts'));
    api.post.mockResolvedValue({ success: true, data: { written: 16 } });
    renderPicker({ nodes: meshcoreNodes, dataSource: meshcoreDashboardSource });
    fireEvent.click(screen.getByText('Ridge Repeater'));
    await screen.findByText('dashboard.telemetry_picker.no_telemetry');
    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.query_button/));
    fireEvent.click(screen.getByText('dashboard.telemetry_picker.confirm_send'));
    await waitFor(() => expect(screen.queryByText('dashboard.telemetry_picker.no_telemetry')).toBeNull());
    await waitFor(() => expect(screen.getAllByRole('button').some((b) => /battery/i.test(b.textContent ?? ''))).toBe(true));
  });

  it('a failed request says so and still offers Track anyway', async () => {
    api.get.mockResolvedValue([]);
    api.post.mockRejectedValue(new Error('Too many device operations, please slow down'));
    renderPicker();
    fireEvent.click(screen.getByText('Garden Sensor'));
    await screen.findByText('dashboard.telemetry_picker.no_telemetry');
    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.query_button/));
    fireEvent.click(screen.getByText('dashboard.telemetry_picker.confirm_send'));
    await screen.findByText('dashboard.telemetry_picker.query_failed');
    expect(screen.getByText('dashboard.telemetry_picker.track_anyway')).toBeTruthy();
  });
});

describe('AddWidgetModal with the telemetry picker', () => {
  it('"More..." opens the picker; the help is a link from there and Back returns to it', () => {
    render(
      <AddWidgetModal
        isOpen
        onClose={vi.fn()}
        onAddWidget={vi.fn()}
        telemetryPicker={{ nodes: meshtasticNodes, dataSource: meshtasticDashboardSource, favorites: [], onAdd: vi.fn() }}
      />,
    );
    fireEvent.click(screen.getByText('dashboard.widget.more.title'));
    expect(screen.getByText('dashboard.telemetry_picker.title')).toBeTruthy();
    fireEvent.click(screen.getByText(/dashboard.telemetry_picker.help_link/));
    expect(screen.getByText('dashboard.telemetry_help.step4')).toBeTruthy();
    fireEvent.click(screen.getByText('dashboard.telemetry_help.back'));
    expect(screen.getByText('dashboard.telemetry_picker.title')).toBeTruthy();
  });

  it('without a picker "More..." still shows the help', () => {
    render(<AddWidgetModal isOpen onClose={vi.fn()} onAddWidget={vi.fn()} />);
    fireEvent.click(screen.getByText('dashboard.widget.more.title'));
    expect(screen.getByText('dashboard.telemetry_help.step4')).toBeTruthy();
  });
});
