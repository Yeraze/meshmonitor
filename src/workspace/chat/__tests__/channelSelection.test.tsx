/**
 * @vitest-environment jsdom
 *
 * The thread selects a channel only when /mark-read would take it, so
 * useMessagingView never marks a channel the viewer is not looking at or may
 * not mark (#6365):
 * - moving by link from a readable channel to one the viewer cannot read
 *   drops the old selection (the thread stays mounted per device);
 * - on an MQTT bridge every heard channel shows, but a Channel Database
 *   channel (100+) is marked only with its entry in the viewer's list.
 */
import { useCallback, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { goTo, renderSettings } from '../../settings/__tests__/renderSettings';
import { BRIDGE, bridgeFixtures } from '../../settings/__tests__/meshmonitorFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

// Records every channel selection; the setter stays stable, as in the app.
const selected: number[] = [];
vi.mock('../../../contexts/MessagingContext', async (orig) => {
  const mod = await orig<typeof import('../../../contexts/MessagingContext')>();
  return {
    ...mod,
    useMessaging: () => {
      const m = mod.useMessaging();
      const { setSelectedChannel: set } = m;
      const setSelectedChannel = useCallback((ch: number) => {
        selected.push(ch);
        set(ch);
      }, [set]);
      return { ...m, setSelectedChannel };
    },
  };
});
beforeEach(() => {
  selected.length = 0;
});

const T = { timeout: 8000 };
const settle = () => new Promise((r) => setTimeout(r, 1500));
const markReads = () =>
  vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/messages/mark-read')).map(([, init]) => String(init?.body));
const reader = { permissions: { bySource: { [SOURCE_IDS.g2]: { channel_0: { read: true, write: false }, messages: { read: true, write: false } } } } };

describe('channel selection follows what may be marked read', () => {
  it('moving from a readable channel to an unreadable one drops the old selection', async () => {
    renderSettings(`/source/${SOURCE_IDS.g2}/channel/0`, reader);
    await screen.findByText('Glyfada Beach checking in', {}, T);
    await settle();
    expect(selected.at(-1)).toBe(0);
    goTo(`/source/${SOURCE_IDS.g2}/channel/1`);
    await screen.findByText(/not available/i, {}, T);
    await settle();
    expect(selected.at(-1)).toBe(-1);
    expect(markReads()).toEqual(['{"channelId":0,"sourceId":"src-g2"}']);
  }, 30_000);

  it('a bridge reader without the Channel Database entry opening channel 111 posts no mark-read', async () => {
    renderSettings(`/source/${BRIDGE}/channel/111`, {
      permissions: { bySource: { [BRIDGE]: { messages: { read: true, write: false } } } },
      fixtures: { ...bridgeFixtures(), 'GET /api/channel-database': () => ({ success: true, data: [] }) },
    });
    await settle();
    await settle();
    expect(screen.queryByText('You do not have permission to view this device.')).toBeNull();
    expect(markReads()).toEqual([]);
  }, 30_000);
});
