/**
 * @vitest-environment jsdom
 *
 * Quick messages in the composer (#6930): picking fills the box and never sends.
 */
import { useRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageComposeInput from '../MessageComposeInput';
import { ComposeDraftContext, createComposeDraftStore } from '../../contexts/composeDraftStore';

const { api, auth } = vi.hoisted(() => ({
  api: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
  auth: { authStatus: { authenticated: true, user: { username: 'sam' } } },
}));
vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});
vi.mock('../../services/api', () => ({ default: api }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const KEY = 'chat.quickMessages';
const five = ['one', 'two', 'three', 'four', 'five'].map((n) => ({ label: n, text: `text ${n}` }));

interface SetupProps { disabled?: boolean; allowNewlines?: boolean; loadFails?: boolean; channel?: string; prefs?: Record<string, unknown> }
function setup(stored: unknown, props: SetupProps = {}) {
  let prefs: Record<string, unknown> = { ...(stored === undefined ? {} : { [KEY]: stored }), ...props.prefs };
  api.get.mockImplementation(async () => {
    if (props.loadFails) throw new Error('offline');
    return { data: { preferences: prefs } };
  });
  api.put.mockImplementation(async (path: string, body: { value: unknown }) => {
    prefs = { ...prefs, [decodeURIComponent(path.split('/').pop()!)]: body.value };
  });
  const store = createComposeDraftStore();
  const onSend = vi.fn();
  const Host = ({ channel }: { channel?: string }) => (
    <MessageComposeInput
      quickMessageChannel={channel}
      listId="m"
      textareaRef={useRef<HTMLTextAreaElement>(null)}
      mentionCandidates={[]}
      homoglyphEnabled={false}
      placeholder="Say something"
      disabled={props.disabled ?? false}
      allowNewlines={props.allowNewlines}
      onSend={onSend}
    />
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (channel?: string) => (
    <QueryClientProvider client={client}>
      <ComposeDraftContext.Provider value={store}>
        <Host channel={channel} />
      </ComposeDraftContext.Provider>
    </QueryClientProvider>
  );
  const { rerender } = render(ui(props.channel));
  return { store, openChannel: (channel?: string) => rerender(ui(channel)), saved: () => prefs, onSend, box: screen.getByPlaceholderText<HTMLTextAreaElement>('Say something') };
}

const chips = () => screen.findByRole('group', { name: 'Quick messages' });
async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Quick messages' }));
  return screen.findByRole('dialog');
}
const button = (root: HTMLElement, name: string | RegExp) => within(root).getByRole<HTMLButtonElement>('button', { name });

beforeEach(() => {
  vi.clearAllMocks();
  auth.authStatus.user.username = 'sam';
});

describe('quick messages', () => {
  it('shows the first four as chips; a tap inserts at the caret, keeps the draft and does not send', async () => {
    const { store, onSend, box } = setup(five);
    const row = await chips();
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['one', 'two', 'three', 'four']);
    fireEvent.change(box, { target: { value: 'hello there' } });
    box.setSelectionRange(5, 5);
    fireEvent.click(button(row, 'two'));
    expect(store.get()).toBe('hello text two there');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('labels a chip with its text when it has no label', async () => {
    setup([{ label: '', text: 'On my way' }]);
    expect(button(await chips(), 'On my way')).toBeTruthy();
  });

  it('turns line breaks into spaces where the composer allows none', async () => {
    const { store } = setup([{ label: 'x', text: 'a\nb' }], { allowNewlines: false });
    fireEvent.click(button(await chips(), 'x'));
    expect(store.get()).toBe('a b');
  });

  it('disables the chips with the composer, and beside a picture', async () => {
    const { store } = setup(five);
    const row = await chips();
    expect(button(row, 'one').disabled).toBe(false);
    act(() => store.set('3:yzyzyzyzy'));
    expect(button(row, 'one').disabled).toBe(true);
  });

  it('disables the chips when sending is off', async () => {
    setup(five, { disabled: true });
    expect(button(await chips(), 'one').disabled).toBe(true);
  });

  it('gives the anonymous user nothing and asks the server for nothing', () => {
    auth.authStatus.user.username = 'anonymous';
    setup(five);
    expect(screen.queryByRole('button', { name: 'Insert' })).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it('the dialog lists every message and picking one fills the box and closes', async () => {
    const { store, onSend } = setup(five);
    await chips();
    fireEvent.click(button(await openDialog(), /five/));
    expect(store.get()).toBe('text five');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('adds the first message, trims it, and shows it as a chip', async () => {
    setup(undefined);
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Add quick message' }));
    fireEvent.change(within(dialog).getByLabelText('Message text'), { target: { value: ' On my way ' } });
    fireEvent.click(button(dialog, 'Save'));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0][1]).toEqual({ value: [{ label: '', text: 'On my way' }] });
    expect(button(await chips(), 'On my way')).toBeTruthy();
  });

  it('reorders, deletes and saves the whole list', async () => {
    setup(five.slice(0, 3));
    await chips();
    const dialog = await openDialog();
    fireEvent.click(button(dialog, 'Manage quick messages'));
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Move down' })[0]);
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Delete quick message' })[2]);
    fireEvent.click(button(dialog, 'Save'));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0][1]).toEqual({ value: [five[1], five[0]] });
  });

  it('warns past the MeshCore limit and blocks Save past 200 bytes or with a label alone', async () => {
    setup([{ label: 'a', text: 'hi' }]);
    await chips();
    const dialog = await openDialog();
    fireEvent.click(button(dialog, 'Manage quick messages'));
    const type = (value: string) => fireEvent.change(within(dialog).getByLabelText('Message text'), { target: { value } });
    type('é'.repeat(80));
    expect(within(dialog).queryByText(/Too long for MeshCore/)).toBeNull();
    type('é'.repeat(81));
    expect(within(dialog).getByText(/Too long for MeshCore/)).toBeTruthy();
    expect(button(dialog, 'Save').disabled).toBe(false);
    type('é'.repeat(101));
    expect(button(dialog, 'Save').disabled).toBe(true);
    type('');
    expect(button(dialog, 'Save').disabled).toBe(true);
    const field = within(dialog).getByLabelText('Message text');
    expect(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent).toContain('Add the message text');
  });

  it('keeps the edits and says so when the save fails', async () => {
    setup(five);
    await chips();
    const dialog = await openDialog();
    fireEvent.click(button(dialog, 'Manage quick messages'));
    fireEvent.change(within(dialog).getAllByLabelText('Message text')[0], { target: { value: 'edited' } });
    api.put.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(button(dialog, 'Save'));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).getAllByLabelText<HTMLTextAreaElement>('Message text')[0].value).toBe('edited');
  });

  it('offers no editing when the list failed to load, so a save cannot erase it', async () => {
    setup(five, { loadFails: true });
    const dialog = await openDialog();
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /quick message/ })).toBeNull();
  });
});

