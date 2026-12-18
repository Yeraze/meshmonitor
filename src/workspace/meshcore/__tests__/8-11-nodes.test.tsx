/**
 * @vitest-environment jsdom
 *
 * Board 8-11 (desktop): Heltec MeshCore's Nodes. Title and counts, search,
 * Sort, More filters, Group by Role, Export, Import contact; Discover Nearby /
 * Repeaters / Sensors with its Sends line and the answer; the table (star,
 * node, Neighbour and NEW tags, RSSI, SNR, Voltage, Hops, Last Heard,
 * Position, Key, More details) grouped by role.
 */
import { describe, it, expect, vi, onTestFinished } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expectBoard } from '../../test/boardChecks';
import { MC } from '../../__fixtures__/meshcore';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { runSweep } from '../settings/sweepStore';
import { HELTEC, renderMeshCore } from './renderMeshCore';
import en from '../../../../public/locales/en.json';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));

const route = `${HELTEC}/nodes`;
const sends = (log: { writes: Array<{ path: string }> }, end: string) => log.writes.filter((w) => w.path.endsWith(end)).length;

describe('8-11-nodes', () => {
  it('8-11-nodes shows the board', async () => {
    localStorage.setItem('groupNodesByRole', 'true');
    const { container } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    fireEvent.click(screen.getByRole('button', { name: /Discover Repeaters/ }));
    await screen.findByText(/Discover Repeaters: 4 contacts returned \(1 new\)/);
    expectBoard('8-11-nodes', container);
  });

  it('opening Nodes and re-rendering send nothing', async () => {
    const { log, rerenderWorkspace } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    rerenderWorkspace();
    await new Promise((r) => setTimeout(r, 100));
    expect(log.writes).toHaveLength(0);
  });

  it('a discovery sends one request per press, none while it runs, and marks the new rows', async () => {
    const { log } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Penteli Repeater' });
    expect(screen.getByText('Sends 1 zero-hop discover request; only nodes in direct range answer')).toBeInTheDocument();
    const repeaters = screen.getByRole('button', { name: /Discover Repeaters/ });
    fireEvent.click(repeaters);
    fireEvent.click(repeaters);
    await screen.findByText(/4 contacts returned/);
    expect(sends(log, '/meshcore/discover')).toBe(1);
    expect(log.writes.find((w) => w.path.endsWith('/meshcore/discover'))!.body).toEqual({ mode: 'repeaters' });
    const row = screen.getByRole('link', { name: 'Penteli Repeater' }).closest('tr')!;
    expect(within(row).getByText('NEW')).toBeInTheDocument();
  });

  // F.2 D-I1: one radio sweep at a time per source (sweepStore, Ruling HN N3), and today's nodes:write gate.
  it('Discover waits while another sweep runs on this radio, and sends nothing', async () => {
    const { log } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Penteli Repeater' });
    let finish!: () => void;
    const other = runSweep(SOURCE_IDS.heltec, 'regions', () => new Promise<void>((r) => (finish = r)));
    onTestFinished(() => finish());
    const repeaters = screen.getByRole('button', { name: /Discover Repeaters/ });
    await waitFor(() => expect(repeaters).toBeDisabled());
    fireEvent.click(repeaters);
    expect(sends(log, '/meshcore/discover')).toBe(0);
    finish();
    await other;
    await waitFor(() => expect(repeaters).toBeEnabled());
  });

  it('a Nodes discovery holds the other sweeps on this radio while it runs', async () => {
    renderMeshCore(route);
    await screen.findByRole('link', { name: 'Penteli Repeater' });
    const repeaters = screen.getByRole('button', { name: /Discover Repeaters/ });
    await waitFor(() => expect(repeaters).toBeEnabled());
    fireEvent.click(repeaters);
    const regions = vi.fn(async () => 'ran');
    expect(await runSweep(SOURCE_IDS.heltec, 'regions', regions)).toBeNull();
    expect(regions).not.toHaveBeenCalled();
    await screen.findByText(/4 contacts returned/);
  });

  it('Discover needs nodes:write, as the server does', async () => {
    renderMeshCore(route, {
      permissions: { bySource: { [SOURCE_IDS.heltec]: { nodes: { read: true, write: false }, connection: { read: true, write: true }, messages: { read: true, write: true } } } } as never,
    });
    await screen.findByRole('link', { name: 'Penteli Repeater' });
    expect(screen.queryByRole('button', { name: /Discover Repeaters/ })).toBeNull();
  });

  it('Import contact writes the radio once and says it sends nothing on the mesh', async () => {
    const { log } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    fireEvent.click(screen.getByRole('button', { name: 'Import contact' }));
    const sheet = await screen.findByRole('dialog', { name: 'Import contact' });
    expect(sheet).toHaveTextContent('Sends nothing on the mesh; writes the contact to the radio');
    fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: 'meshcore://04a3b7' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(sends(log, '/contacts/import')).toBe(1));
    expect(log.writes.find((w) => w.path.endsWith('/contacts/import'))!.body).toEqual({ advertBytes: [4, 163, 183] });
  });

  // #6370: a contact-share token <KEY:type:name>, as MeshCore One shares it.
  const KEY = 'ab'.repeat(32);
  const openImport = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Import contact' }));
    return screen.findByRole('dialog', { name: 'Import contact' });
  };

  it('a contact token shows its preview, imports through the token route and says so', async () => {
    const { log } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    const sheet = await openImport();
    fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: `<${KEY}:1:Vouliagmeni Boat>` } });
    expect(sheet).toHaveTextContent('Vouliagmeni Boat · Companion · ABABABAB…');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(sends(log, '/contacts/import-token')).toBe(1));
    expect(log.writes.find((w) => w.path.endsWith('/contacts/import-token'))!.body).toEqual({ token: `<${KEY}:1:Vouliagmeni Boat>`, confirmFull: false });
    expect(await screen.findByText('Imported to the radio.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Import contact' })).toBeNull());
    expect(sends(log, '/contacts/import')).toBe(0);
  });

  it('a full contact list asks first; Import anyway confirms, and editing the text asks again', async () => {
    const { log } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    const sheet = await openImport();
    const box = within(sheet).getByRole('textbox');
    fireEvent.change(box, { target: { value: `<${KEY}:1:Full Boat>` } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    expect(await within(sheet).findByText(/contact list is full \(350\/350\)\. Favourites are never replaced\. Add anyway\?/)).toBeInTheDocument();
    fireEvent.change(box, { target: { value: `<${KEY}:1:Full Boat >` } });
    expect(within(sheet).getByRole('button', { name: 'Import' })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Import anyway' }));
    await waitFor(() => expect(sends(log, '/contacts/import-token')).toBe(3));
    expect(log.writes.filter((w) => w.path.endsWith('/contacts/import-token')).map((w) => (w.body as { confirmFull: boolean }).confirmFull))
      .toEqual([false, false, true]);
  });

  it('a token on a radio that is not a Companion says why, and never calls the token route', async () => {
    const { log } = renderMeshCore(route, { meshcore: { deviceType: 3 } });
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    const sheet = await openImport();
    fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: `<${KEY}:1:Vouliagmeni Boat>` } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    expect(await within(sheet).findByText('Only a Companion source has a contact list to import into.')).toBeInTheDocument();
    expect(sends(log, '/contacts/import-token')).toBe(0);
  });

  it('advert hex on a Repeater says why, and never calls the import route', async () => {
    const { log } = renderMeshCore(route, { meshcore: { deviceType: 2 } });
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    const sheet = await openImport();
    fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: 'meshcore://04a3b7' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    expect(await within(sheet).findByText('Only a Companion source has a contact list to import into.')).toBeInTheDocument();
    expect(sends(log, '/contacts/import')).toBe(0);
  });

  // The token route needs nodes:write on this source, and a signed-in user.
  const heltecNodes = (write: boolean) =>
    ({ bySource: { [SOURCE_IDS.heltec]: { nodes: { read: true, write }, connection: { read: true, write: true }, messages: { read: true, write: true } } } }) as never;

  it('Import contact shows for an admin', async () => {
    renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    expect(screen.getByRole('button', { name: 'Import contact' })).toBeInTheDocument();
  });

  it('Import contact is hidden from a reader without nodes:write', async () => {
    renderMeshCore(route, { permissions: heltecNodes(false) });
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    expect(screen.queryByRole('button', { name: 'Import contact' })).toBeNull();
  });

  it('Import contact is hidden from a guest, even one granted nodes:write', async () => {
    renderMeshCore(route, { anonymous: true, permissions: heltecNodes(true) });
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    expect(screen.queryByRole('button', { name: 'Import contact' })).toBeNull();
  });

  it('the import sheet uses the design\'s placeholder, and its button and failure keys exist', async () => {
    renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    const sheet = await openImport();
    expect(within(sheet).getByRole('textbox')).toHaveAttribute('placeholder', 'e.g. <04A3B7…:1:Alice> or 04a3b7c2d1…');
    const keys = en as Record<string, string>;
    expect(keys['meshcore.import_contact.import']).toBe('Import');
    expect(keys['meshcore.import_contact.failed']).toBe('Import failed — invalid advert data or device not connected.');
  });

  it('Tab from Cancel stays inside the import sheet while Import is disabled', async () => {
    renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    const sheet = await openImport();
    expect(within(sheet).getByRole('button', { name: 'Import' })).toBeDisabled();
    const cancel = within(sheet).getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.keyDown(cancel, { key: 'Tab' });
    expect(sheet.contains(document.activeElement)).toBe(true);
    expect(cancel).not.toHaveFocus();
  });

  it('text that is neither a token nor hex says what to paste, and sends nothing', async () => {
    const { log } = renderMeshCore(route);
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    const sheet = await openImport();
    fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: 'hello there' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Import' }));
    expect(await within(sheet).findByText('Not a contact: paste a contact token <KEY:type:name>, or the full exported contact hex.')).toBeInTheDocument();
    expect(sends(log, '/contacts/import') + sends(log, '/contacts/import-token')).toBe(0);
  });

  it('a row\'s name and More details open its node page', async () => {
    renderMeshCore(route);
    const name = await screen.findByRole('link', { name: 'Glyfada Beach' });
    expect(name).toHaveAttribute('href', `${HELTEC}/node/${MC.glyfada}`);
    const row = name.closest('tr')!;
    expect(within(row).getByRole('link', { name: 'More details' })).toHaveAttribute('href', `${HELTEC}/node/${MC.glyfada}`);
  });

  it('receive-only turns Discover off with today\'s reason', async () => {
    renderMeshCore(route, { fixtures: { 'GET /api/device/tx-status': () => ({ txEnabled: false, canTransmit: false }) } });
    await screen.findByRole('link', { name: 'Lycabettus Repeater' });
    await waitFor(() => expect(screen.getByRole('button', { name: /Discover Repeaters/ })).toBeDisabled());
  });

  it('More filters apply as today: Favorites in Show only leaves the favourites, and the roles are MeshCore\'s', async () => {
    renderMeshCore(route);
    await screen.findByRole('link', { name: 'Penteli Repeater' });
    fireEvent.click(screen.getByRole('button', { name: /More filters/ }));
    const sheet = await screen.findByRole('dialog', { name: /More filters/ });
    expect(within(sheet).getByLabelText('Repeater')).toBeInTheDocument();
    expect(within(sheet).queryByText('Power Source')).toBeNull();
    fireEvent.click(within(sheet).getByLabelText('Favorites'));
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Penteli Repeater' })).toBeNull());
    expect(screen.getByRole('link', { name: 'Lycabettus Repeater' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Glyfada Beach' })).toBeInTheDocument();
  });
});
