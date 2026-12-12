/**
 * @vitest-environment jsdom
 *
 * Overview › Messages sends through Classic's unified send logic: one message
 * from the source shown in "Send from", on that source's own channel number,
 * remembered per channel; nothing retries.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { SOURCE_IDS as S } from '../../__fixtures__/athens';
import { unifiedChannels, unifiedSenders } from '../../__fixtures__/messages';
import { UNIFIED_SENDER_STORAGE_KEY } from '../../../pages/unifiedSenderPreference';
import { feedRow, renderMessages, type MessagesOptions } from './renderMessages';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// A live breakpoint: tests flip the phone layout while the page stays mounted, as a resize does.
const phone = vi.hoisted(() => {
  let on = false;
  const listeners = new Set<() => void>();
  return {
    get: () => on,
    set: (next: boolean) => { on = next; listeners.forEach((l) => l()); },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
});
vi.mock('../../shell/useIsPhone', async (orig) => {
  const { useSyncExternalStore } = await import('react');
  return { ...(await orig<object>()), useIsPhone: () => useSyncExternalStore(phone.subscribe, phone.get) };
});
afterEach(() => phone.set(false));

const PSY = 'Anyone hearing the Hymettus relay this morning?';

function renderComposer(opts: MessagesOptions & { send?: () => unknown } = {}) {
  const posts: { path: string; body: unknown }[] = [];
  renderMessages('/overview/messages', {
    ...opts,
    fixtures: {
      'POST /api/messages/send': (url, init) => {
        posts.push({ path: url.pathname, body: JSON.parse(String(init?.body)) });
        return opts.send ? opts.send() : { success: true };
      },
      ...opts.fixtures,
    },
  });
  return posts;
}

const sendFrom = () => screen.findByRole('combobox', { name: 'Send from' }, { timeout: 5000 });
const box = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
const channelList = () => screen.getByRole('navigation', { name: 'Channels' });

async function openChannel(name: RegExp) {
  fireEvent.click(within(channelList()).getByRole('button', { name }));
  await waitFor(() => expect(within(channelList()).getByRole('button', { name })).toHaveAttribute('aria-current', 'true'));
}

function type(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  fireEvent.keyDown(box(), { key: 'Enter' });
}

describe('Overview › Messages composer', () => {
  it('with one channel picked, Send from lists every source that can send there and sends one message from the chosen one', async () => {
    const posts = renderComposer();
    await feedRow(PSY);
    const select = await sendFrom();
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(3));
    expect(within(select).getByRole('option', { name: 'Station G2 · Meshtastic' })).toBeEnabled();
    expect(within(select).getByRole('option', { name: 'Rooftop RAK · Meshtastic' })).toBeEnabled();
    fireEvent.change(select, { target: { value: S.rak } });
    expect(screen.getByText('Sends one message on #LongFast from Rooftop RAK (Meshtastic). Nothing retries.')).toBeInTheDocument();
    type('Hello from the roof');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({ path: '/api/messages/send', body: { sourceId: S.rak, text: 'Hello from the roof', channel: 1 } });
    await waitFor(() => expect(box()).toHaveValue(''));
    expect(posts).toHaveLength(1);
  });

  it('the choice is remembered per channel', async () => {
    renderComposer();
    await feedRow(PSY);
    fireEvent.change(await sendFrom(), { target: { value: S.rak } });
    expect(JSON.parse(localStorage.getItem(UNIFIED_SENDER_STORAGE_KEY)!)).toEqual({ LongFast: S.rak });
    await openChannel(/Hiking/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Send from' })).toHaveValue(S.g2));
    await openChannel(/LongFast/);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Send from' })).toHaveValue(S.rak));
  });

  it('a draft typed on one channel does not appear on another', async () => {
    renderComposer();
    await feedRow(PSY);
    await sendFrom();
    fireEvent.change(box(), { target: { value: 'Only for LongFast' } });
    await openChannel(/Hiking/);
    await sendFrom();
    expect(box()).toHaveValue('');
    await openChannel(/LongFast/);
    await sendFrom();
    expect(box()).toHaveValue('Only for LongFast');
  });

  it('a draft survives crossing the phone breakpoint', async () => {
    renderComposer();
    await feedRow(PSY);
    await sendFrom();
    fireEvent.change(box(), { target: { value: 'Typed on desktop' } });
    act(() => phone.set(true));
    await sendFrom();
    expect(box()).toHaveValue('Typed on desktop');
    act(() => phone.set(false));
    await sendFrom();
    expect(box()).toHaveValue('Typed on desktop');
  });

  it('after the breakpoint each channel keeps its own draft', async () => {
    renderComposer();
    await feedRow(PSY);
    await sendFrom();
    fireEvent.change(box(), { target: { value: 'Only for LongFast' } });
    act(() => phone.set(true));
    const channel = await screen.findByRole('combobox', { name: 'Channel' });
    fireEvent.change(channel, { target: { value: 'Hiking' } });
    await sendFrom();
    await waitFor(() => expect(box()).toHaveValue(''));
    fireEvent.change(box(), { target: { value: 'Only for Hiking' } });
    fireEvent.change(channel, { target: { value: 'LongFast' } });
    await waitFor(() => expect(box()).toHaveValue('Only for LongFast'));
  });

  it('no empty chips row under the composer', async () => {
    renderComposer();
    await feedRow(PSY);
    await sendFrom();
    expect(document.querySelector('[class*="chips"]')).toBeNull();
  });

  it('a blocked source is listed disabled with its reason', async () => {
    const tx = unifiedSenders.map((c) => ({
      ...c,
      sources: c.sources.map((r) => (r.sourceId === S.rak ? { ...r, canSend: false, sendBlockedReason: 'TX_DISABLED' } : r)),
    }));
    renderComposer({ fixtures: { 'GET /api/unified/senders': () => ({ success: true, data: { channels: tx } }) } });
    await feedRow(PSY);
    const select = await sendFrom();
    await waitFor(() => expect(within(select).getByRole('option', { name: 'Rooftop RAK — transmit is off' })).toBeDisabled());
    expect(within(select).getByRole('option', { name: 'Athens MQTT — MQTT send is turned off' })).toBeDisabled();
    expect(select).toHaveValue(S.g2);
  });

  /** The channel and senders fixtures plus one channel by this name, on Station G2. */
  const withChannel = (name: string) => ({
    channel: name,
    fixtures: {
      'GET /api/unified/channels': () => [...unifiedChannels, { ...unifiedChannels[1], name }],
      'GET /api/unified/senders': () => ({
        success: true,
        data: { channels: [...unifiedSenders, { name, sources: [unifiedSenders[1].sources[0]] }] },
      }),
    },
  });

  it('Send from labels its select on a channel name with a space', async () => {
    renderComposer(withChannel('Athens Hike'));
    const select = await sendFrom();
    expect(select).toHaveValue(S.g2);
    // An HTML id holds no whitespace; a browser may not tie the label to one that does.
    expect(select.id).toMatch(/^\S+$/);
  });

  it('a MeshCore hashtag channel reads with one hash on the Sends line', async () => {
    renderComposer(withChannel('#athens'));
    await sendFrom();
    expect(screen.getByText('Sends one message on #athens from Station G2 (Meshtastic). Nothing retries.')).toBeInTheDocument();
  });

  it('All channels shows the pick-a-channel note and no composer', async () => {
    renderComposer();
    await feedRow(PSY);
    await sendFrom();
    fireEvent.click(within(channelList()).getByRole('button', { name: 'All Channels' }));
    expect(await screen.findByText('Pick one channel to send.')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Send from' })).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
  });

  it.each([
    ['a guest', {}],
    ['a public-view visitor', { publicInstance: {} }],
  ])('%s gets no composer', async (_who, extra) => {
    const rw = { read: true, write: true };
    renderComposer({ anonymous: true, permissions: { bySource: { [S.g2]: { messages: rw }, [S.rak]: { messages: rw } } }, ...extra });
    await screen.findByText('Morning all, rover is back on LongFast', {}, { timeout: 5000 });
    expect(screen.queryByRole('combobox', { name: 'Send from' })).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
    expect(screen.queryByText('Pick one channel to send.')).toBeNull();
  });

  it('a rate-limited send shows Classic’s message and keeps the draft', async () => {
    const posts = renderComposer({
      send: () => new Response(JSON.stringify({ error: 'Too many messages', code: 'RATE_LIMITED', retryAfterSeconds: 42 }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      }),
    });
    await feedRow(PSY);
    await sendFrom();
    type('Is the relay up?');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Sending too fast. Try again in 42s.');
    expect(box()).toHaveValue('Is the relay up?');
    expect(posts).toHaveLength(1);
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(posts).toHaveLength(1);
  });
});
