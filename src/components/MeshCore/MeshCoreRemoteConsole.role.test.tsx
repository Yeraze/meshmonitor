/**
 * @vitest-environment jsdom
 *
 * MeshCoreRemoteConsole — the role the node granted (#6682).
 *
 * A read-only (firmware 1.19 `ro.password`) or guest login cannot run CLI
 * commands on the node, so the console disables the CLI, hides settings,
 * firmware update and the ACL form, and says why. An admin login, or a
 * legacy reply with no role, keeps everything.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MeshCoreRemoteConsole } from './MeshCoreRemoteConsole';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  const t = (key: string, fallback?: string | Record<string, unknown>, opts?: Record<string, unknown>) => {
    if (typeof fallback === 'string') {
      return fallback.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(opts?.[k] ?? ''));
    }
    return key;
  };
  return createReactI18nextMock(t);
});

vi.mock('./MeshCoreRemoteStatsPanel', () => ({
  MeshCoreRemoteStatsPanel: () => <div data-testid="stats-panel" />,
}));
vi.mock('./MeshCoreAclManager', () => ({
  MeshCoreAclManager: () => <div data-testid="acl-manager" />,
}));
vi.mock('./MeshCoreFirmwareUpdateSection', () => ({
  MeshCoreFirmwareUpdateSection: () => <div data-testid="firmware-section" />,
}));
vi.mock('./MeshCoreRemoteSettingsSection', () => ({
  MeshCoreRemoteSettingsSection: () => <div data-testid="settings-section" />,
}));
vi.mock('./CliConsoleBody', () => ({
  CliConsoleBody: (props: { disabled?: boolean; disabledPlaceholder?: string; actionCatalog?: unknown[] }) => (
    <div
      data-testid="cli-console-body"
      data-disabled={String(!!props.disabled)}
      data-placeholder={props.disabledPlaceholder ?? ''}
      data-actions={String(props.actionCatalog?.length ?? 0)}
    />
  ),
}));

const PK = 'f'.repeat(64);

function makeActions(role: string | undefined) {
  return {
    loginRemote: vi.fn(),
    loginRemoteWithSaved: vi.fn().mockResolvedValue({ success: true, usedStored: true, role }),
    getLoginProgress: vi.fn().mockResolvedValue(null),
    cancelLogin: vi.fn(),
    sendCliCommand: vi.fn(),
    getRemoteAdminCapability: vi.fn().mockResolvedValue({
      canRemember: true, rotatedCount: 0, rotated: [], stored: [{ publicKey: PK, name: 'Hill' }],
    }),
    forgetRemoteCredential: vi.fn().mockResolvedValue(true),
    getRemoteStatus: vi.fn(),
    getRemoteAdminSession: vi.fn().mockResolvedValue({ active: false, loggedInAt: null, isAdmin: null, reason: 'none' }),
    logoutRemote: vi.fn().mockResolvedValue(true),
    readRemoteSettings: vi.fn(),
    saveRemoteSettings: vi.fn(),
  };
}

async function loginWith(role: string | undefined) {
  const actions = makeActions(role);
  render(<MeshCoreRemoteConsole publicKey={PK} contactName="Hill" actions={actions as any} isRepeater />);
  fireEvent.click(await screen.findByText('Log in with saved password'));
  await screen.findByText('Log out');
  return actions;
}

const body = () => screen.getByTestId('cli-console-body');

describe('MeshCoreRemoteConsole — granted role (#6682)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('read-only: CLI disabled with a reason, write sections hidden, stats kept', async () => {
    await loginWith('read_only');
    expect(screen.getByText('Session active (read-only)')).toBeTruthy();
    expect(screen.getAllByText(/logged you in read-only/).length).toBeGreaterThan(0);
    expect(body().getAttribute('data-disabled')).toBe('true');
    expect(body().getAttribute('data-placeholder')).toMatch(/admin login/);
    expect(body().getAttribute('data-actions')).toBe('0');
    expect(screen.queryByTestId('settings-section')).toBeNull();
    expect(screen.queryByTestId('firmware-section')).toBeNull();
    expect(screen.queryByTestId('acl-manager')).toBeNull();
    expect(screen.getByTestId('stats-panel')).toBeTruthy();
    // Offers the admin login, through the password prompt.
    fireEvent.click(screen.getByText('Log in as admin'));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('guest: same restrictions, guest wording', async () => {
    await loginWith('guest');
    expect(screen.getByText('Session active (guest)')).toBeTruthy();
    expect(screen.getAllByText(/logged you in as a guest/).length).toBeGreaterThan(0);
    expect(body().getAttribute('data-disabled')).toBe('true');
    expect(screen.queryByTestId('settings-section')).toBeNull();
  });

  it.each([['admin'], [undefined]])('role %s keeps every section', async (role) => {
    await loginWith(role);
    expect(screen.getByText('Session active')).toBeTruthy();
    expect(body().getAttribute('data-disabled')).toBe('false');
    expect(Number(body().getAttribute('data-actions'))).toBeGreaterThan(0);
    expect(screen.getByTestId('settings-section')).toBeTruthy();
    expect(screen.getByTestId('firmware-section')).toBeTruthy();
    expect(screen.getByTestId('acl-manager')).toBeTruthy();
    expect(screen.queryByText('Log in as admin')).toBeNull();
  });

  it('the login prompt names all three password tiers on a repeater', async () => {
    const actions = makeActions(undefined);
    render(<MeshCoreRemoteConsole publicKey={PK} contactName="Hill" actions={actions as any} isRepeater />);
    fireEvent.click(await screen.findByText('Use a different password'));
    const hint = screen.getByText(/Read-only password/);
    expect(hint.textContent).toMatch(/Admin password/);
    expect(hint.textContent).toMatch(/Guest password/);
  });
});
