/**
 * @vitest-environment jsdom
 *
 * #7025: in a radio source's Channels tab, a virtual channel the server says
 * only repeats a radio slot is not listed; any other carries "(Virtual)".
 */
import React from 'react';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import ChannelsTab from './ChannelsTab';

const source = vi.hoisted(() => ({ type: 'meshtastic_tcp' }));
vi.mock('../contexts/SourceContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSource: () => ({ sourceId: 'src1', sourceName: 'One', sourceType: source.type }),
}));
vi.mock('../hooks/useServerData', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useNodes: () => ({ nodes: [], isLoading: false, error: null }),
}));
vi.mock('../contexts/SettingsContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSettings: () => ({ distanceUnit: 'km' }),
  useNotificationMuteSettings: () => ({
    isChannelMuted: () => false,
    muteChannel: async () => {},
    unmuteChannel: async () => {},
  }),
}));
vi.mock('react-i18next', async (importOriginal) => {
  const { createReactI18nextMock } = await import('../test/mockI18n');
  const t = (key: string, fallback?: unknown) => (typeof fallback === 'string' ? fallback : key);
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useTranslation: createReactI18nextMock(t).useTranslation,
  };
});

beforeAll(() => {
  if (!('ResizeObserver' in globalThis)) {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

type Props = React.ComponentProps<typeof ChannelsTab>;
const noop = () => {};
const asyncNoop = async () => {};
const entry = (id: number, name: string) => ({ id, name, isEnabled: true });

function renderTab(overrides: Partial<Record<keyof Props, unknown>> = {}) {
  const setSelectedChannel = vi.fn();
  const props = {
    channels: [
      { id: 0, name: 'Primary', psk: '', role: 1 },
      { id: 1, name: 'Hikers', psk: '', role: 2 },
    ],
    channelDatabaseEntries: [entry(4, 'Hikers'), entry(5, 'Sailors')],
    channelMessages: { 104: [], 105: [] },
    messages: [{ id: 'a', channel: 104 }, { id: 'b', channel: 105 }],
    hiddenVirtualChannels: [104],
    currentNodeId: '!cccccccc', sourceId: 'src1', connectionStatus: 'connected',
    selectedChannel: 0, setSelectedChannel, selectedChannelRef: { current: 0 },
    showMqttMessages: true, setShowMqttMessages: noop, replyingTo: null, setReplyingTo: noop,
    unreadCounts: {}, setUnreadCounts: noop, markMessagesAsRead: noop,
    channelInfoModal: null, setChannelInfoModal: noop, showPsk: false, setShowPsk: noop,
    timeFormat: '24', dateFormat: 'MM/DD/YYYY', hasPermission: () => true,
    handleSendMessage: asyncNoop, handleResendMessage: asyncNoop, handleDeleteMessage: asyncNoop,
    handleSendTapback: noop, handlePurgeChannelMessages: asyncNoop, handleSenderClick: noop,
    onSendBell: asyncNoop, onSendPosition: asyncNoop, shouldShowData: () => true,
    getNodeName: (id: string) => id, getNodeShortName: (id: string) => id,
    isMqttBridgeMessage: () => false, setEmojiPickerMessage: noop,
    channelMessagesContainerRef: { current: null },
    ...overrides,
  } as unknown as Props;
  render(<ChannelsTab {...props} />);
  return { setSelectedChannel };
}
const options = () => screen.getAllByRole('option').map((o) => o.textContent ?? '').filter((s) => s.includes('#'));

describe('ChannelsTab duplicate virtual channels (#7025)', () => {
  it('leaves out the repeat and tags the virtual channel that stays, in both lists', () => {
    source.type = 'meshtastic_tcp';
    renderTab();
    expect(options().filter((o) => o.includes('Hikers'))).toHaveLength(1);
    expect(options().find((o) => o.includes('Sailors'))).toContain('Sailors (Virtual) #105');
    expect(screen.getAllByRole('button', { name: /Hikers/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Sailors.*\(Virtual\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Hikers.*\(Virtual\)/ })).toBeNull();
  });

  it('moves off an open channel that is no longer listed, to the slot of the same name', () => {
    source.type = 'meshtastic_tcp';
    const { setSelectedChannel } = renderTab({ selectedChannel: 104 });
    expect(setSelectedChannel).toHaveBeenCalledWith(1);
  });

  it('does not tag an MQTT source, whose channels are all virtual', () => {
    source.type = 'mqtt_broker';
    renderTab({ hiddenVirtualChannels: [] });
    expect(options().join()).not.toContain('(Virtual)');
  });
});
