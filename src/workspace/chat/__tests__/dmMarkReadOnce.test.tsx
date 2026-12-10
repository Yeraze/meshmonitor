/**
 * @vitest-environment jsdom
 *
 * Opening a DM marks it read once. The DM is selected only after the poll has
 * answered, so selection and the DM's messages land together and
 * useMessagingView's DM mark-read effect posts once. Before, a first poll slower
 * than the first-unread read selected the DM with no messages (one POST) and
 * posted again as they loaded.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from './renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const route = `/source/${SOURCE_IDS.g2}/dm/!a1b2c302`;
const ONE_MARK = ['{"nodeId":"!a1b2c302","sourceId":"src-g2"}'];

/** Holds the first `/api/poll` answer back `ms`. */
function slowFirstPoll(ms: number) {
  const inner = vi.mocked(fetch).getMockImplementation()!;
  let n = 0;
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    if (String(url).includes('/api/poll') && n++ === 0) {
      await new Promise((r) => setTimeout(r, ms));
    }
    return inner(url, init);
  });
}

const markReads = () =>
  vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/api/messages/mark-read')).map(([, init]) => String(init?.body));

async function settle() {
  await screen.findByTestId('dm-header');
  await new Promise((r) => setTimeout(r, 1500));
}

describe('opening a DM marks it read once', () => {
  it('a cold DM open posts mark-read once when the poll is slower than first-unread', async () => {
    renderChat(route);
    slowFirstPoll(600);
    await settle();
    expect(markReads()).toEqual(ONE_MARK);
  });

  it('failed poll still selects', async () => {
    // Every poll fails: the latch must not wait for messages that never come.
    renderChat(route, { fixtures: { 'GET /api/poll': () => new Response('{}', { status: 500 }) } });
    await settle();
    expect(markReads()).toEqual(ONE_MARK);
  });

  it('offline device still selects', async () => {
    // A poll that never answers: for an offline device the latch must not wait on it.
    renderChat(route, { fixtures: { 'GET /api/sources/:id/status': () => ({ ...athensFixture.statuses[SOURCE_IDS.g2], connected: false }) } });
    const inner = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((url, init) => (String(url).includes('/api/poll') ? new Promise<Response>(() => {}) : inner(url, init)));
    await settle();
    expect(markReads()).toEqual(ONE_MARK);
  });
});
