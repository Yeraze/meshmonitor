/**
 * @vitest-environment jsdom
 *
 * NodeActionMenus (spec s10n0): Ask the node / Organise / Data with today's
 * gates, today's requests and a Sends line on everything that transmits.
 * Meshtastic items are driven through the DM screen, which mounts the
 * providers the node hook needs; the other protocols render on their own.
 */
import { Profiler, type ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWorkspace } from '../../test/renderWorkspace';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import { renderChat } from '../../chat/__tests__/renderChat';
import NodeActionMenus from '../NodeActionMenus';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const KIF = 0xa1b2c301;
const route = `/source/${SOURCE_IDS.g2}/dm/!a1b2c301`;
const ROVER = 0xa1b2c302;
const kifisia = athensFixture.nodes.find((n) => n.nodeNum === KIF)!;

/** The Athens poll with some nodes heard on another channel slot. */
const pollWithChannels = (byNode: Record<number, number>) => ({
  ...athensFixture.poll,
  nodes: athensFixture.poll.nodes!.map((n) => (n.nodeNum in byNode ? { ...n, channel: byNode[n.nodeNum] } : n)),
});

async function openMenu(name: 'Ask the node' | 'Organise' | 'Data', opts = {}) {
  renderChat(route, opts);
  const head = await screen.findByTestId('dm-header');
  await within(head).findByText('Kifisia Rooftop');
  fireEvent.click(within(head).getByRole('button', { name }));
  return within(screen.getByRole('group', { name }));
}

const posted = (path: string) =>
  vi.mocked(fetch).mock.calls.filter(([u, i]) => String(u).includes(path) && (i?.method ?? 'GET') !== 'GET');

