/**
 * @vitest-environment jsdom
 *
 * With Send over MQTT on, an MQTT source's own node is its generated node
 * (useChatRuntime, App), so the DM lists treat a DM it sent as ours: the
 * sidebar and the inbox list the node it went to, never our own node as a peer.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from './renderChat';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const NATIVE = athensFixture.mqttNative.identity!;
const mqtt = `/source/${SOURCE_IDS.mqtt}`;

/** The poll plus our generated node and a DM it sent to Athens Rover (!a1b2c302). */
const poll = () => {
  const base = athensFixture.poll.messages![0];
  return {
    ...athensFixture.poll,
    nodes: [
      ...athensFixture.poll.nodes!,
      { ...athensFixture.poll.nodes![1], nodeNum: NATIVE.nodeNum, user: { id: NATIVE.nodeId, longName: NATIVE.longName, shortName: NATIVE.shortName, hwModel: 0, role: '0' } },
    ],
    messages: [
      ...athensFixture.poll.messages!,
      {
        ...base, id: 'native-dm-1', from: NATIVE.nodeId, fromNodeId: NATIVE.nodeId, to: '!a1b2c302', toNodeId: '!a1b2c302',
        channel: -1, text: 'Sent over MQTT', timestamp: Date.now(), receivedAt: Date.now(),
      },
    ],
  };
};
const fixtures = {
  'GET /api/poll': poll,
  'GET /api/sources/:id/mqtt/native': () => ({ success: true, data: { ...athensFixture.mqttNative, enabled: true } }),
};

describe('our MQTT-native node in the DM lists', () => {
  it('the sidebar does not list our generated node as a conversation', async () => {
    renderChat(`${mqtt}/channel/0`, { fixtures });
    const side = within(await screen.findByRole('complementary', { name: 'Athens MQTT' }));
    await side.findByRole('link', { name: /Athens Rover/ });
    expect(side.queryByRole('link', { name: new RegExp(NATIVE.longName) })).toBeNull();
  });

  it('the inbox shows the DM on the peer it went to, as ours, and no row for our node', async () => {
    renderChat(`${mqtt}/dms`, { phone: true, fixtures });
    const list = within(await screen.findByRole('list', { name: 'Direct messages' }));
    expect(await list.findByText('You: Sent over MQTT')).toBeInTheDocument();
    expect(list.queryByText(NATIVE.longName)).toBeNull();
  });
});
