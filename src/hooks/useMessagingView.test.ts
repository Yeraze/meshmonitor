/**
 * Tests for useMessagingView — the messaging state machinery hook extracted
 * from App.tsx (#3962 5.4 PR7): optimistic pendingMessages merge, channel/
 * direct pagination, and the poll-payload merge (applyPollMessages).
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { MeshMessage } from '../types/message';
import type { PollData } from './usePoll';

const mockUseSource = vi.fn();
const mockUseData = vi.fn();
const mockUseMessaging = vi.fn();
const mockUseUI = vi.fn();
const mockUseSettings = vi.fn();
const mockUseNotificationMuteSettings = vi.fn();
const mockUseToast = vi.fn();
const mockUseAuth = vi.fn();

vi.mock('../contexts/SourceContext', () => ({ useSource: () => mockUseSource() }));
vi.mock('../contexts/DataContext', () => ({ useData: () => mockUseData() }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => mockUseAuth() }));
vi.mock('../contexts/MessagingContext', () => ({ useMessaging: () => mockUseMessaging() }));
vi.mock('../contexts/UIContext', () => ({ useUI: () => mockUseUI() }));
vi.mock('../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => mockUseSettings(),
  useNotificationMuteSettings: () => mockUseNotificationMuteSettings(),
  useOptionalMuteSettings: () => ({
    ...mockUseNotificationMuteSettings(),
    enableAudioNotifications: mockUseSettings().enableAudioNotifications,
  }),
}));
vi.mock('../components/ToastContainer', () => ({ useToast: () => mockUseToast() }));
vi.mock('../utils/notificationSounds', () => ({
  playSound: vi.fn(),
  playChannelSound: vi.fn(),
  DEFAULT_SOUND_ID: 'default',
}));

const mockGetChannelMessages = vi.fn();
const mockGetDirectMessages = vi.fn();
vi.mock('../services/api', () => ({
  default: {
    getChannelMessages: (...args: unknown[]) => mockGetChannelMessages(...args),
    getDirectMessages: (...args: unknown[]) => mockGetDirectMessages(...args),
  },
}));

import { useMessagingView } from './useMessagingView';

function makeMessage(overrides: Partial<MeshMessage> = {}): MeshMessage {
  return {
    id: '1',
    from: '!aaaaaaaa',
    to: '^all',
    fromNodeId: '!aaaaaaaa',
    toNodeId: '^all',
    channel: 0,
    text: 'hello',
    timestamp: new Date(),
    portnum: 1,
    ...overrides,
  } as MeshMessage;
}

describe('useMessagingView', () => {
  let setSelectedChannel: ReturnType<typeof vi.fn>;
  let setIsChannelScrolledToBottom: ReturnType<typeof vi.fn>;
  let setIsDMScrolledToBottom: ReturnType<typeof vi.fn>;
  let markMessagesAsRead: ReturnType<typeof vi.fn>;
  let setPendingMessages: ReturnType<typeof vi.fn>;
  let setUnreadCounts: ReturnType<typeof vi.fn>;
  let showToast: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();

    setSelectedChannel = vi.fn();
    setIsChannelScrolledToBottom = vi.fn();
    setIsDMScrolledToBottom = vi.fn();
    markMessagesAsRead = vi.fn().mockResolvedValue(undefined);
    setPendingMessages = vi.fn();
    setUnreadCounts = vi.fn();
    showToast = vi.fn();

    mockUseSource.mockReturnValue({ sourceId: 'src-1', sourceName: 'Test', sourceType: 'meshtastic_tcp' });
    mockUseData.mockReturnValue({ currentNodeId: '!aaaaaaaa', connectionStatus: 'connected' });
    mockUseAuth.mockReturnValue({ authStatus: { authenticated: true }, hasPermission: () => true, hasChannelDbPermission: () => true });
    mockUseMessaging.mockReturnValue({
      selectedChannel: 0,
      selectedDMNode: '',
      setSelectedChannel,
      setIsChannelScrolledToBottom,
      setIsDMScrolledToBottom,
      markMessagesAsRead,
      setPendingMessages,
      setUnreadCounts,
      unreadCountsData: { channels: {}, directMessages: {} },
    });
    mockUseUI.mockReturnValue({ activeTab: 'channels' });
    mockUseSettings.mockReturnValue({ enableAudioNotifications: false });
    mockUseNotificationMuteSettings.mockReturnValue({
      isChannelMuted: () => false,
      isDMMuted: () => false,
    });
    mockUseToast.mockReturnValue({ showToast });
  });

  describe('DM mark-read', () => {
    const dmRow = (id: string, ageMs: number) =>
      makeMessage({ id, from: '!bbbbbbbb', to: '!aaaaaaaa', fromNodeId: '!bbbbbbbb', toNodeId: '!aaaaaaaa', channel: -1,
        timestamp: new Date(Date.now() - ageMs) });

    it('loading older DM rows does not post again; a newer DM does', () => {
      mockUseUI.mockReturnValue({ activeTab: 'messages' });
      mockUseMessaging.mockReturnValue({ ...mockUseMessaging(), selectedDMNode: '!bbbbbbbb' });
      const { result } = renderHook(() => useMessagingView());
      act(() => result.current.setMessages([dmRow('now', 60_000)]));
      const before = markMessagesAsRead.mock.calls.length;
      // "Load older" prepends earlier rows of the same conversation.
      act(() => result.current.setMessages((prev) => [dmRow('old1', 3_600_000), dmRow('old2', 7_200_000), ...prev]));
      expect(markMessagesAsRead.mock.calls.length).toBe(before);
      // A new message still marks the conversation read (#2316).
      act(() => result.current.setMessages((prev) => [...prev, dmRow('newer', 1_000)]));
      expect(markMessagesAsRead.mock.calls.length).toBe(before + 1);
      expect(markMessagesAsRead).toHaveBeenLastCalledWith(undefined, undefined, '!bbbbbbbb');
    });

    // Yeraze/meshmonitor#6798 review and known bugs: the key is the newest INCOMING DM row.
    const ownRow = (id: string, ageMs: number) =>
      makeMessage({ id, from: '!aaaaaaaa', to: '!bbbbbbbb', fromNodeId: '!aaaaaaaa', toNodeId: '!bbbbbbbb', channel: -1,
        timestamp: new Date(Date.now() - ageMs) });
    const openDm = () => {
      mockUseUI.mockReturnValue({ activeTab: 'messages' });
      mockUseMessaging.mockReturnValue({ ...mockUseMessaging(), selectedDMNode: '!bbbbbbbb' });
      return renderHook(() => useMessagingView());
    };

    it('an optimistic DM replaced by its server row posts no extra mark-read', () => {
      const { result } = openDm();
      act(() => result.current.setMessages([dmRow('in1', 60_000)]));
      const before = markMessagesAsRead.mock.calls.length;
      act(() => result.current.setMessages((prev) => [...prev, { ...ownRow('temp_dm_1', 0), isLocalMessage: true }]));
      act(() => result.current.setMessages((prev) => [...prev.filter((m) => m.id !== 'temp_dm_1'), ownRow('42', 0)]));
      expect(markMessagesAsRead.mock.calls.length).toBe(before);
    });

    it('an incoming DM older than a future-dated optimistic row still posts', () => {
      const { result } = openDm();
      act(() => result.current.setMessages([dmRow('in1', 120_000), { ...ownRow('temp_dm_1', -60_000), isLocalMessage: true }]));
      const before = markMessagesAsRead.mock.calls.length;
      act(() => result.current.setMessages((prev) => [...prev, dmRow('in2', 0)]));
      expect(markMessagesAsRead.mock.calls.length).toBe(before + 1);
    });

    it("a channel broadcast from the peer doesn't post", () => {
      const { result } = openDm();
      act(() => result.current.setMessages([dmRow('in1', 60_000)]));
      const before = markMessagesAsRead.mock.calls.length;
      act(() => result.current.setMessages((prev) => [...prev,
        makeMessage({ id: 'bc', from: '!bbbbbbbb', fromNodeId: '!bbbbbbbb', toNodeId: '^all', channel: 0 })]));
      expect(markMessagesAsRead.mock.calls.length).toBe(before);
    });

    it('opening a DM with only outgoing rows posts once', () => {
      const { result } = openDm();
      act(() => result.current.setMessages([ownRow('o1', 60_000)]));
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      expect(markMessagesAsRead).toHaveBeenLastCalledWith(undefined, undefined, '!bbbbbbbb');
    });

    it("rows that arrive through the auto-load don't post again", async () => {
      vi.useFakeTimers();
      try {
        mockGetDirectMessages.mockResolvedValue({ messages: [dmRow('older', 3_600_000)], hasMore: false });
        const { result } = openDm();
        expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
        // An empty conversation: the container has no scrollbar, so the hook loads older rows.
        result.current.dmMessagesContainerRef.current = document.createElement('div');
        act(() => result.current.setMessages([]));
        await act(async () => { await vi.advanceTimersByTimeAsync(250); });
        expect(mockGetDirectMessages).toHaveBeenCalled();
        expect(result.current.messages.map((m) => m.id)).toContain('older');
        expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('channel mark-read', () => {
    const chRow = (id: string, ageMs: number, from = '!bbbbbbbb') =>
      makeMessage({ id, from, fromNodeId: from, toNodeId: '^all', channel: 0, timestamp: new Date(Date.now() - ageMs) });

    it("loading older channel messages doesn't post again; a new incoming one does", () => {
      const { result } = renderHook(() => useMessagingView());
      act(() => result.current.setChannelMessages({ 0: [chRow('now', 60_000)] }));
      const before = markMessagesAsRead.mock.calls.length;
      act(() => result.current.setChannelMessages((prev) => ({ 0: [chRow('old1', 3_600_000), ...(prev[0] ?? [])] })));
      expect(markMessagesAsRead.mock.calls.length).toBe(before);
      act(() => result.current.setChannelMessages((prev) => ({ 0: [...(prev[0] ?? []), chRow('newer', 1_000)] })));
      expect(markMessagesAsRead.mock.calls.length).toBe(before + 1);
      expect(markMessagesAsRead).toHaveBeenLastCalledWith(undefined, 0);
    });

    it("an own channel send doesn't post", () => {
      const { result } = renderHook(() => useMessagingView());
      act(() => result.current.setChannelMessages({ 0: [chRow('now', 60_000)] }));
      const before = markMessagesAsRead.mock.calls.length;
      act(() => result.current.setChannelMessages((prev) => ({ 0: [...(prev[0] ?? []), { ...chRow('temp_1', 0, '!aaaaaaaa'), isLocalMessage: true }] })));
      expect(markMessagesAsRead.mock.calls.length).toBe(before);
    });
  });

  describe('mark-read gate', () => {
    const openChannel = (channel: number) => {
      mockUseMessaging.mockReturnValue({ ...mockUseMessaging(), selectedChannel: channel });
      return renderHook(() => useMessagingView());
    };
    const openDm = () => {
      mockUseUI.mockReturnValue({ activeTab: 'messages' });
      mockUseMessaging.mockReturnValue({ ...mockUseMessaging(), selectedDMNode: '!bbbbbbbb' });
      return renderHook(() => useMessagingView());
    };

    it('a signed-in viewer who can read the channel posts once', () => {
      openChannel(0);
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      expect(markMessagesAsRead).toHaveBeenCalledWith(undefined, 0);
    });

    it('a guest posts nothing for a channel or a DM', () => {
      mockUseAuth.mockReturnValue({ authStatus: { authenticated: false }, hasPermission: () => true, hasChannelDbPermission: () => true });
      openChannel(0);
      openDm();
      expect(markMessagesAsRead).not.toHaveBeenCalled();
    });

    it('a channel the viewer cannot read posts nothing', () => {
      const hasPermission = vi.fn((resource: string) => resource !== 'channel_1');
      mockUseAuth.mockReturnValue({ authStatus: { authenticated: true }, hasPermission, hasChannelDbPermission: () => false });
      openChannel(1);
      expect(markMessagesAsRead).not.toHaveBeenCalled();
    });

    // Both layouts select a Channel Database channel only from the entries the server sent this
    // viewer; hasChannelDbPermission holds admin-only data, so a non-admin's grant never shows there.
    it('a selected Channel Database channel posts once for a signed-in non-admin', () => {
      mockUseAuth.mockReturnValue({ authStatus: { authenticated: true }, hasPermission: () => false, hasChannelDbPermission: () => false });
      openChannel(102);
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      expect(markMessagesAsRead).toHaveBeenCalledWith(undefined, 102);
    });

    it('a DM without messages:read, or on a disconnected device, posts nothing', () => {
      mockUseAuth.mockReturnValue({ authStatus: { authenticated: true }, hasPermission: (r: string) => r !== 'messages', hasChannelDbPermission: () => true });
      openDm();
      mockUseAuth.mockReturnValue({ authStatus: { authenticated: true }, hasPermission: () => true, hasChannelDbPermission: () => true });
      mockUseData.mockReturnValue({ currentNodeId: '!aaaaaaaa', connectionStatus: 'disconnected' });
      openDm();
      expect(markMessagesAsRead).not.toHaveBeenCalled();
    });
  });

  // One click in Classic's channel list or dropdown is exactly one mark-read POST. The click calls
  // markChannelReadOnSelect with the pre-click selection, then the new selection commits.
  describe('channel click mark-read', () => {
    const base = () => mockUseMessaging();
    const setup = (selected = 0) => {
      mockUseMessaging.mockReturnValue({ ...base(), selectedChannel: selected });
      return renderHook(() => useMessagingView());
    };
    const click = (
      hook: ReturnType<typeof setup>,
      channelId: number,
    ) => {
      act(() => {
        hook.result.current.markChannelReadOnSelect(channelId);
        mockUseMessaging.mockReturnValue({ ...base(), selectedChannel: channelId });
      });
      hook.rerender();
    };

    it('a click on a different readable channel posts once', () => {
      const hook = setup(0);
      markMessagesAsRead.mockClear();
      click(hook, 2);
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      expect(markMessagesAsRead).toHaveBeenCalledWith(undefined, 2);
    });

    it('a click on the open channel posts once', () => {
      const hook = setup(2);
      markMessagesAsRead.mockClear();
      click(hook, 2);
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      expect(markMessagesAsRead).toHaveBeenCalledWith(undefined, 2);
    });

    it("a click on a bridge-mirror channel without channel_N:read posts once (the effect can't)", () => {
      mockUseAuth.mockReturnValue({ authStatus: { authenticated: true }, hasPermission: (r: string) => r !== 'channel_9', hasChannelDbPermission: () => false });
      const hook = setup(0);
      markMessagesAsRead.mockClear();
      click(hook, 9);
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      expect(markMessagesAsRead).toHaveBeenCalledWith(undefined, 9);
    });

    it('a click on a different Channel Database channel posts once', () => {
      const hook = setup(0);
      markMessagesAsRead.mockClear();
      click(hook, 103);
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      expect(markMessagesAsRead).toHaveBeenCalledWith(undefined, 103);
    });

    it("a guest's click still posts once, as before", () => {
      mockUseAuth.mockReturnValue({ authStatus: { authenticated: false }, hasPermission: () => true, hasChannelDbPermission: () => true });
      const hook = setup(0);
      expect(markMessagesAsRead).not.toHaveBeenCalled();
      click(hook, 2);
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
    });
  });

  // Classic also reports node-offline, user-disconnected, configuring, connecting and rebooting; the
  // server has no local node in those states and refuses the DM mark-read.
  describe('DM mark-read and the connection', () => {
    const openDmWith = (status: string) => {
      mockUseUI.mockReturnValue({ activeTab: 'messages' });
      mockUseMessaging.mockReturnValue({ ...mockUseMessaging(), selectedDMNode: '!bbbbbbbb' });
      mockUseData.mockReturnValue({ currentNodeId: '!aaaaaaaa', connectionStatus: status });
      return renderHook(() => useMessagingView());
    };

    it.each(['node-offline', 'user-disconnected', 'configuring', 'connecting', 'rebooting'])(
      "posts nothing while '%s', then once when the node is connected",
      (status) => {
        const { rerender } = openDmWith(status);
        expect(markMessagesAsRead).not.toHaveBeenCalled();
        mockUseData.mockReturnValue({ currentNodeId: '!aaaaaaaa', connectionStatus: 'connected' });
        rerender();
        expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
        expect(markMessagesAsRead).toHaveBeenCalledWith(undefined, undefined, '!bbbbbbbb');
      },
    );

    it('posts again when the Workspace link comes back', () => {
      const { rerender } = openDmWith('connected');
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      mockUseData.mockReturnValue({ currentNodeId: '!aaaaaaaa', connectionStatus: 'disconnected' });
      rerender();
      expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
      mockUseData.mockReturnValue({ currentNodeId: '!aaaaaaaa', connectionStatus: 'connected' });
      rerender();
      expect(markMessagesAsRead).toHaveBeenCalledTimes(2);
    });
  });

  // A row the client first got through a "load older" page, then the poll also returns, is live.
  describe('a newest row that came in through a page', () => {
    it('a DM that arrived through the page posts once the poll returns it', async () => {
      vi.useFakeTimers();
      try {
        const x = makeMessage({ id: 'x', from: '!bbbbbbbb', to: '!aaaaaaaa', fromNodeId: '!bbbbbbbb', toNodeId: '!aaaaaaaa',
          channel: -1, timestamp: new Date(Date.now() - 1_000) });
        mockGetDirectMessages.mockResolvedValue({ messages: [x], hasMore: false });
        mockUseUI.mockReturnValue({ activeTab: 'messages' });
        mockUseMessaging.mockReturnValue({ ...mockUseMessaging(), selectedDMNode: '!bbbbbbbb' });
        const { result } = renderHook(() => useMessagingView());
        expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
        result.current.dmMessagesContainerRef.current = document.createElement('div');
        act(() => result.current.setMessages([]));
        await act(async () => { await vi.advanceTimersByTimeAsync(250); });
        expect(result.current.messages.map((m) => m.id)).toContain('x');
        expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
        act(() => result.current.applyPollMessages({ messages: [x] } as unknown as PollData, '!aaaaaaaa', 0));
        expect(markMessagesAsRead).toHaveBeenCalledTimes(2);
        expect(markMessagesAsRead).toHaveBeenLastCalledWith(undefined, undefined, '!bbbbbbbb');
      } finally {
        vi.useRealTimers();
      }
    });

    it('a channel row that arrived through the page posts once the poll returns it', async () => {
      vi.useFakeTimers();
      try {
        const x = makeMessage({ id: 'cx', from: '!bbbbbbbb', fromNodeId: '!bbbbbbbb', channel: 0, timestamp: new Date(Date.now() - 1_000) });
        mockGetChannelMessages.mockResolvedValue({ messages: [x], hasMore: false });
        const { result } = renderHook(() => useMessagingView());
        expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
        // An empty channel: the container has no scrollbar, so the hook loads a page.
        result.current.channelMessagesContainerRef.current = document.createElement('div');
        await act(async () => { await vi.advanceTimersByTimeAsync(250); });
        expect(result.current.channelMessages[0]?.map((m) => m.id)).toContain('cx');
        expect(markMessagesAsRead).toHaveBeenCalledTimes(1);
        act(() => result.current.applyPollMessages({ messages: [x] } as unknown as PollData, '!aaaaaaaa', 0));
        expect(markMessagesAsRead).toHaveBeenCalledTimes(2);
        expect(markMessagesAsRead).toHaveBeenLastCalledWith(undefined, 0);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('initial state', () => {
    it('starts with empty messages/channelMessages', () => {
      const { result } = renderHook(() => useMessagingView());
      expect(result.current.messages).toEqual([]);
      expect(result.current.channelMessages).toEqual({});
    });

    it('exposes stable container refs and a pendingMessagesRef', () => {
      const { result } = renderHook(() => useMessagingView());
      expect(result.current.channelMessagesContainerRef.current).toBeNull();
      expect(result.current.dmMessagesContainerRef.current).toBeNull();
      expect(result.current.pendingMessagesRef.current).toBeInstanceOf(Map);
      expect(result.current.pendingMessagesRef.current.size).toBe(0);
    });
  });

  describe('applyPollMessages — optimistic-send reconcile', () => {
    it('drops a matched pending (temp_) message and keeps only the server row — no duplicate', () => {
      const { result } = renderHook(() => useMessagingView());

      const now = new Date();
      const pending: MeshMessage = makeMessage({
        id: 'temp_1',
        text: 'hi there',
        from: '!aaaaaaaa',
        fromNodeId: '!aaaaaaaa',
        channel: 0,
        timestamp: now,
      });

      // Seed the pending optimistic message the way handleSendMessage does.
      act(() => {
        result.current.pendingMessagesRef.current = new Map([[pending.id, pending]]);
        result.current.setMessages([pending]);
      });

      const serverRow = makeMessage({
        id: 'server-1',
        text: 'hi there',
        from: '!aaaaaaaa',
        fromNodeId: '!aaaaaaaa',
        channel: 0,
        timestamp: now,
      });

      const pollData: PollData = {
        messages: [serverRow as unknown as Record<string, unknown>],
      } as unknown as PollData;

      act(() => {
        result.current.applyPollMessages(pollData, '!aaaaaaaa', 0);
      });

      // The temp row is gone, the server row is present exactly once.
      const ids = result.current.messages.map(m => m.id);
      expect(ids).toContain('server-1');
      expect(ids).not.toContain('temp_1');
      expect(ids.filter(id => id === 'server-1')).toHaveLength(1);

      // The pending map was reconciled too.
      expect(setPendingMessages).toHaveBeenCalled();
    });

    it('preserves an older message not present in the poll response (pagination survives a poll)', () => {
      const { result } = renderHook(() => useMessagingView());

      const older = makeMessage({ id: 'older-1', text: 'old message' });
      act(() => {
        result.current.setMessages([older]);
      });

      const pollData: PollData = {
        messages: [makeMessage({ id: 'new-1', text: 'new message' }) as unknown as Record<string, unknown>],
      } as unknown as PollData;

      act(() => {
        result.current.applyPollMessages(pollData, '!aaaaaaaa', 0);
      });

      const ids = result.current.messages.map(m => m.id);
      expect(ids).toContain('older-1');
      expect(ids).toContain('new-1');
    });

    it('never reconstructs a message id — ids pass through unchanged', () => {
      const { result } = renderHook(() => useMessagingView());

      const rowId = 'src-1_2882400001_123456789';
      const pollData: PollData = {
        messages: [makeMessage({ id: rowId }) as unknown as Record<string, unknown>],
      } as unknown as PollData;

      act(() => {
        result.current.applyPollMessages(pollData, '!aaaaaaaa', 0);
      });

      expect(result.current.messages.map(m => m.id)).toEqual([rowId]);
    });

    it('zeroes the unread count for the currently-open channel', () => {
      mockUseMessaging.mockReturnValue({
        selectedChannel: 5,
        selectedDMNode: '',
        setSelectedChannel,
        setIsChannelScrolledToBottom,
        setIsDMScrolledToBottom,
        markMessagesAsRead,
        setPendingMessages,
        setUnreadCounts,
        unreadCountsData: { channels: { 5: 3, 6: 2 }, directMessages: {} },
      });

      const { result } = renderHook(() => useMessagingView());

      const pollData: PollData = {
        messages: [makeMessage({ id: 'm1', channel: 5 }) as unknown as Record<string, unknown>],
      } as unknown as PollData;

      act(() => {
        result.current.applyPollMessages(pollData, '!aaaaaaaa', 5);
      });

      expect(setUnreadCounts).toHaveBeenCalledWith({ 5: 0, 6: 2 });
    });

    it('groups channel messages by channel and excludes DM (channel -1) rows', () => {
      const { result } = renderHook(() => useMessagingView());

      const pollData: PollData = {
        messages: [
          makeMessage({ id: 'c1', channel: 1 }) as unknown as Record<string, unknown>,
          makeMessage({ id: 'dm1', channel: -1 }) as unknown as Record<string, unknown>,
        ],
      } as unknown as PollData;

      act(() => {
        result.current.applyPollMessages(pollData, '!aaaaaaaa', -1);
      });

      expect(result.current.channelMessages[1]?.map(m => m.id)).toEqual(['c1']);
      expect(result.current.channelMessages[-1]).toBeUndefined();
    });
  });

  describe('pagination — auto-load-if-no-scrollbar path', () => {
    // loadMoreChannelMessages/loadMoreDirectMessages are hook-internal (App
    // never called them directly either — only the scroll handler and this
    // "no scrollbar" effect did), so exercise them the same way: populate a
    // fake (scrollbar-less) container and let the gated effect fire.
    function fakeContainer(overrides: Partial<HTMLDivElement> = {}) {
      return {
        scrollHeight: 100,
        clientHeight: 500, // no scrollbar: scrollHeight <= clientHeight
        scrollTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        ...overrides,
      } as unknown as HTMLDivElement;
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('loadMoreChannelMessages prepends older messages and records hasMore', async () => {
      mockGetChannelMessages.mockResolvedValue({
        messages: [makeMessage({ id: 'old-1', text: 'older', timestamp: new Date(0) })],
        hasMore: true,
      });

      const { result, rerender } = renderHook(() => useMessagingView());

      act(() => {
        result.current.setChannelMessages({ 0: [makeMessage({ id: 'newer-1' })] });
        result.current.channelMessagesContainerRef.current = fakeContainer();
      });

      // Force the "auto-load if no scrollbar" effect (deps include
      // selectedChannel) to re-run now that the container ref is populated.
      mockUseMessaging.mockReturnValue({
        selectedChannel: 0,
        selectedDMNode: '',
        setSelectedChannel,
        setIsChannelScrolledToBottom,
        setIsDMScrolledToBottom,
        markMessagesAsRead,
        setPendingMessages,
        setUnreadCounts,
        unreadCountsData: { channels: {}, directMessages: {} },
      });
      rerender();

      await act(async () => {
        vi.advanceTimersByTime(250);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mockGetChannelMessages).toHaveBeenCalledWith(0, 100, 1, 'src-1');
      const ids = result.current.channelMessages[0]?.map(m => m.id) ?? [];
      expect(ids).toEqual(['old-1', 'newer-1']);
    });
  });

  describe('regression: loading older messages must not force-scroll to bottom (#4476)', () => {
    // Bug: GATED EFFECT #1 scrolled the channel container to the bottom on
    // *any* channelMessages change, including loadMoreChannelMessages
    // prepending older history — so every scroll-up-to-load-more was
    // immediately yanked back down. The fix gates the forced scroll to fire
    // once per channel/tab entry, tracked via a ref that only resets on
    // selectedChannel/activeTab change.
    function fakeContainer(overrides: Partial<HTMLDivElement> = {}) {
      return {
        scrollHeight: 100,
        clientHeight: 500,
        scrollTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        ...overrides,
      } as unknown as HTMLDivElement;
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('does not reset scrollTop when older messages are prepended after the initial entry scroll', async () => {
      const { result } = renderHook(() => useMessagingView());

      const container = fakeContainer({ scrollHeight: 1000, scrollTop: 500 });

      act(() => {
        result.current.channelMessagesContainerRef.current = container;
        result.current.setChannelMessages({ 0: [makeMessage({ id: 'newer-1' })] });
      });

      // Let the entry-scroll effect run and consume the pending flag.
      await act(async () => {
        vi.advanceTimersByTime(250);
        await Promise.resolve();
      });

      // Simulate the user having scrolled up to read history.
      container.scrollTop = 200;

      // Now simulate loadMoreChannelMessages prepending an older page —
      // this changes channelMessages just like a real infinite-scroll load.
      act(() => {
        result.current.setChannelMessages({
          0: [makeMessage({ id: 'old-1', timestamp: new Date(0) }), makeMessage({ id: 'newer-1' })],
        });
      });

      await act(async () => {
        vi.advanceTimersByTime(250);
        await Promise.resolve();
      });

      // The bug forced scrollTop back to scrollHeight (1000) here; the fix
      // leaves the user's scroll position alone.
      expect(container.scrollTop).toBe(200);
    });

    it('still scrolls to bottom once when the channel/tab is (re-)entered', async () => {
      const { result, rerender } = renderHook(
        ({ activeTab }: { activeTab: string }) => {
          mockUseUI.mockReturnValue({ activeTab });
          return useMessagingView();
        },
        { initialProps: { activeTab: 'channels' } }
      );

      const container = fakeContainer({ scrollHeight: 1000, scrollTop: 0 });

      act(() => {
        result.current.channelMessagesContainerRef.current = container;
        result.current.setChannelMessages({ 0: [makeMessage({ id: 'newer-1' })] });
      });

      await act(async () => {
        vi.advanceTimersByTime(250);
        await Promise.resolve();
      });

      expect(container.scrollTop).toBe(1000);

      // Leave the channels tab and simulate the user having scrolled away,
      // then re-enter — the one-time scroll should re-arm.
      container.scrollTop = 0;
      rerender({ activeTab: 'messages' });
      rerender({ activeTab: 'channels' });

      await act(async () => {
        vi.advanceTimersByTime(250);
        await Promise.resolve();
      });

      expect(container.scrollTop).toBe(1000);
    });
  });
});
