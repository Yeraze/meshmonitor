/**
 * @vitest-environment jsdom
 *
 * Opening a conversation posts mark-read once, and only when the server would take it:
 * a signed-in viewer who can read that channel (or, for a DM, read messages on the source).
 * Before, a channel open posted twice (the thread's own call and useMessagingView's effect),
 * a reader posted twice for a channel they cannot read (403 ×2), and a guest's DM posted too.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { channelDatabase } from '../../__fixtures__/users';
import { renderChat } from './renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const markReads = () =>
  vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/messages/mark-read')).map(([, init]) => String(init?.body));
const settle = () => new Promise((r) => setTimeout(r, 1500));
const reader = { permissions: { bySource: { [SOURCE_IDS.g2]: { channel_0: { read: true, write: false }, messages: { read: true, write: false } } } } };

describe('mark-read on open', () => {
  it('an admin opening a channel posts once', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/channel/0`);
    await screen.findByText('Glyfada Beach checking in');
    await settle();
    expect(markReads()).toEqual(['{"channelId":0,"sourceId":"src-g2"}']);
  });

  it('a reader opening a channel they can read posts once', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/channel/0`, reader);
    await screen.findByText('Glyfada Beach checking in');
    await settle();
    expect(markReads()).toEqual(['{"channelId":0,"sourceId":"src-g2"}']);
  });

  it('a reader opening a channel they cannot read posts nothing', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/channel/1`, reader);
    await screen.findByText(/not available/i);
    await settle();
    expect(markReads()).toEqual([]);
  });

  // The server sends a non-admin only the Channel Database entries their grants let them read
  // (getUserReadableVirtualChannelIds): entry 11 is channel 111.
  it('a reader with a Channel Database read grant opening that channel posts once', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/channel/111`, {
      ...reader,
      fixtures: { 'GET /api/channel-database': () => ({ success: true, data: channelDatabase }) },
    });
    await screen.findAllByText(/Athens Public/);
    await settle();
    expect(markReads()).toEqual(['{"channelId":111,"sourceId":"src-g2"}']);
  });

  it('a reader without that grant opening a Channel Database channel posts nothing', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/channel/111`, {
      ...reader,
      fixtures: { 'GET /api/channel-database': () => ({ success: true, data: [] }) },
    });
    await screen.findByText(/not available/i);
    await settle();
    expect(markReads()).toEqual([]);
  });

  it('a guest opening a DM posts nothing', async () => {
    renderChat(`/source/${SOURCE_IDS.g2}/dm/!a1b2c302`, {
      anonymous: true,
      permissions: { bySource: { [SOURCE_IDS.g2]: { channel_0: { read: true, write: false }, messages: { read: true, write: false } } } },
    });
    await settle();
    await settle();
    expect(markReads()).toEqual([]);
  });
});
