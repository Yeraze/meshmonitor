/**
 * @vitest-environment jsdom
 *
 * Overview › Messages shows Classic's delivery state on a sent row and the
 * automation badge, under Classic's conditions (display only).
 */
import type { ReactNode } from 'react';
import { describe, it, expect, onTestFinished, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { unifiedMessagesReply } from '../../__fixtures__/messages';
import { feedRow, renderMessages } from './renderMessages';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const PSY = 'Anyone hearing the Hymettus relay this morning?';
const NIKOS = 'Yes, loud and clear from Marousi';

const withFields = (text: string, extra: object) => (url: URL) =>
  unifiedMessagesReply(url).map((m) => (m.text === text ? { ...m, ...extra } : m));

describe('Overview › Messages: delivery state and automation badge', () => {
  it("an automation's message shows the bot badge", async () => {
    renderMessages('/overview/messages', { fixtures: { 'GET /api/unified/messages': withFields(PSY, { isAutomation: true }) } });
    const row = await feedRow(PSY);
    expect(within(row).getByRole('img', { name: 'Sent by an automation' })).toBeInTheDocument();
    expect(within(await feedRow(NIKOS)).queryByRole('img', { name: 'Sent by an automation' })).toBeNull();
  });

  it('a sent message shows its delivery state', async () => {
    renderMessages('/overview/messages', { fixtures: { 'GET /api/unified/messages': withFields(PSY, { deliveryState: 'delivered' }) } });
    const row = await feedRow(PSY);
    expect(row.querySelector('[title="Transmitted to mesh"]')).not.toBeNull();
  });

  it('a received message shows neither', async () => {
    renderMessages('/overview/messages');
    const row = await feedRow(PSY);
    expect(within(row).queryByRole('img', { name: 'Sent by an automation' })).toBeNull();
    expect(row.querySelector('.status-pending, .status-delivered, .status-failed, .status-confirmed, .status-timeout')).toBeNull();
  });

  it('the delivery icon updates when the next poll acks the message', async () => {
    // Pin the clock just after the fixture message was sent: older than the 30 s ack timeout, a pending row reads "timeout".
    const sentAt = unifiedMessagesReply(new URL('http://test/api/unified/messages')).find((m) => m.text === PSY)!.createdAt;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(sentAt + 1000);
    onTestFinished(() => vi.useRealTimers());
    let state = 'pending';
    renderMessages('/overview/messages', { fixtures: { 'GET /api/unified/messages': (url: URL) => withFields(PSY, { deliveryState: state })(url) } });
    const row = await feedRow(PSY);
    expect(row.querySelector('.status-pending')).not.toBeNull();
    state = 'delivered';
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(row.querySelector('.status-delivered')).not.toBeNull());
    expect(row.querySelector('.status-pending')).toBeNull();
  });
});
