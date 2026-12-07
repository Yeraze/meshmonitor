/**
 * @vitest-environment jsdom
 *
 * ReticulumDmsView (#3960 Phase 2 WP5) — conversations list + message pane +
 * composer. Pins: conversation rendering, selecting a conversation calls
 * back into the hook's `loadConversation`, compose posts and shows an
 * optimistic bubble before the response lands, delivery-state chips render
 * for outgoing messages, and the empty states for "no conversations" /
 * "no conversation selected" / "no messages yet".
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

const muteState = vi.hoisted(() => ({
  authenticated: true,
  mute: {
    isDMMuted: vi.fn((_key: string) => false),
    muteDM: vi.fn(),
    unmuteDM: vi.fn(),
  },
}));

vi.mock('../../contexts/SettingsContext', () => ({
  useNodeListStyle: () => 'monochrome',
  useSettings: () => ({ timeFormat: '24', dateFormat: 'MM/DD/YYYY' }),
  useOptionalMuteSettings: () => muteState.mute,
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ authStatus: { authenticated: muteState.authenticated } }),
}));

import { ReticulumDmsView } from './ReticulumDmsView';
import type { ReticulumConversation, ReticulumMessageRow } from '../../types/reticulum';

function makeMessage(overrides: Partial<ReticulumMessageRow> & Pick<ReticulumMessageRow, 'id'>): ReticulumMessageRow {
  return {
    id: overrides.id,
    sourceId: 's1',
    fromHash: 'peerHashA',
    toHash: 'selfHash',
    title: null,
    content: 'hello',
    timestamp: 1000,
    receivedAt: 1000,
    createdAt: 1000,
    state: 'delivered',
    method: 'opportunistic',
    signatureValidated: true,
    ratcheted: false,
    fields: null,
    replyToHash: null,
    threadHash: null,
    rssi: null,
    snr: null,
    quality: null,
    ...overrides,
  };
}

function makeConversation(overrides: Partial<ReticulumConversation> = {}): ReticulumConversation {
  return {
    peerHash: 'peerHashA',
    lastMessage: makeMessage({ id: 's1_last', content: 'hi there' }),
    messageCount: 3,
    ...overrides,
  };
}

const baseProps = {
  sourceId: 's1',
  conversations: [] as ReticulumConversation[],
  conversationsLoading: false,
  activePeerHash: null as string | null,
  messages: [] as ReticulumMessageRow[],
  messagesLoading: false,
  hasMoreMessages: false,
  identity: null as { destinationHash: string | null; displayName: string | null } | null,
  onSelectConversation: vi.fn(),
  onLoadMoreMessages: vi.fn(),
  onSend: vi.fn(),
};

beforeEach(() => {
  baseProps.onSelectConversation = vi.fn();
  baseProps.onLoadMoreMessages = vi.fn();
  baseProps.onSend = vi.fn();
});

describe('ReticulumDmsView mute (#6341 P3)', () => {
  beforeEach(() => {
    muteState.authenticated = true;
    muteState.mute.isDMMuted.mockReset().mockReturnValue(false);
    muteState.mute.muteDM.mockReset();
    muteState.mute.unmuteDM.mockReset();
  });

  const active = () => (
    <ReticulumDmsView
      {...baseProps}
      conversations={[makeConversation({ peerHash: 'AbCdEf0123' })]}
      activePeerHash="AbCdEf0123"
    />
  );

  it('keys the header mute menu by the lowercased peer hash', () => {
    render(active());
    fireEvent.click(screen.getByRole('button', { name: /Mute notifications/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Mute indefinitely/ }));
    expect(muteState.mute.muteDM).toHaveBeenCalledWith('abcdef0123', null);
  });

  it('shows no mute menu for a signed-out viewer', () => {
    muteState.authenticated = false;
    render(active());
    expect(screen.queryByRole('button', { name: /Mute notifications/ })).toBeNull();
  });

  it('checks the lowercased hash for the list indicator', () => {
    render(active());
    expect(muteState.mute.isDMMuted).toHaveBeenCalledWith('abcdef0123');
  });
});

describe('ReticulumDmsView', () => {
  it('renders the empty state when there are no conversations', () => {
    render(<ReticulumDmsView {...baseProps} />);
    expect(screen.getByTestId('reticulum-dms-empty')).toHaveTextContent('No conversations yet.');
  });

  it('shows a loading state for conversations while they are being fetched', () => {
    render(<ReticulumDmsView {...baseProps} conversationsLoading />);
    expect(screen.getByTestId('reticulum-dms-empty')).toHaveTextContent('Loading…');
  });

  it('renders conversations with the peer preview and calls onSelectConversation on click', () => {
    const conversations = [
      makeConversation({ peerHash: 'peerHashA', lastMessage: makeMessage({ id: 's1_a', content: 'hi there' }) }),
      makeConversation({ peerHash: 'peerHashB', lastMessage: makeMessage({ id: 's1_b', content: 'yo' }) }),
    ];
    render(<ReticulumDmsView {...baseProps} conversations={conversations} />);

    expect(screen.getByText('hi there')).toBeInTheDocument();
    expect(screen.getByText('yo')).toBeInTheDocument();

    fireEvent.click(screen.getByText('hi there'));
    expect(baseProps.onSelectConversation).toHaveBeenCalledWith('peerHashA');
  });

  it('resolves a peer name from the destinations list when available', () => {
    const conversations = [makeConversation({ peerHash: 'peerHashA' })];
    render(
      <ReticulumDmsView
        {...baseProps}
        conversations={conversations}
        destinations={[{
          sourceId: 's1',
          destinationHash: 'peerHashA',
          identityHash: null,
          appName: 'lxmf',
          aspects: 'delivery',
          displayName: 'Friendly Node',
          appDataB64: null,
          hops: null,
          nextHopInterface: null,
          rssi: null,
          snr: null,
          quality: null,
          announceCount: 1,
          firstSeen: 0,
          lastSeen: 0,
          lastAnnounceAt: null,
          isFavorite: false,
          createdAt: 0,
          updatedAt: 0,
        }]}
      />,
    );
    expect(screen.getByText('Friendly Node')).toBeInTheDocument();
  });

  it('shows the "select a conversation" placeholder when no peer is active', () => {
    render(<ReticulumDmsView {...baseProps} conversations={[makeConversation()]} />);
    expect(screen.getByTestId('reticulum-dms-no-selection')).toHaveTextContent('Select a conversation to view messages.');
  });

  it('shows the "no messages" empty state for an active but empty conversation', () => {
    render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={[]} />);
    expect(screen.getByTestId('reticulum-dms-no-messages')).toHaveTextContent('No messages in this conversation yet.');
  });

  it('renders messages and a delivery chip for outgoing (but not incoming) messages', () => {
    const messages = [
      makeMessage({ id: 's1_in', fromHash: 'peerHashA', toHash: 'selfHash', content: 'incoming msg', state: 'delivered' }),
      makeMessage({ id: 's1_out', fromHash: 'selfHash', toHash: 'peerHashA', content: 'outgoing msg', state: 'sent' }),
    ];
    render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={messages} />);

    expect(screen.getByText('incoming msg')).toBeInTheDocument();
    expect(screen.getByText('outgoing msg')).toBeInTheDocument();

    const chips = screen.getAllByTestId('reticulum-dms-delivery-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveAttribute('data-state', 'sent');
  });

  it('renders reply/thread badges and a reaction when present', () => {
    const messages = [
      makeMessage({
        id: 's1_reply',
        fromHash: 'peerHashA',
        toHash: 'selfHash',
        content: 'replying',
        replyToHash: 'origHash',
        threadHash: 'threadHash1',
        fields: JSON.stringify({ reaction: '👍' }),
      }),
    ];
    render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={messages} />);
    expect(screen.getByText('Reply')).toBeInTheDocument();
    expect(screen.getByText('Thread')).toBeInTheDocument();
    expect(screen.getByText('👍')).toBeInTheDocument();
  });

  it('renders attachment metadata placeholders without exposing raw bytes', () => {
    const messages = [
      makeMessage({
        id: 's1_att',
        fromHash: 'peerHashA',
        toHash: 'selfHash',
        content: 'see attached',
        fields: JSON.stringify({ fileAttachments: [['report.pdf', { bytesLength: 2048 }]] }),
      }),
    ];
    render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={messages} />);
    expect(screen.getByText(/report\.pdf/)).toBeInTheDocument();
    expect(screen.getByText(/2\.0 KB/)).toBeInTheDocument();
  });

  it('shows the identity backup note (R5) when the source has a known LXMF identity', () => {
    render(
      <ReticulumDmsView
        {...baseProps}
        activePeerHash="peerHashA"
        identity={{ destinationHash: 'selfHash123', displayName: null }}
      />,
    );
    expect(screen.getByTestId('reticulum-dms-identity-note')).toHaveTextContent(
      "This source's LXMF identity lives on the bridge volume",
    );
  });

  it('does not show the identity note when no identity has been resolved yet', () => {
    render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" identity={null} />);
    expect(screen.queryByTestId('reticulum-dms-identity-note')).not.toBeInTheDocument();
  });

  it('shows a "load older" button only when hasMoreMessages, and it calls onLoadMoreMessages', () => {
    const messages = [makeMessage({ id: 's1_x' })];
    const { rerender } = render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={messages} hasMoreMessages={false} />);
    expect(screen.queryByText('Load older messages')).not.toBeInTheDocument();

    rerender(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={messages} hasMoreMessages />);
    fireEvent.click(screen.getByText('Load older messages'));
    expect(baseProps.onLoadMoreMessages).toHaveBeenCalled();
  });

  describe('compose', () => {
    it('posts via onSend and shows an optimistic bubble immediately, before the promise resolves', async () => {
      let resolveSend: (row: ReticulumMessageRow | null) => void = () => {};
      const sendPromise = new Promise<ReticulumMessageRow | null>((resolve) => { resolveSend = resolve; });
      baseProps.onSend = vi.fn().mockReturnValue(sendPromise);

      render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={[]} />);

      const input = screen.getByLabelText('Type a message…');
      fireEvent.change(input, { target: { value: 'hello world' } });
      fireEvent.click(screen.getByLabelText('Send'));

      expect(baseProps.onSend).toHaveBeenCalledWith({ to: 'peerHashA', content: 'hello world' });
      // Optimistic bubble shows immediately, before the promise resolves.
      expect(screen.getByTestId('reticulum-dms-pending-message')).toHaveTextContent('hello world');
      expect(screen.getByTestId('reticulum-dms-pending-message').querySelector('[data-state="sending"]')).toBeInTheDocument();

      resolveSend(makeMessage({ id: 's1_new', content: 'hello world' }));
      await waitFor(() => expect(screen.queryByTestId('reticulum-dms-pending-message')).not.toBeInTheDocument());
    });

    it('flips the optimistic bubble to failed when onSend resolves null, without removing it', async () => {
      baseProps.onSend = vi.fn().mockResolvedValue(null);

      render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={[]} />);

      fireEvent.change(screen.getByLabelText('Type a message…'), { target: { value: 'will fail' } });
      fireEvent.click(screen.getByLabelText('Send'));

      await waitFor(() => {
        const pending = screen.getByTestId('reticulum-dms-pending-message');
        expect(pending.querySelector('[data-state="failed"]')).toBeInTheDocument();
      });
      expect(screen.getByText('will fail')).toBeInTheDocument();
    });

    it('does not send an empty/whitespace-only draft', () => {
      render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={[]} />);
      fireEvent.change(screen.getByLabelText('Type a message…'), { target: { value: '   ' } });
      expect(screen.getByLabelText('Send')).toBeDisabled();
    });

    it('clears leftover pending bubbles when switching conversations', () => {
      let resolveSend: (row: ReticulumMessageRow | null) => void = () => {};
      baseProps.onSend = vi.fn().mockReturnValue(new Promise((resolve) => { resolveSend = resolve; }));

      const { rerender } = render(<ReticulumDmsView {...baseProps} activePeerHash="peerHashA" messages={[]} />);
      fireEvent.change(screen.getByLabelText('Type a message…'), { target: { value: 'stuck' } });
      fireEvent.click(screen.getByLabelText('Send'));
      expect(screen.getByTestId('reticulum-dms-pending-message')).toBeInTheDocument();

      rerender(<ReticulumDmsView {...baseProps} activePeerHash="peerHashB" messages={[]} />);
      expect(screen.queryByTestId('reticulum-dms-pending-message')).not.toBeInTheDocument();
      void resolveSend; // avoid unused-var lint; the promise is intentionally left unresolved
    });
  });

  it('marks message bubbles with the Reticulum protocol stripe (#5744)', () => {
    render(
      <ReticulumDmsView
        {...baseProps}
        activePeerHash="peerHashA"
        messages={[makeMessage({ id: 's1_in' }), makeMessage({ id: 's1_out', fromHash: 'selfHash', toHash: 'peerHashA' })]}
      />,
    );
    const rows = screen.getAllByTestId('reticulum-dms-message');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelector('[data-protocol="reticulum"]')).not.toBeNull();
    }
  });
});

describe('ReticulumDmsView start a conversation (#6710)', () => {
  const HASH = 'ab'.repeat(16);
  const lxmfDest = {
    sourceId: 's1',
    destinationHash: 'cd'.repeat(16),
    identityHash: null,
    appName: 'lxmf',
    aspects: 'delivery',
    displayName: 'Zulu',
    appDataB64: null,
    hops: 1,
    nextHopInterface: null,
    rssi: null,
    snr: null,
    quality: null,
    announceCount: 1,
    firstSeen: 1000,
    lastSeen: 1000,
    lastAnnounceAt: 1000,
    isFavorite: false,
    createdAt: 1000,
    updatedAt: 1000,
    latitude: null,
    longitude: null,
    altitude: null,
    speed: null,
    bearing: null,
  };
  const nomadDest = { ...lxmfDest, destinationHash: 'ef'.repeat(16), appName: 'nomadnetwork', aspects: 'node', displayName: 'Zulu Node' };

  it('hides the New conversation button when the viewer cannot send', () => {
    render(<ReticulumDmsView {...baseProps} />);
    expect(screen.queryByRole('button', { name: 'New conversation' })).toBeNull();
  });

  it('lists only lxmf.delivery destinations in the picker and opens the chosen one', () => {
    render(<ReticulumDmsView {...baseProps} canStartConversation destinations={[lxmfDest, nomadDest] as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    const picker = screen.getByTestId('reticulum-dms-picker');
    fireEvent.change(screen.getByLabelText('Search by name or paste a destination hash'), { target: { value: 'zulu' } });
    expect(picker.textContent).toContain('Zulu');
    expect(picker.textContent).not.toContain('Zulu Node');
    fireEvent.click(screen.getByTitle(lxmfDest.destinationHash));
    expect(baseProps.onSelectConversation).toHaveBeenCalledWith(lxmfDest.destinationHash);
  });

  it('accepts a pasted, never-announced 32-hex hash (lowercased)', () => {
    render(<ReticulumDmsView {...baseProps} canStartConversation destinations={[lxmfDest] as never} />);
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    fireEvent.change(screen.getByLabelText('Search by name or paste a destination hash'), { target: { value: ` ${HASH.toUpperCase()} ` } });
    fireEvent.click(screen.getByText('Not heard by this source yet. A send waits for a path.'));
    expect(baseProps.onSelectConversation).toHaveBeenCalledWith(HASH);
  });

  it('closes the picker on an outside pointer press, not an inside one or the toggle', () => {
    render(<ReticulumDmsView {...baseProps} canStartConversation destinations={[lxmfDest] as never} />);
    const toggle = screen.getByRole('button', { name: 'New conversation' });
    fireEvent.click(toggle);
    fireEvent.pointerDown(screen.getByLabelText('Search by name or paste a destination hash'));
    expect(screen.getByTestId('reticulum-dms-picker')).toBeTruthy();
    // Pressing the toggle itself leaves dismissal to its click handler.
    fireEvent.pointerDown(toggle);
    expect(screen.getByTestId('reticulum-dms-picker')).toBeTruthy();
    fireEvent.pointerDown(screen.getByTestId('reticulum-dms-no-selection'));
    expect(screen.queryByTestId('reticulum-dms-picker')).toBeNull();
  });

  it('does not offer a malformed hash', () => {
    render(<ReticulumDmsView {...baseProps} canStartConversation />);
    fireEvent.click(screen.getByRole('button', { name: 'New conversation' }));
    fireEvent.change(screen.getByLabelText('Search by name or paste a destination hash'), { target: { value: 'abc123' } });
    expect(screen.queryByText('Not heard by this source yet. A send waits for a path.')).toBeNull();
  });

  it('shows a stand-in "New conversation" entry for an active peer with no conversation yet', () => {
    render(<ReticulumDmsView {...baseProps} activePeerHash={lxmfDest.destinationHash} destinations={[lxmfDest] as never} />);
    const entry = screen.getByTestId('reticulum-dms-new-conversation');
    expect(entry.textContent).toContain('Zulu');
    expect(entry.textContent).toContain('New conversation');
    expect(screen.queryByTestId('reticulum-dms-empty')).toBeNull();
    // Announced destination: no "unknown" banner.
    expect(screen.queryByTestId('reticulum-dms-unknown-destination')).toBeNull();
  });

  it('drops the stand-in entry once the real conversation exists', () => {
    render(
      <ReticulumDmsView
        {...baseProps}
        activePeerHash="peerHashA"
        conversations={[makeConversation({ peerHash: 'peerHashA' })]}
      />,
    );
    expect(screen.queryByTestId('reticulum-dms-new-conversation')).toBeNull();
  });

  it('warns that a never-announced peer is an unknown destination', () => {
    render(<ReticulumDmsView {...baseProps} activePeerHash={HASH} destinations={[lxmfDest] as never} />);
    expect(screen.getByTestId('reticulum-dms-unknown-destination')).toBeTruthy();
  });

  it('shows "waiting for path" after a send fails with RETICULUM_DESTINATION_UNKNOWN', () => {
    render(
      <ReticulumDmsView
        {...baseProps}
        activePeerHash={HASH}
        sendFailure={{ peerHash: HASH, code: 'RETICULUM_DESTINATION_UNKNOWN' }}
      />,
    );
    expect(screen.getByTestId('reticulum-dms-waiting-for-path')).toBeTruthy();
    expect(screen.queryByTestId('reticulum-dms-unknown-destination')).toBeNull();
  });

  it('shows a rate-limit banner with the retry delay after a 429', () => {
    render(
      <ReticulumDmsView
        {...baseProps}
        activePeerHash={HASH}
        sendFailure={{ peerHash: HASH, code: 'RATE_LIMITED', retryAfterSeconds: 42 }}
      />,
    );
    expect(screen.getByTestId('reticulum-dms-rate-limited').textContent).toContain('42');
  });

  it('ignores a send failure for a different peer or with another code', () => {
    const { rerender } = render(
      <ReticulumDmsView {...baseProps} activePeerHash={HASH} sendFailure={{ peerHash: 'other', code: 'RETICULUM_DESTINATION_UNKNOWN' }} />,
    );
    expect(screen.queryByTestId('reticulum-dms-waiting-for-path')).toBeNull();
    rerender(<ReticulumDmsView {...baseProps} activePeerHash={HASH} sendFailure={{ peerHash: HASH, code: 'RETICULUM_SEND_FAILED' }} />);
    expect(screen.queryByTestId('reticulum-dms-waiting-for-path')).toBeNull();
  });
});

describe('ReticulumDmsView remove / delete conversation (#6741)', () => {
  const conversations = [
    makeConversation({ peerHash: 'peerHashA', messageCount: 3 }),
    makeConversation({ peerHash: 'peerHashB', lastMessage: makeMessage({ id: 's1_b', fromHash: 'peerHashB' }), messageCount: 1 }),
  ];

  it('shows no trash button without the remove callbacks (read-only viewer)', () => {
    render(<ReticulumDmsView {...baseProps} conversations={conversations} />);
    expect(screen.queryByTestId('reticulum-dms-remove-conversation')).toBeNull();
  });

  it('opens a confirm dialog showing the message count, and Cancel closes it', () => {
    render(
      <ReticulumDmsView
        {...baseProps}
        conversations={conversations}
        onDeleteConversation={vi.fn()}
        onHideConversation={vi.fn()}
      />,
    );
    const buttons = screen.getAllByTestId('reticulum-dms-remove-conversation');
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    const dialog = screen.getByTestId('reticulum-dms-remove-dialog');
    expect(dialog.textContent).toMatch(/permanently deletes 3 messages/);
    expect(screen.getByRole('button', { name: 'Delete history (3)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('reticulum-dms-remove-dialog')).toBeNull();
  });

  it('Remove from list calls onHideConversation for that peer and closes the dialog', async () => {
    const onHide = vi.fn().mockResolvedValue(true);
    const onDelete = vi.fn();
    render(
      <ReticulumDmsView
        {...baseProps}
        conversations={conversations}
        onDeleteConversation={onDelete}
        onHideConversation={onHide}
      />,
    );
    fireEvent.click(screen.getAllByTestId('reticulum-dms-remove-conversation')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove from list' }));
    await waitFor(() => expect(screen.queryByTestId('reticulum-dms-remove-dialog')).toBeNull());
    expect(onHide).toHaveBeenCalledWith('peerHashB');
    expect(onDelete).not.toHaveBeenCalled();
  });

  it('Delete history calls onDeleteConversation; a failure keeps the dialog open', async () => {
    const onDelete = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(3);
    render(
      <ReticulumDmsView
        {...baseProps}
        conversations={conversations}
        onDeleteConversation={onDelete}
        onHideConversation={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByTestId('reticulum-dms-remove-conversation')[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Delete history (3)' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
    expect(onDelete).toHaveBeenCalledWith('peerHashA');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Delete history (3)' })).not.toBeDisabled());
    expect(screen.getByTestId('reticulum-dms-remove-dialog')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Delete history (3)' }));
    await waitFor(() => expect(screen.queryByTestId('reticulum-dms-remove-dialog')).toBeNull());
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it('the trash button does not select the conversation', () => {
    render(
      <ReticulumDmsView
        {...baseProps}
        conversations={conversations}
        onDeleteConversation={vi.fn()}
        onHideConversation={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByTestId('reticulum-dms-remove-conversation')[0]);
    expect(baseProps.onSelectConversation).not.toHaveBeenCalled();
  });
});

describe('ReticulumDmsView block (#6743)', () => {
  const conv = makeConversation({ peerHash: 'abcd1234' });

  it('hides block controls for a read-only viewer', () => {
    render(<ReticulumDmsView {...baseProps} conversations={[conv]} activePeerHash="abcd1234" />);
    expect(screen.queryByTestId('reticulum-dms-block-conversation')).toBeNull();
    expect(screen.queryByTestId('reticulum-dms-block')).toBeNull();
  });

  it('blocks from the conversation row after a confirm step', async () => {
    const onBlock = vi.fn().mockResolvedValue(true);
    render(
      <ReticulumDmsView
        {...baseProps}
        conversations={[conv]}
        onDeleteConversation={vi.fn()}
        onHideConversation={vi.fn()}
        onBlockDestination={onBlock}
        onUnblockDestination={vi.fn()}
        blockedHashes={new Set()}
      />,
    );
    fireEvent.click(screen.getByTestId('reticulum-dms-block-conversation'));
    const dialog = screen.getByTestId('reticulum-block-dialog');
    expect(dialog).toHaveTextContent('Future messages from this destination are dropped');
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(onBlock).toHaveBeenCalledWith('abcd1234', { deleteHistory: false }));
    await waitFor(() => expect(screen.queryByTestId('reticulum-block-dialog')).toBeNull());
  });

  it('Cancel closes the dialog without blocking', () => {
    const onBlock = vi.fn();
    render(
      <ReticulumDmsView
        {...baseProps}
        conversations={[conv]}
        activePeerHash="abcd1234"
        onBlockDestination={onBlock}
        onUnblockDestination={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByTestId('reticulum-dms-block'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('reticulum-block-dialog')).toBeNull();
    expect(onBlock).not.toHaveBeenCalled();
  });

  it('shows Unblock and a banner for an open blocked peer', () => {
    const onUnblock = vi.fn().mockResolvedValue(true);
    render(
      <ReticulumDmsView
        {...baseProps}
        activePeerHash="ABCD1234"
        onBlockDestination={vi.fn()}
        onUnblockDestination={onUnblock}
        blockedHashes={new Set(['abcd1234'])}
      />,
    );
    expect(screen.getByTestId('reticulum-dms-blocked-banner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('reticulum-dms-unblock'));
    expect(onUnblock).toHaveBeenCalledWith('ABCD1234');
  });
});
