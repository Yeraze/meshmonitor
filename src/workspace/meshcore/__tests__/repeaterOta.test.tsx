/**
 * @vitest-environment jsdom
 *
 * Remote OTA from the repeater console (#4943): Classic's firmware section,
 * `start ota` only through the typed-name confirm, never resent.
 */
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MC } from '../../__fixtures__/meshcore';
import { HELTEC, renderMeshCore } from './renderMeshCore';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const route = `${HELTEC}/settings/console?node=${MC.lycabettus}`;
const ADMIN = '/api/sources/src-heltec/meshcore/admin';
const cliWrites = (log: { writes: Array<{ path: string; body: unknown }> }) => log.writes.filter((w) => w.path === `${ADMIN}/cli`);
const settle = () => new Promise((r) => setTimeout(r, 100));

async function resume() {
  fireEvent.click(await screen.findByRole('button', { name: 'Resume session' }));
  await screen.findAllByText('Logged in');
}

async function startOta() {
  fireEvent.click(await screen.findByText('Firmware update'));
  fireEvent.click(screen.getByRole('button', { name: 'Start OTA mode…' }));
  const sheet = await screen.findByRole('dialog', { name: 'Confirm destructive command' });
  return sheet;
}

async function confirmOta(sheet: HTMLElement) {
  fireEvent.change(within(sheet).getByLabelText('Type Lycabettus Repeater to confirm'), { target: { value: 'Lycabettus Repeater' } });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Send start ota' }));
}

describe('repeater remote OTA', () => {
  it("shows the newest release for the node's role", async () => {
    renderMeshCore(route, { meshcore: { adminSession: true } });
    await resume();
    expect(await screen.findByText(/Newest repeater release on the stable channel: v1\.9\.1/)).toBeInTheDocument();
  });

  it('Start OTA mode asks for the typed name and sends start ota once', async () => {
    const { log } = renderMeshCore(route, { meshcore: { adminSession: true } });
    await resume();
    const sheet = await startOta();
    expect(within(sheet).getByText(/open WiFi network/)).toBeInTheDocument();
    expect(cliWrites(log)).toHaveLength(0);
    const word = within(sheet).getByLabelText('Type Lycabettus Repeater to confirm');
    fireEvent.change(word, { target: { value: 'Lycabettus Repeater' } });
    fireEvent.keyDown(word, { key: 'Enter' });
    fireEvent.submit(sheet.querySelector('form')!);
    await settle();
    expect(cliWrites(log)).toHaveLength(0);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send start ota' }));
    await waitFor(() => expect(cliWrites(log)).toHaveLength(1));
    expect(cliWrites(log)[0].body).toEqual({ publicKey: MC.lycabettus, command: 'start ota', confirm: true });
    await settle();
    expect(cliWrites(log)).toHaveLength(1);
  });

  it('the reply turns into the ESP32 next steps', async () => {
    const { log } = renderMeshCore(route, { meshcore: { adminSession: true } });
    await resume();
    await confirmOta(await startOta());
    expect(await screen.findByRole('list', { name: 'Next steps' })).toHaveTextContent('http://192.168.4.1/update');
    await settle();
    expect(cliWrites(log)).toHaveLength(1);
  });

  it('an nRF52 reply names the Bluetooth address', async () => {
    renderMeshCore(route, { meshcore: { adminSession: true, otaReply: 'nrf52' } });
    await resume();
    await confirmOta(await startOta());
    expect(await screen.findByRole('list', { name: 'Next steps' })).toHaveTextContent('C4:AA:01:02:03:FE');
  });

  it('a timeout says the node may still be in update mode, with no second send', async () => {
    const { log } = renderMeshCore(route, { meshcore: { adminSession: true, otaReply: 'timeout' } });
    await resume();
    await confirmOta(await startOta());
    expect(await screen.findByText(/The node may still have entered update mode/)).toBeInTheDocument();
    await settle();
    expect(cliWrites(log)).toHaveLength(1);
  });

  it("another node's reply does not show here", async () => {
    renderMeshCore(route, { meshcore: { adminSession: true } });
    await resume();
    await confirmOta(await startOta());
    await screen.findByRole('list', { name: 'Next steps' });
    fireEvent.click(screen.getByRole('button', { name: /Configuring Remote: Lycabettus Repeater/ }));
    const picker = await screen.findByRole('dialog', { name: 'Configuring' });
    fireEvent.click(within(picker).getByRole('button', { name: /Penteli Repeater/ }));
    await screen.findByRole('button', { name: /Configuring Remote: Penteli Repeater/ });
    expect(screen.queryByRole('list', { name: 'Next steps' })).toBeNull();
  });

  it('a reply that arrives after switching nodes does not show on the new node', async () => {
    renderMeshCore(route, { meshcore: { adminSession: true } });
    await resume();
    // Hold the start ota reply until the console has moved to another node.
    const real = vi.mocked(fetch).getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    vi.mocked(fetch).mockImplementation(async (u, i) => {
      if (String(u).includes(`${ADMIN}/cli`) && String(i?.body).includes('start ota')) await held;
      return real(u, i);
    });
    await confirmOta(await startOta());
    fireEvent.click(screen.getByRole('button', { name: /Configuring Remote: Lycabettus Repeater/ }));
    const picker = await screen.findByRole('dialog', { name: 'Configuring' });
    fireEvent.click(within(picker).getByRole('button', { name: /Penteli Repeater/ }));
    await screen.findByRole('button', { name: /Configuring Remote: Penteli Repeater/ });
    // Logged in on Penteli too, so its firmware section is there to show a stray reply.
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'hunter22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findByText('Firmware update');
    await act(async () => {
      release();
      await settle();
    });
    expect(screen.queryByRole('list', { name: 'Next steps' })).toBeNull();
  });

  it('is not shown before login', async () => {
    renderMeshCore(route, { meshcore: { adminSession: true } });
    await screen.findByRole('button', { name: 'Resume session' });
    expect(screen.queryByText('Firmware update')).toBeNull();
  });

  it('is not shown to a read-only login', async () => {
    renderMeshCore(route, { meshcore: { loginRole: 'read_only' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Guest' }));
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findAllByText('Logged in');
    expect(screen.queryByText('Firmware update')).toBeNull();
  });
});
