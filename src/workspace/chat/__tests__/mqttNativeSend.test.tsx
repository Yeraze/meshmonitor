/**
 * @vitest-environment jsdom
 *
 * Send over MQTT with no radio (#4305) in the Workspace chat: Athens MQTT gets
 * the composer only while Classic's native send is on, only on Channel
 * Database channels (the only ones the server's native send takes) and in
 * DMs, and its sends go to Classic's native-send route. Off, it keeps today's
 * receive-only note; a guest keeps the guest note.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { channelDatabase } from '../../__fixtures__/users';
import { renderChat } from './renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const SEND = `/api/sources/${SOURCE_IDS.mqtt}/mqtt/native/send`;
// Athens Public is Channel Database entry 11: channel 111.
const dbChannel = `/source/${SOURCE_IDS.mqtt}/channel/111`;
const dbEntries = { 'GET /api/channel-database': () => ({ success: true, data: channelDatabase }) };
// The real server reports an MQTT source (no radio) as unable to transmit (deviceStatusRoutes.ts, #5375).
const mqttTx = { 'GET /api/device/tx-status': () => ({ txEnabled: false, udpRelayEnabled: false, canTransmit: false, hasLocalRadio: false }) };
const nativeOn = {
  ...dbEntries,
  ...mqttTx,
  'GET /api/sources/:id/mqtt/native': () => ({ success: true, data: { ...athensFixture.mqttNative, enabled: true } }),
};
const sends = () => vi.mocked(fetch).mock.calls.filter(([u, i]) => String(u).includes(SEND) && i?.method === 'POST');

/** Types into the composer's box (a DM header has comboboxes of its own) and presses Enter. */
async function type(text: string) {
  const box = await waitFor(() => {
    const el = document.querySelector('textarea');
    expect(el).toBeEnabled();
    return el as HTMLTextAreaElement;
  });
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
  return box;
}