describe('Ask the node (Meshtastic)', () => {
  it('the menu renders outside its header, so a scrolling parent (the map peek) cannot clip it', async () => {
    await openMenu('Ask the node');
    const group = screen.getByRole('group', { name: 'Ask the node' });
    expect(screen.getByTestId('dm-header').contains(group)).toBe(false);
    // Clicking inside the portaled menu keeps it open.
    fireEvent.mouseDown(within(group).getByRole('button', { name: /^Traceroute/ }));
    expect(screen.getByRole('group', { name: 'Ask the node' })).toBeInTheDocument();
  });

  it('lists the six asks, each with its Sends line', async () => {
    const menu = await openMenu('Ask the node');
    for (const label of ['Traceroute', 'Exchange Node Info', 'Exchange Position', 'Request Telemetry', 'Request Neighbors', 'Scan for Admin']) {
      expect(menu.getByRole('button', { name: new RegExp(`^${label}`) })).toBeEnabled();
    }
    expect(menu.getByText('Sends 1 traceroute request; each relay adds itself on the way')).toBeInTheDocument();
    expect(menu.getByText('Sends your NodeInfo on # LongFast and asks for theirs')).toBeInTheDocument();
    expect(menu.getByText('Sends your position on # LongFast and asks for theirs')).toBeInTheDocument();
    expect(menu.getByText('Sends 1 telemetry request for the type you pick')).toBeInTheDocument();
    expect(menu.getByText('Sends 1 neighbour-info request')).toBeInTheDocument();
    expect(menu.getByText('Sends 1 admin request to the node and waits for its reply')).toBeInTheDocument();
  });

  it("Exchange Node Info posts to /api/nodeinfo/request on the node's channel, not as a DM", async () => {
    // Kifisia Rooftop heard on gauntlet (slot 1), so the node's channel is not the default 0.
    const menu = await openMenu('Ask the node', { fixtures: { 'GET /api/poll': () => pollWithChannels({ [KIF]: 1 }) } });
    expect(menu.getByText('Sends your NodeInfo on # gauntlet and asks for theirs')).toBeInTheDocument();
    fireEvent.click(menu.getByRole('button', { name: /^Exchange Node Info/ }));
    await waitFor(() => expect(posted('/api/nodeinfo/request')).toHaveLength(1));
    expect(JSON.parse(String(posted('/api/nodeinfo/request')[0][1]!.body))).toEqual({
      destination: KIF,
      sourceId: SOURCE_IDS.g2,
      channel: 1,
    });
    expect(posted('/api/messages/send')).toHaveLength(0);
  });

  it("switching DMs re-seeds the pickers: the next node's own channel is sent", async () => {
    renderChat(route, { fixtures: { 'GET /api/poll': () => pollWithChannels({ [ROVER]: 2 }) } });
    await within(await screen.findByTestId('dm-header')).findByText('Kifisia Rooftop');
    const side = within(await screen.findByRole('complementary', { name: 'Station G2' }));
    fireEvent.click(await side.findByRole('link', { name: /Athens Rover/ }));
    const head = await screen.findByTestId('dm-header');
    await within(head).findByText('Athens Rover');
    fireEvent.click(within(head).getByRole('button', { name: 'Ask the node' }));
    const menu = within(screen.getByRole('group', { name: 'Ask the node' }));
    expect(menu.getByText('Sends your position on # Athens Ops and asks for theirs')).toBeInTheDocument();
    fireEvent.click(menu.getByRole('button', { name: /^Exchange Node Info/ }));
    await waitFor(() => expect(posted('/api/nodeinfo/request')).toHaveLength(1));
    expect(JSON.parse(String(posted('/api/nodeinfo/request')[0][1]!.body))).toEqual({ destination: ROVER, sourceId: SOURCE_IDS.g2, channel: 2 });
  });

  it('the channel picker changes the channel Exchange Position is sent on', async () => {
    const menu = await openMenu('Ask the node');
    fireEvent.change(menu.getByRole('combobox', { name: 'Choose channel for position exchange' }), { target: { value: '2' } });
    expect(menu.getByText('Sends your position on # Athens Ops and asks for theirs')).toBeInTheDocument();
    fireEvent.click(menu.getByRole('button', { name: /^Exchange Position/ }));
    await waitFor(() => expect(posted('/api/position/request')).toHaveLength(1));
    expect(JSON.parse(String(posted('/api/position/request')[0][1]!.body))).toEqual({ destination: KIF, sourceId: SOURCE_IDS.g2, channel: 2 });
  });

  it("Traceroute sends today's body: no channel unless one is picked", async () => {
    const menu = await openMenu('Ask the node');
    fireEvent.click(menu.getByRole('button', { name: /^Traceroute/ }));
    await waitFor(() => expect(posted('/api/traceroute')).toHaveLength(1));
    expect(JSON.parse(String(posted('/api/traceroute')[0][1]!.body))).toEqual({ destination: KIF, sourceId: SOURCE_IDS.g2 });
  });

  it("Request Telemetry asks for the type in a sheet with today's types", async () => {
    const menu = await openMenu('Ask the node');
    fireEvent.click(menu.getByRole('button', { name: /^Request Telemetry/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Request Telemetry' }));
    expect(sheet.getByText('Sends 1 telemetry request')).toBeInTheDocument();
    fireEvent.click(sheet.getByRole('button', { name: /^Environment Metrics/ }));
    await waitFor(() => expect(posted('/api/telemetry/request')).toHaveLength(1));
    expect(JSON.parse(String(posted('/api/telemetry/request')[0][1]!.body))).toMatchObject({ destination: KIF, telemetryType: 'environment' });
  });

  it('with TX disabled every ask is off, with today\'s tooltip', async () => {
    const menu = await openMenu('Ask the node', {
      fixtures: { 'GET /api/device/tx-status': () => ({ ...athensFixture.txStatus, txEnabled: false, canTransmit: false }) },
    });
    const tip = "Transmit is disabled on this node's radio. Re-enable TX in the LoRa configuration to use this.";
    const traceroute = menu.getByRole('button', { name: /^Traceroute/ });
    await waitFor(() => expect(traceroute).toBeDisabled());
    expect(traceroute).toHaveAttribute('title', tip);
  });
});

describe('gates: an item without permission stays listed, disabled, with its reason', () => {
  // Can read the DM, nothing else.
  const readOnly = { permissions: { bySource: { [SOURCE_IDS.g2]: { messages: { read: true, write: false } } } } };

  it.each([
    ['Ask the node', 'Traceroute', 'Needs write access to Traceroute'],
    ['Ask the node', 'Request Neighbors', 'Needs write access to Traceroute'],
    ['Ask the node', 'Exchange Node Info', 'Needs write access to Node Details & DM'],
    ['Ask the node', 'Scan for Admin', 'Needs write access to Settings'],
    ['Organise', 'Add to favorites', 'Needs write access to Nodes & map'],
    ['Organise', 'Ignore Node', 'Needs write access to Nodes & map'],
    ['Organise', 'Hide from Map', 'Needs write access to Nodes & map'],
    ['Data', 'Override Position', 'Needs write access to Nodes & map'],
    ['Data', 'Copy NodeInfo', 'Needs write access to Nodes & map'],
    ['Data', 'Merge history…', 'Admins only, with write access to Nodes & map'],
    ['Data', 'Purge Data', 'Needs write access to Node Details & DM'],
  ] as const)('%s › %s: %s', async (menuName, label, reason) => {
    const menu = await openMenu(menuName, readOnly);
    const button = menu.getByRole('button', { name: new RegExp(`^${label}`) });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', reason);
    expect(within(button.closest('[data-item]') as HTMLElement).getByText(reason)).toBeInTheDocument();
  });

  it('Copy NodeInfo also needs nodes:read', async () => {
    const menu = await openMenu('Data', {
      permissions: { bySource: { [SOURCE_IDS.g2]: { messages: { read: true, write: false }, nodes: { read: false, write: true } } } },
    });
    expect(menu.getByRole('button', { name: /^Copy NodeInfo/ })).toHaveAttribute('title', 'Needs read access to Nodes & map');
  });

  it('Merge history is off with no detected renumbering, even for an admin', async () => {
    const menu = await openMenu('Data');
    expect(menu.getByRole('button', { name: /^Merge history…/ })).toHaveAttribute('title', 'No renumbered pair detected for this node');
  });
});

describe('Purge data', () => {
  const ok = () => ({ success: true, deletedCount: 3, messagesDeleted: 3, traceroutesDeleted: 2, telemetryDeleted: 1 });
  const fixtures = {
    'DELETE /api/messages/direct-messages/:nodeNum': ok,
    'DELETE /api/messages/nodes/:nodeNum/traceroutes': ok,
    'POST /api/messages/nodes/:nodeNum/purge-from-device': ok,
  };

  it("offers today's four data types and the two delete choices, with the tracked-asset warning, and asks plainly", async () => {
    const menu = await openMenu('Data', { fixtures });
    fireEvent.click(menu.getByRole('button', { name: /^Purge Data/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' });
    const sheet = within(dialog);
    for (const label of ['Purge All Messages', 'Purge Traceroutes', 'Purge Telemetry', 'Purge Position History']) {
      expect(sheet.getByRole('checkbox', { name: label })).not.toBeChecked();
    }
    expect(sheet.getByRole('radio', { name: 'Keep the node' })).toBeChecked();
    expect(sheet.getByRole('radio', { name: 'Delete Node (Local Database Only)' })).toBeInTheDocument();
    expect(sheet.getByRole('radio', { name: 'Purge from Device AND Database' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('This node is a tracked asset. Deleting it also removes its retained history.');
    expect(dialog).toHaveTextContent('These actions cannot be undone.');
    // No typed word, as today; nothing picked, nothing to confirm.
    expect(sheet.queryByRole('textbox')).toBeNull();
    const purge = sheet.getByRole('button', { name: 'Purge' });
    expect(purge).toBeDisabled();

    fireEvent.click(sheet.getByRole('checkbox', { name: 'Purge All Messages' }));
    fireEvent.click(sheet.getByRole('checkbox', { name: 'Purge Traceroutes' }));
    fireEvent.click(purge);
    await waitFor(() => expect(posted(`/api/messages/nodes/${KIF}/traceroutes`)).toHaveLength(1));
    const dm = posted(`/api/messages/direct-messages/${KIF}`);
    expect(dm).toHaveLength(1);
    expect(dm[0][1]!.method).toBe('DELETE');
    expect(JSON.parse(String(dm[0][1]!.body))).toEqual({ sourceId: SOURCE_IDS.g2 });
    expect(posted(`/api/messages/nodes/${KIF}/purge-from-device`)).toHaveLength(0);
  });

  it('Purge All Messages refetches the poll', async () => {
    const polls = () => vi.mocked(fetch).mock.calls.filter(([u]) => String(u).includes('/api/poll')).length;
    const menu = await openMenu('Data', { fixtures });
    await waitFor(() => expect(polls()).toBeGreaterThan(0));
    const before = polls();
    fireEvent.click(menu.getByRole('button', { name: /^Purge Data/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' }));
    fireEvent.click(sheet.getByRole('checkbox', { name: 'Purge All Messages' }));
    fireEvent.click(sheet.getByRole('button', { name: 'Purge' }));
    await waitFor(() => expect(posted(`/api/messages/direct-messages/${KIF}`)).toHaveLength(1));
    await waitFor(() => expect(polls()).toBeGreaterThan(before));
  });

  it('a failed purge keeps the sheet open with the error', async () => {
    const menu = await openMenu('Data', {
      fixtures: {
        ...fixtures,
        'DELETE /api/messages/nodes/:nodeNum/traceroutes': () =>
          new Response(JSON.stringify({ message: 'Database is locked' }), { status: 500, headers: { 'Content-Type': 'application/json' } }),
      },
    });
    fireEvent.click(menu.getByRole('button', { name: /^Purge Data/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Purge Traceroutes' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Purge' }));
    await waitFor(() => expect(posted(`/api/messages/nodes/${KIF}/traceroutes`)).toHaveLength(1));
    expect(await within(dialog).findByText('An error occurred')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' })).toBeInTheDocument();
  });

  it('Purge from Device AND Database posts today\'s request and says it sends nothing on the mesh', async () => {
    const menu = await openMenu('Data', { fixtures });
    fireEvent.click(menu.getByRole('button', { name: /^Purge Data/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' }));
    fireEvent.click(sheet.getByRole('radio', { name: 'Purge from Device AND Database' }));
    expect(sheet.getByText('Sends nothing on the mesh; Station G2 forgets the node')).toBeInTheDocument();
    fireEvent.click(sheet.getByRole('button', { name: 'Purge' }));
    await waitFor(() => expect(posted(`/api/messages/nodes/${KIF}/purge-from-device`)).toHaveLength(1));
  });
});

describe('other protocols', () => {
  it('an MQTT mirror has no Ask the node; Organise and Data stay', async () => {
    renderChat(`/source/${SOURCE_IDS.mqtt}/dm/!a1b2c301`);
    const head = await screen.findByTestId('dm-header');
  await within(head).findByText('Kifisia Rooftop');
    expect(within(head).queryByRole('button', { name: 'Ask the node' })).toBeNull();
    expect(within(head).getByRole('button', { name: 'Organise' })).toBeInTheDocument();
    expect(within(head).getByRole('button', { name: 'Data' })).toBeInTheDocument();
  });

  it("MeshCore lists Ping, Trace Path and Discover Path, off until MeshCore chat, and no Aircraft", async () => {
    renderWorkspace(<NodeActionMenus protocol="meshcore" sourceId={SOURCE_IDS.heltec} node={kifisia} variant="tiles" />);
    const ask = within(await screen.findByRole('group', { name: 'Ask the node' }));
    for (const label of ['Ping (0 hop)', 'Trace Path', 'Discover Path']) {
      const button = ask.getByRole('button', { name: new RegExp(`^${label.replace(/[()]/g, '\\$&')}`) });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', 'Comes with MeshCore chat in the Workspace');
    }
    expect(screen.queryByText(/aircraft/i)).toBeNull();
  });

  it('Reticulum has no asks', async () => {
    renderWorkspace(<NodeActionMenus protocol="reticulum" sourceId={SOURCE_IDS.rns} node={kifisia} variant="tiles" />);
    await screen.findByRole('group', { name: 'Organise' });
    expect(screen.queryByRole('group', { name: 'Ask the node' })).toBeNull();
  });

  it('the buttons variant (phone peek tiles) says each button opens a dialog', async () => {
    renderWorkspace(<NodeActionMenus protocol="reticulum" sourceId={SOURCE_IDS.rns} node={kifisia} variant="buttons" />);
    const tiles = await screen.findAllByRole('button', { name: /Organise|Data/ });
    expect(tiles.length).toBeGreaterThan(0);
    for (const tile of tiles) expect(tile).toHaveAttribute('aria-haspopup', 'dialog');
  });
});

describe('header menu placement (map peek near the bottom)', () => {
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 900, right: 1000, width: 100, height: bottom - top, x: 900, y: top, toJSON: () => ({}) });

  function openAt(top: number, bottom: number, contentHeight: number) {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(top, bottom) as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(contentHeight);
    renderWorkspace(<NodeActionMenus protocol="reticulum" sourceId={SOURCE_IDS.rns} node={kifisia} variant="menus" />);
    fireEvent.click(screen.getByRole('button', { name: 'Organise' }));
    return screen.getByRole('group', { name: 'Organise' }).parentElement as HTMLElement;
  }

  afterEach(() => vi.restoreAllMocks());

  it('opens above when the room below is too small and above is larger, capped to that room', async () => {
    const pop = openAt(600, 632, 667);
    // 720 - 600 + 6 from the bottom; 600 - 6 - 16 px of room above.
    await waitFor(() => expect(pop.style.bottom).toBe('126px'));
    expect(pop.style.top).toBe('');
    expect(pop.style.maxHeight).toBe('min(70vh, 578px)');
  });

  it('stays below when the menu fits there', async () => {
    const pop = openAt(100, 132, 300);
    await waitFor(() => expect(pop.style.top).toBe('138px'));
    expect(pop.style.bottom).toBe('');
    expect(pop.style.maxHeight).toBe('min(70vh, 566px)');
  });

  it('keeps a 160px floor, sliding over the trigger so it stays inside the viewport', async () => {
    const pop = openAt(40, 700, 667);
    // Neither side has room: above (40 - 22 = 18) beats below (720 - 700 - 22 = -2), so it opens upward
    // with the 160px floor, its bottom raised to 720 - 16 - 160 so its top stays 16px inside the viewport.
    await waitFor(() => expect(pop.style.bottom).toBe('544px'));
    expect(pop.style.maxHeight).toBe('min(70vh, 160px)');
  });

  it('clamps the floor to a tiny viewport', async () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(40, 70) as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(667);
    renderWorkspace(<NodeActionMenus protocol="reticulum" sourceId={SOURCE_IDS.rns} node={kifisia} variant="menus" />);
    fireEvent.click(screen.getByRole('button', { name: 'Organise' }));
    const pop = screen.getByRole('group', { name: 'Organise' }).parentElement as HTMLElement;
    // Floor = 100 - 32 = 68px; above (18) beats below (8), bottom = 100 - 16 - 68.
    await waitFor(() => expect(pop.style.bottom).toBe('16px'));
    expect(pop.style.maxHeight).toBe('min(70vh, 68px)');
  });
});

describe('focus after a menu item opens a sheet', () => {
  it('Purge Data › Cancel returns focus to the Data trigger', async () => {
    renderChat(route);
    const head = await screen.findByTestId('dm-header');
    await within(head).findByText('Kifisia Rooftop');
    const trigger = within(head).getByRole('button', { name: 'Data' });
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('group', { name: 'Data' })).getByRole('button', { name: /^Purge Data/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('Escape in the Purge sheet also returns focus to the Data trigger', async () => {
    renderChat(route);
    const head = await screen.findByTestId('dm-header');
    await within(head).findByText('Kifisia Rooftop');
    const trigger = within(head).getByRole('button', { name: 'Data' });
    fireEvent.click(trigger);
    fireEvent.click(within(screen.getByRole('group', { name: 'Data' })).getByRole('button', { name: /^Purge Data/ }));
    await screen.findByRole('dialog', { name: 'Purge Data for Kifisia Rooftop' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

describe('header menu keyboard', () => {
  const item = (id: string, label: string, reason?: string) => ({ id, icon: 'favorite' as const, label, reason, run: vi.fn() });
  const groups = { organise: [item('a', 'Alpha'), item('off', 'Off item', 'No permission'), item('b', 'Bravo'), item('c', 'Charlie')] };
  function openOrganise() {
    renderWorkspace(<NodeActionMenus protocol="reticulum" sourceId={SOURCE_IDS.rns} node={kifisia} variant="menus" groups={groups} />);
    const trigger = screen.getByRole('button', { name: 'Organise' });
    trigger.focus();
    fireEvent.click(trigger);
    return { trigger, group: screen.getByRole('group', { name: 'Organise' }) };
  }
  const enabledButtons = (group: HTMLElement) => within(group).getAllByRole('button').filter((b) => !(b as HTMLButtonElement).disabled);

  it('moves focus into the menu when it opens, and names it from the trigger', async () => {
    const { trigger, group } = openOrganise();
    await waitFor(() => expect(group.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).toBe(enabledButtons(group)[0]);
    const pop = group.parentElement as HTMLElement;
    expect(trigger).toHaveAttribute('aria-controls', pop.id);
    expect(pop.id).not.toBe('');
  });

  it('ArrowDown / ArrowUp / Home / End move between items, wrapping', async () => {
    const { group } = openOrganise();
    const items = enabledButtons(group);
    expect(items.map((b) => b.textContent)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('Escape closes the menu and returns focus to its trigger', async () => {
    const { trigger, group } = openOrganise();
    await waitFor(() => expect(group.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Organise' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('Shift+Tab from the first item closes the menu onto its trigger', async () => {
    const { trigger, group } = openOrganise();
    await waitFor(() => expect(group.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(screen.queryByRole('group', { name: 'Organise' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('header menu placement on scroll', () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not re-render while the page scrolls with the trigger in place', async () => {
    const renders = vi.fn();
    renderWorkspace(
      <Profiler id="menus" onRender={renders}>
        <NodeActionMenus protocol="reticulum" sourceId={SOURCE_IDS.rns} node={kifisia} variant="menus" />
      </Profiler>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Organise' }));
    await screen.findByRole('group', { name: 'Organise' });
    await new Promise((r) => setTimeout(r, 20));
    const before = renders.mock.calls.length;
    for (let i = 0; i < 5; i++) fireEvent.scroll(window);
    await new Promise((r) => setTimeout(r, 20));
    expect(renders.mock.calls.length).toBe(before);
  });
});
