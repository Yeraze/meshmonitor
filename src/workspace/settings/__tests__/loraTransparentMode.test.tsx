/**
 * @vitest-environment jsdom
 *
 * Settings › LoRa shows Classic's read-only Transparent Mode row for this
 * radio, with Classic's warning line when it is on. It cannot be changed from
 * here (the server keeps the device's value on save), and a remote node's
 * configuration does not carry it, so the row is for this radio only.
 */
import type { ReactNode } from 'react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { clearRemote } from '../remote/remoteTargetStore';
import { g2, renderSettings } from './renderSettings';
import { g2deviceConfigWith } from './radioFixtures';
import { NODE, remoteFixtures } from './remoteFixtures';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

beforeEach(() => clearRemote(SOURCE_IDS.g2));

const T = { timeout: 10_000 };
const row = () => screen.findByRole('switch', { name: /^Transparent Mode/ }, T);

describe('LoRa transparent mode', () => {
  it('shows a read-only switch, on, with the warning, when the radio is in transparent mode', async () => {
    renderSettings(`${g2}/settings/lora`, { fixtures: g2deviceConfigWith({ transparentMode: true }) });
    const sw = await row();
    expect(sw).toBeChecked();
    expect(sw).toBeDisabled();
    expect(screen.getByText(/^LoRa Transparent Mode is on/)).toBeInTheDocument();
  });

  it('off by default, with no warning', async () => {
    renderSettings(`${g2}/settings/lora`);
    expect(await row()).not.toBeChecked();
    expect(screen.queryByText(/^LoRa Transparent Mode is on/)).toBeNull();
  });

  it('a remote node has no transparent-mode row', async () => {
    renderSettings(`${g2}/settings/lora?node=${NODE}`, { fixtures: remoteFixtures() });
    fireEvent.click(await screen.findByRole('button', { name: 'Read from node' }, T));
    await screen.findByLabelText('Hop Limit', {}, T);
    expect(screen.queryByRole('switch', { name: /^Transparent Mode/ })).toBeNull();
  });
});