describe('send over MQTT with no radio', () => {
  it('an MQTT source with native send off stays read-only with today\'s note', async () => {
    renderChat(dbChannel, { fixtures: dbEntries });
    await screen.findByText(/no radio of its own/);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('with native send on, a Channel Database channel shows the composer and Send posts once to /api/sources/:id/mqtt/native/send', async () => {
    renderChat(dbChannel, { fixtures: nativeOn });
    expect(await screen.findByText('Publishes to the broker as MeshMonitor a7e1. It reaches radios only through a gateway that downlinks this channel.'))
      .toBeInTheDocument();
    expect(screen.queryByText(/no radio of its own/)).toBeNull();
    await type('Kalimera from the broker');
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(JSON.parse(sends()[0][1]!.body as string)).toMatchObject({ text: 'Kalimera from the broker', channel: 111, sourceId: SOURCE_IDS.mqtt });
    // Nothing goes to the radio route; the chips that only a radio sends are not offered.
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('/api/messages/send'))).toBe(false);
    expect(screen.queryByRole('button', { name: /Send position/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Bell/ })).toBeNull();
  });

  it('a device channel (<100) on an MQTT source stays read-only', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/channel/0`, { fixtures: nativeOn });
    await screen.findByText('Glyfada Beach checking in');
    await act(async () => {});
    expect(document.querySelector('textarea')).toBeNull();
  });

  // Classic's hook words the refusal and clears the draft (both layouts; noted in the plan, not fixed here).
  it('a 429 shows the refusal and nothing retries', async () => {
    renderChat(dbChannel, {
      fixtures: {
        ...nativeOn,
        [`POST ${SEND}`]: () =>
          new Response(
            JSON.stringify({ success: false, error: 'MQTT-native send limit reached (6 per minute).', code: 'RATE_LIMITED', retryAfterSeconds: 42 }),
            { status: 429 },
          ),
      },
    });
    await type('Heading out at 11');
    expect(await screen.findByText('Failed to send message: MQTT-native send limit reached (6 per minute).')).toBeInTheDocument();
    await act(async () => {});
    expect(sends()).toHaveLength(1);
  });

  it('a DM on an MQTT source with native send on sends through the native route', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/dm/!a1b2c302`, { fixtures: nativeOn });
    expect(await screen.findByText('Publishes a direct message to the broker as MeshMonitor a7e1. It reaches radios only through a gateway that downlinks it. No ACK is asked for.'))
      .toBeInTheDocument();
    await type('Where are you now?');
    expect(screen.queryByText(/no radio of its own/)).toBeNull();
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(JSON.parse(sends()[0][1]!.body as string)).toMatchObject({ text: 'Where are you now?', destination: '!a1b2c302' });
    expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('/api/messages/send'))).toBe(false);
  });

  it('an MQTT-native DM resend says it sends a new copy over MQTT, with no ACK', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/dm/!a1b2c301`, { phone: true, fixtures: nativeOn });
    const anyway = await screen.findByRole('button', { name: 'Message anyway' }, { timeout: 5000 }).catch(() => null);
    if (anyway) fireEvent.click(anyway);
    const ours = 'Running one now, should be 2 hops via Hymettus';
    fireEvent.contextMenu((await screen.findByText(ours)).closest('[data-message-id]') as HTMLElement);
    const sheet = await screen.findByRole('dialog', { name: /^You · / });
    expect(sheet).toHaveTextContent('Sends 1 new copy to Kifisia Rooftop over MQTT');
    expect(sheet.textContent).not.toMatch(/ACK/);
  });

  // The native route needs messages:write on the source; channel_111 is not a grantable resource.
  const mqttGrant = (write: boolean) => ({
    permissions: { global: {}, bySource: { [SOURCE_IDS.mqtt]: { messages: { read: true, write } } } },
  });

  it('a non-admin with messages:write on the MQTT source gets the composer on a Channel Database channel and sends once', async () => {
    renderChat(dbChannel, { fixtures: nativeOn, ...mqttGrant(true) });
    await type('Kalimera from a member');
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(JSON.parse(sends()[0][1]!.body as string)).toMatchObject({ text: 'Kalimera from a member', channel: 111 });
  });

  it('a non-admin without messages:write sees why instead of a composer', async () => {
    renderChat(dbChannel, { fixtures: nativeOn, ...mqttGrant(false) });
    expect(await screen.findByText('Needs write access to Node Details & DM')).toBeInTheDocument();
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('a device channel (<100) with native send on says why there is no composer', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/channel/0`, { fixtures: nativeOn });
    expect(await screen.findByText('Sending over MQTT works only on Channel Database channels.')).toBeInTheDocument();
    expect(document.querySelector('textarea')).toBeNull();
  });

  // #6792 review: the composer must not look ready when the native send would be refused.
  const nativeWith = (extra: object) => ({
    ...nativeOn,
    'GET /api/sources/:id/mqtt/native': () => ({ success: true, data: { ...athensFixture.mqttNative, enabled: true, ...extra } }),
  });

  it('a read-only broker link disables the composer with the server reason', async () => {
    renderChat(dbChannel, {
      fixtures: nativeWith({ readiness: { ok: false, code: 'READ_ONLY', reason: 'This broker link is read-only.' } }),
    });
    expect(await screen.findAllByText('This broker link is read-only.')).not.toHaveLength(0);
    await waitFor(() => expect(document.querySelector('textarea')).toBeDisabled());
  });

  it('with no identity yet, the composer is disabled and no "Publishes as" line names the source', async () => {
    renderChat(dbChannel, { fixtures: nativeWith({ identity: null, identityBlocker: 'Set a long name first.' }) });
    expect(await screen.findAllByText('Set a long name first.')).not.toHaveLength(0);
    await waitFor(() => expect(document.querySelector('textarea')).toBeDisabled());
    expect(screen.queryByText(/Publishes to the broker as/)).toBeNull();
  });

  it('a device channel keeps the receive-only chip while native send is on', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/channel/0`, { fixtures: nativeOn });
    await screen.findByText('Sending over MQTT works only on Channel Database channels.');
    expect(screen.getByText('Receive-only')).toBeInTheDocument();
  });

  it('a guest still sees the guest note', async () => {
    // The guest reads this device (with no read grant at all it gets the permission note instead).
    renderChat(dbChannel, { fixtures: nativeOn, anonymous: true, permissions: { global: {}, bySource: { [SOURCE_IDS.mqtt]: { messages: { read: true, write: false } } } } });
    await screen.findByText("You're viewing as a guest. Log in to send messages, see DMs and get notifications.");
    expect(document.querySelector('textarea')).toBeNull();
  });
});