describe('per-channel lists and most used (#6955)', () => {
  const BY_CHANNEL = 'chat.quickMessagesByChannel';
  const USAGE = 'chat.quickMessageUsage';
  const SORT = 'chat.quickMessageSort';
  const labels = async () => within(await chips()).getAllByRole('button').map((b) => b.textContent);
  const net = [{ label: 'net', text: 'checking in' }];

  it('shows a channel its own list, matched by name, and everyone else the shared one', async () => {
    const { openChannel } = setup(five, { channel: '#Gauntlet', prefs: { [BY_CHANNEL]: { gauntlet: net } } });
    expect(await labels()).toEqual(['net']);
    openChannel('LongFast');
    expect(await labels()).toEqual(['one', 'two', 'three', 'four']);
    openChannel(undefined);
    expect(await labels()).toEqual(['one', 'two', 'three', 'four']);
  });

  it('makes a list for the channel from the shared one and leaves the shared one alone', async () => {
    const { saved } = setup(five.slice(0, 2), { channel: 'Gauntlet' });
    await chips();
    const dialog = await openDialog();
    fireEvent.click(button(dialog, 'Make a list for this channel'));
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'Delete quick message' })[0]);
    fireEvent.click(button(dialog, 'Save'));
    await waitFor(() => expect(saved()[BY_CHANNEL]).toEqual({ gauntlet: [five[1]] }));
    expect(saved()[KEY]).toEqual(five.slice(0, 2));
    expect(await labels()).toEqual(['two']);
  });

  it('asks before it deletes the own list', async () => {
    const { saved } = setup(five, { channel: 'Gauntlet', prefs: { [BY_CHANNEL]: { gauntlet: net, other: net } } });
    await chips();
    const dialog = await openDialog();
    fireEvent.click(button(dialog, 'Use the shared list'));
    expect(api.put).not.toHaveBeenCalled();
    fireEvent.click(button(dialog, 'Delete this list'));
    await waitFor(() => expect(saved()[BY_CHANNEL]).toEqual({ other: net }));
  });

  it('offers no channel list in a direct message', async () => {
    setup(five);
    await chips();
    expect(within(await openDialog()).queryByRole('button', { name: 'Make a list for this channel' })).toBeNull();
  });

  it('sorts by the picks of this channel, and only when the conversation opens', async () => {
    const { openChannel } = setup(five, { channel: 'A', prefs: { [SORT]: 'usage' } });
    const row = await chips();
    fireEvent.click(button(row, 'three'));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(await labels()).toEqual(['one', 'two', 'three', 'four']);
    openChannel('B');
    expect(await labels()).toEqual(['one', 'two', 'three', 'four']);
    openChannel('A');
    await waitFor(async () => expect(await labels()).toEqual(['three', 'one', 'two', 'four']));
  });

  it('keeps the own order until the switch is on, and still inserts when a count fails', async () => {
    const { store, saved } = setup(five, { channel: 'A' });
    const row = await chips();
    api.put.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(button(row, 'four'));
    expect(store.get()).toBe('text four');
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(saved()[USAGE]).toBeUndefined();

    fireEvent.click(within(await openDialog()).getByLabelText('Show the most used first'));
    await waitFor(() => expect(saved()[SORT]).toBe('usage'));
  });
});
