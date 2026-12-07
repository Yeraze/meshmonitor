/**
 * @vitest-environment jsdom
 *
 * ReticulumPage — starting a conversation from Destinations (#6710): the
 * row action switches to the DM view and loads that peer, and is offered
 * only to viewers holding messages:write on this source.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

const state = vi.hoisted(() => ({
  canWrite: true,
  hasPermission: null as null | ((resource: string, action: string, opts?: { sourceId?: string }) => boolean),
  loadConversation: null as null | ((hash: string) => Promise<void>),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({
    authStatus: { authenticated: true, user: { isAdmin: false } },
    hasPermission: state.hasPermission,
  }),
}));
vi.mock('../../hooks/usePushNotificationNavigation', () => ({
  usePushNotificationNavigation: () => ({ pendingNavigation: null, clearPendingNavigation: vi.fn() }),
}));

vi.mock('./hooks/useReticulum', () => ({
  useReticulum: () => ({
    status: { connected: true, mode: 'own', destinationCount: 0, interfaceCount: 0 },
    destinations: [],
    interfaces: [],
    loading: false,
    error: null,
    refresh: vi.fn(),
    toggleFavorite: vi.fn(),
    conversations: [],
    blockedDestinations: [],
    blockDestination: vi.fn(),
    unblockDestination: vi.fn(),
    conversationsLoading: false,
    activePeerHash: null,
    messages: [],
    messagesLoading: false,
    hasMoreMessages: false,
    loadConversation: state.loadConversation,
    loadMoreMessages: vi.fn(),
    sendMessage: vi.fn(),
    sendFailure: null,
    identity: null,
    paths: [],
    probeResult: null,
    probingHash: null,
    probe: vi.fn(),
    remoteStatus: null,
    remoteStatusLoading: false,
    queryRemoteStatus: vi.fn(),
  }),
}));

vi.mock('./ReticulumSubToolbar', () => ({ ReticulumSubToolbar: () => null }));
vi.mock('./ReticulumDestinationsView', () => ({
  ReticulumDestinationsView: (props: { onStartConversation?: (hash: string) => void }) => (
    <div data-testid="destinations">
      {props.onStartConversation && (
        <button type="button" onClick={() => props.onStartConversation?.('ab'.repeat(16))}>message</button>
      )}
    </div>
  ),
}));
vi.mock('./ReticulumDmsView', () => ({
  ReticulumDmsView: (props: { canStartConversation?: boolean }) => (
    <div data-testid="dms" data-can-start={String(!!props.canStartConversation)} />
  ),
}));
vi.mock('./ReticulumInterfacesView', () => ({ ReticulumInterfacesView: () => null }));
vi.mock('./ReticulumInfoView', () => ({ ReticulumInfoView: () => null }));
vi.mock('./ReticulumSettingsView', () => ({ ReticulumSettingsView: () => null }));
vi.mock('./ReticulumMap', () => ({ ReticulumMap: () => null }));
vi.mock('./ReticulumConfigurationView', () => ({ ReticulumConfigurationView: () => null }));
vi.mock('./ReticulumPathsView', () => ({ ReticulumPathsView: () => null }));

import { ReticulumPage } from './ReticulumPage';

describe('ReticulumPage — start a conversation (#6710)', () => {
  beforeEach(() => {
    localStorage.clear();
    state.canWrite = true;
    state.hasPermission = vi.fn((resource: string, action: string, opts?: { sourceId?: string }) => (
      state.canWrite && resource === 'messages' && action === 'write' && opts?.sourceId === 'src-1'
    ));
    state.loadConversation = vi.fn().mockResolvedValue(undefined);
  });

  it('switches to the DM view and loads the chosen peer', () => {
    render(<ReticulumPage baseUrl="" sourceId="src-1" />);
    fireEvent.click(screen.getByText('message'));
    expect(screen.getByTestId('dms')).toBeInTheDocument();
    expect(screen.getByTestId('dms').dataset.canStart).toBe('true');
    expect(state.loadConversation).toHaveBeenCalledWith('ab'.repeat(16));
  });

  it('checks messages:write on this source and hides the action without it', () => {
    state.canWrite = false;
    render(<ReticulumPage baseUrl="" sourceId="src-1" />);
    expect(state.hasPermission).toHaveBeenCalledWith('messages', 'write', { sourceId: 'src-1' });
    expect(screen.getByTestId('destinations')).toBeInTheDocument();
    expect(screen.queryByText('message')).toBeNull();
  });
});
