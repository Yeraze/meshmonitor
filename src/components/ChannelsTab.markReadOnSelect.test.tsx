/**
 * @vitest-environment jsdom
 *
 * #6365: a click on a channel (list button or mobile dropdown) marks it read through
 * useMessagingView's markChannelReadOnSelect, which posts only when the selection effect
 * will not, so one click is one mark-read POST. The handler no longer posts on its own.
 */
import React from 'react';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import ChannelsTab from './ChannelsTab';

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
  const t = (key: string, opts?: Record<string, unknown>) =>
    (opts && typeof opts === 'object' && 'defaultValue' in opts
      ? (opts.defaultValue as string)
      : undefined) ?? key;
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

type ChannelsTabProps = React.ComponentProps<typeof ChannelsTab>;

function makeProps(overrides: Partial<ChannelsTabProps> = {}): ChannelsTabProps {
  const noop = () => {};
  const asyncNoop = async () => {};
  return {
    channels: [
      { id: 0, name: 'Primary', psk: '', uplinkEnabled: true, downlinkEnabled: true },
      { id: 2, name: 'gauntlet', psk: '', uplinkEnabled: false, downlinkEnabled: false },
    ],
    channelDatabaseEntries: [],
    channelMessages: {},
    messages: [],
    currentNodeId: '!cccccccc',
    sourceId: 'src1',
    connectionStatus: 'connected',
    selectedChannel: 0,
    setSelectedChannel: vi.fn(),
    selectedChannelRef: { current: 0 },
    showMqttMessages: true,
    setShowMqttMessages: noop,
    replyingTo: null,
    setReplyingTo: noop,
    unreadCounts: { 2: 3 },
    setUnreadCounts: vi.fn(),
    markMessagesAsRead: vi.fn(asyncNoop),
    markChannelReadOnSelect: vi.fn(),
    channelInfoModal: null,
    setChannelInfoModal: noop,
    showPsk: false,
    setShowPsk: noop,
    timeFormat: '24' as const,
    dateFormat: 'MM/DD/YYYY' as const,
    hasPermission: () => true,
    handleSendMessage: asyncNoop,
    handleResendMessage: asyncNoop,
    handleDeleteMessage: asyncNoop,
    handleSendTapback: noop,
    handlePurgeChannelMessages: asyncNoop,
    handleSenderClick: noop,
    onSendBell: asyncNoop,
    onSendPosition: asyncNoop,
    shouldShowData: () => true,
    getNodeName: (id: string) => id,
    getNodeShortName: (id: string) => id,
    isMqttBridgeMessage: () => false,
    setEmojiPickerMessage: noop,
    channelMessagesContainerRef: { current: null },
    ...overrides,
  } as unknown as ChannelsTabProps;
}

describe('ChannelsTab channel click mark-read (#6365)', () => {
  it('a channel button click selects it and marks it read once, through markChannelReadOnSelect', () => {
    const props = makeProps();
    const { container } = render(<ChannelsTab {...props} />);
    const button = Array.from(container.querySelectorAll('button.channel-button'))
      .find((b) => b.textContent?.includes('gauntlet')) as HTMLButtonElement;
    fireEvent.click(button);
    expect(props.setSelectedChannel).toHaveBeenCalledWith(2);
    expect(props.markChannelReadOnSelect).toHaveBeenCalledTimes(1);
    expect(props.markChannelReadOnSelect).toHaveBeenCalledWith(2);
    expect(props.markMessagesAsRead).not.toHaveBeenCalled();
    expect(props.setUnreadCounts).toHaveBeenCalled();
  });

  it('a dropdown change selects the channel and marks it read once, through markChannelReadOnSelect', () => {
    const props = makeProps();
    const { container } = render(<ChannelsTab {...props} />);
    const select = container.querySelector('select.channel-dropdown-select') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '2' } });
    expect(props.setSelectedChannel).toHaveBeenCalledWith(2);
    expect(props.markChannelReadOnSelect).toHaveBeenCalledTimes(1);
    expect(props.markChannelReadOnSelect).toHaveBeenCalledWith(2);
    expect(props.markMessagesAsRead).not.toHaveBeenCalled();
  });
});
