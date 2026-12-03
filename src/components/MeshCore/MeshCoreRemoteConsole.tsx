/**
 * MeshCoreRemoteConsole
 *
 * Interactive remote-administration console for a single MeshCore contact
 * (Repeater or Room Server). Mounted by MeshCoreContactDetailPanel when
 * the user has `remote_admin:write` on the source.
 *
 * Responsibilities owned here (vs. CliConsoleBody, the shared primitive):
 *  - Login modal (manual login + "remember password" checkbox).
 *  - Capability fetch — disables remember when SESSION_SECRET is auto-
 *    generated.
 *  - Auto-login on mount when a non-rotated stored credential exists.
 *  - KEY_ROTATED banner + "Forget stored password" action.
 *  - Stats panel mounting (only once logged in).
 *  - Remembered sessions (#5785): on mount it asks the server (DB only, no
 *    airtime) whether a login to this node is remembered. If so, "Resume
 *    session" enables the console with ZERO radio traffic. "Log out" forgets
 *    the remembered session. Still never logs in on its own.
 *  - Granted role (#6682): the login reply says whether the node made us an
 *    admin. A guest or read-only login (firmware 1.19 `ro.password`) cannot
 *    run CLI commands, so the console, settings, firmware update and ACL
 *    sections are hidden or disabled with a note instead of timing out.
 *
 * Wire model: see meshcoreCredentialStore + POST /admin/login-with-saved
 * for the security invariant that the saved plaintext password never
 * leaves the server process.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MeshCoreActions, MeshCoreRemoteAdminSession } from './hooks/useMeshCore';
import { MeshCoreRemoteStatsPanel } from './MeshCoreRemoteStatsPanel';
import { MeshCoreAclManager } from './MeshCoreAclManager';
import { CliConsoleBody, type ActionCommand, type CliConsoleBodyHandle, type CliRunResult } from './CliConsoleBody';
import { MeshCoreFirmwareUpdateSection } from './MeshCoreFirmwareUpdateSection';
import { useSource } from '../../contexts/SourceContext';
import { MeshCoreLoginProgress } from './MeshCoreLoginProgress';
import { useMeshCoreLoginProgress } from './hooks/useMeshCoreLoginProgress';
import './MeshCoreRemoteConsole.css';
import styles from './MeshCoreRemoteConsole.module.css';
import { UiIcon } from '../icons';
import { PasswordField } from '../shared/config/PasswordField';
import { MeshCoreRemoteSettingsSection } from './MeshCoreRemoteSettingsSection';
import { MeshCoreRoomGuestHint } from './MeshCoreRoomGuestHint';
import type { LoraParams } from '../../utils/loraAirtime';
import { isMeshcoreNonAdminRole, type MeshCoreLoginRole } from '../../utils/meshcoreLoginRole';

/**
 * Quick-action catalog for remote Repeater / Room Server contacts.
 * Clicking a button pre-fills the command input — it does NOT auto-send,
 * so the user can edit before pressing Send and danger commands route
 * through the typed-name confirmation modal naturally.
 *
 * No `stats` entry: there is no bare `stats` verb in the firmware's CLI —
 * only `stats-core`/`stats-radio`/`stats-packets`, all serial-only (same
 * class of restriction as `get acl`, see MESHCORE_REMOTE_ADMIN.md). The
 * working equivalent for a remote node is `MeshCoreRemoteStatsPanel` below,
 * which fetches via the binary SendStatusReq instead of CLI text (#4026).
 */
const REMOTE_ACTION_CATALOG: ActionCommand[] = [
  { key: 'ver',       labelKey: 'meshcore.remoteConsole.action.ver',       defaultLabel: 'Version',  command: 'ver' },
  { key: 'neighbors', labelKey: 'meshcore.remoteConsole.action.neighbors', defaultLabel: 'Neighbors', command: 'neighbors' },
  { key: 'discover_neighbors', labelKey: 'meshcore.remoteConsole.action.discover_neighbors', defaultLabel: 'Discover neighbors', command: 'discover.neighbors' },
  { key: 'clock',     labelKey: 'meshcore.remoteConsole.action.clock',     defaultLabel: 'Clock',    command: 'clock' },
  { key: 'clock_sync', labelKey: 'meshcore.remoteConsole.action.clock_sync', defaultLabel: 'Sync clock', command: 'clock sync' },
  { key: 'advert',    labelKey: 'meshcore.remoteConsole.action.advert',    defaultLabel: 'Send advert', command: 'advert' },
  { key: 'reboot',    labelKey: 'meshcore.remoteConsole.action.reboot',    defaultLabel: 'Reboot',   command: 'reboot', danger: true },
];

interface CapabilitySnapshot {
  canRemember: boolean;
  reason?: string;
  rotatedCount: number;
  rotated: Array<{ publicKey: string; name: string | null }>;
  stored: Array<{ publicKey: string; name: string | null }>;
}

interface MeshCoreRemoteConsoleProps {
  /** Full 64-char hex public key of the target contact. */
  publicKey: string;
  /** Display name (for log lines and the danger-confirm modal). */
  contactName: string;
  actions: Pick<
    MeshCoreActions,
    | 'loginRemote'
    | 'loginRemoteWithSaved'
    | 'getLoginProgress'
    | 'cancelLogin'
    | 'sendCliCommand'
    | 'getRemoteAdminCapability'
    | 'forgetRemoteCredential'
    | 'getRemoteStatus'
    | 'getRemoteAdminSession'
    | 'logoutRemote'
  > & Partial<Pick<MeshCoreActions, 'readRemoteSettings' | 'saveRemoteSettings'>>;
  /** Hops to the node, or null when no path is known (#6256: sizes the settings cost line). */
  pathHops?: number | null;
  /** This source's radio, for the settings airtime estimate (#6256). */
  radio?: Partial<LoraParams> | null;
  /** True when this MeshCore source is in strict receive-only mode (#4547
   *  Phase 2). Threaded to MeshCoreRemoteStatsPanel; WP3 wires the actual
   *  gating of the login buttons, the console body, and the ACL form. */
  receiveOnly?: boolean;
  /** True when the node is known NOT to be in the companion's own contact
   *  list (#5349). The radio cannot send a login, status request, or CLI
   *  command to it, so those controls are disabled with an explanation. */
  notOnDevice?: boolean;
  /** True when the contact is a Repeater (advType===2). `discover.neighbors`
   *  is simple_repeater-only firmware, so the quick action is only offered
   *  for Repeaters and hidden for Room Servers (#3351). */
  isRepeater?: boolean;
}

export const MeshCoreRemoteConsole: React.FC<MeshCoreRemoteConsoleProps> = ({
  publicKey,
  contactName,
  actions,
  receiveOnly = false,
  notOnDevice = false,
  isRepeater = false,
  pathHops = null,
  radio = null,
}) => {
  const { t } = useTranslation();
  const { sourceId } = useSource();
  // Controls that make the radio address this node are unavailable when
  // receive-only is on OR the radio doesn't hold the node (#5349).
  const blocked = receiveOnly || notOnDevice;
  const blockedTitle = receiveOnly
    ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.')
    : notOnDevice
      ? t('meshcore.not_on_device.control_tooltip', "This node is not in the radio's contact list. Add it to the radio first.")
      : undefined;
  const [capability, setCapability] = useState<CapabilitySnapshot | null>(null);
  const [loggedIn, setLoggedIn] = useState(false);
  const [showLogin, setShowLogin] = useState(false);
  const [loginPassword, setLoginPassword] = useState('');
  const [rememberPassword, setRememberPassword] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  // Remembered login on the server (#5785), and whether the console is
  // running on it (resumed, not freshly logged in).
  const [session, setSession] = useState<MeshCoreRemoteAdminSession | null>(null);
  const [resumed, setResumed] = useState(false);
  // The role the node granted on our last login here, null when unknown
  // (legacy firmware, or a resumed session, which is admin-only) (#6682).
  const [role, setRole] = useState<MeshCoreLoginRole | null>(null);
  // Live "attempt n of 3" progress + cancel for the login in flight (#5400).
  const { progress: loginProgressState, run: runLogin, cancel: cancelLoginAttempt } = useMeshCoreLoginProgress(actions);

  // Imperative handle into the body — used to push "Logged in" info
  // lines into the transcript without lifting transcript state.
  const bodyRef = useRef<CliConsoleBodyHandle | null>(null);
  // #4943: the latest `start ota` result, however it was sent, for the
  // Firmware update section's next steps.
  const [otaResult, setOtaResult] = useState<CliRunResult | null>(null);
  const handleCommandResult = useCallback((cmd: string, result: CliRunResult) => {
    if (/^\s*start\s+ota\b/i.test(cmd)) setOtaResult(result);
  }, []);

  // Reset auth state when the targeted contact changes — a stale "logged
  // in" badge against the wrong contact would be actively misleading.
  useEffect(() => {
    setLoggedIn(false);
    setShowLogin(false);
    setLoginPassword('');
    setRememberPassword(false);
    setLoginError(null);
    setSession(null);
    setResumed(false);
    setRole(null);
    // #4943: another node's `start ota` reply must not show on this one.
    setOtaResult(null);
  }, [publicKey]);

  const refreshCapability = useCallback(async () => {
    const cap = await actions.getRemoteAdminCapability();
    setCapability(cap);
    return cap;
  }, [actions]);

  // On mount (and on contact change): fetch the credential capability so the
  // UI can show whether a saved password exists. This is a local server/DB
  // lookup — NO radio airtime. We intentionally do NOT auto-login: logging in
  // costs airtime, so it's an explicit user action (the "Log in with saved
  // password" button below).
  useEffect(() => {
    void refreshCapability();
  }, [publicKey, refreshCapability]);

  // Remembered session (#5785): a server/DB lookup, NO radio airtime. A
  // failure just means "nothing to resume".
  const refreshSession = useCallback(async () => {
    try {
      setSession(await actions.getRemoteAdminSession(publicKey));
    } catch {
      setSession(null);
    }
  }, [actions, publicKey]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  // Human text for a failed login. `no_reply` and `rejected` get their own
  // wording: "Login failed" hid whether to check the password or the link.
  const loginFailureText = useCallback(
    (result: { error?: string; reason?: string; attempts?: number }) => {
      if (result.reason === 'no_reply') {
        return t('meshcore.remoteConsole.login_no_reply', 'No reply from {{name}} after {{count}} attempts', {
          name: contactName,
          count: result.attempts ?? 3,
        });
      }
      if (result.reason === 'rejected') {
        return t('meshcore.remoteConsole.login_rejected', '{{name}} refused the password', { name: contactName });
      }
      return result.error || t('meshcore.remoteConsole.login_failed', 'Login failed');
    },
    [contactName, t],
  );

  // What a non-admin login can and cannot do here (#6682). The node runs CLI
  // text only from an admin and drops the rest with no reply.
  const roleNoteText = useCallback(
    (r: Exclude<MeshCoreLoginRole, 'admin'>) => {
      if (r === 'read_only') {
        return t(
          'meshcore.remoteConsole.role_note_read_only',
          '{{name}} logged you in read-only. Status, telemetry and neighbours work, but the node ignores CLI commands and settings changes from this login. Log in again with the admin password to make changes.',
          { name: contactName },
        );
      }
      if (r === 'read_write') {
        return t(
          'meshcore.remoteConsole.role_note_read_write',
          '{{name}} logged you in without admin rights. The node ignores CLI commands and settings changes from this login. Log in again with the admin password to make changes.',
          { name: contactName },
        );
      }
      return t(
        'meshcore.remoteConsole.role_note_guest',
        '{{name}} logged you in as a guest. Status works, but the node ignores CLI commands and settings changes from this login. Log in again with the admin password to make changes.',
        { name: contactName },
      );
    },
    [contactName, t],
  );

  const handleLoginCancelled = useCallback(() => {
    setShowLogin(false);
    setLoginPassword('');
    setLoginError(null);
    bodyRef.current?.appendInfo(t('meshcore.remoteConsole.login_cancelled', 'Login cancelled'));
    // A reply may have raced the cancel on the server; re-read the saved
    // password state rather than assume.
    void refreshCapability();
  }, [refreshCapability, t]);

  // Cancel in the modal: before sending it just closes; while a login is in
  // flight it also stops further attempts (the progress line takes over
  // until the server confirms).
  const handleModalCancel = useCallback(() => {
    if (loginBusy) {
      void cancelLoginAttempt();
    }
    setShowLogin(false);
  }, [cancelLoginAttempt, loginBusy]);

  const handleLogin = useCallback(async () => {
    setLoginBusy(true);
    setLoginError(null);
    const { value: result, cancelledByUser } = await runLogin((requestId) =>
      actions.loginRemote(publicKey, loginPassword, rememberPassword, { requestId }),
    );
    setLoginBusy(false);
    if (cancelledByUser || result.cancelled) {
      handleLoginCancelled();
      return;
    }
    if (!result.success) {
      setLoginError(
        result.code === 'CREDENTIAL_PERSISTENCE_DISABLED'
          ? result.reason || result.error || t('meshcore.remoteConsole.persistence_disabled', 'Saving credentials is disabled')
          : loginFailureText(result),
      );
      return;
    }
    setLoggedIn(true);
    setResumed(false);
    setRole(result.role ?? null);
    setShowLogin(false);
    setLoginPassword('');
    void refreshSession();
    bodyRef.current?.appendInfo(
      result.persisted
        ? t('meshcore.remoteConsole.login_success_persisted', 'Logged in — password saved on this server')
        : t('meshcore.remoteConsole.login_success', 'Logged in'),
    );
    if (isMeshcoreNonAdminRole(result.role)) bodyRef.current?.appendInfo(roleNoteText(result.role));
    void refreshCapability();
  }, [actions, handleLoginCancelled, loginFailureText, loginPassword, publicKey, roleNoteText, runLogin, refreshCapability, refreshSession, rememberPassword, t]);

  // On-demand login using the saved password (one click, no re-typing). This
  // is the only place the saved credential is used from the console, and only
  // when the user explicitly asks — never automatically.
  const handleLoginWithSaved = useCallback(async () => {
    setLoginBusy(true);
    setLoginError(null);
    const { value: result, cancelledByUser } = await runLogin((requestId) =>
      actions.loginRemoteWithSaved(publicKey, { requestId }),
    );
    setLoginBusy(false);
    if (cancelledByUser || result.cancelled) {
      handleLoginCancelled();
      return;
    }
    if (result.success) {
      setLoggedIn(true);
      setResumed(false);
      setRole(result.role ?? null);
      bodyRef.current?.appendInfo(
        t('meshcore.remoteConsole.login_success_saved', 'Logged in with saved password'),
      );
      if (isMeshcoreNonAdminRole(result.role)) bodyRef.current?.appendInfo(roleNoteText(result.role));
      void refreshCapability();
      void refreshSession();
      return;
    }
    if (result.code === 'CREDENTIAL_KEY_ROTATED') {
      void refreshCapability();
    }
    // A refused password also drops the remembered session server-side.
    if (result.reason === 'rejected') void refreshSession();
    setLoginError(loginFailureText(result));
  }, [actions, handleLoginCancelled, loginFailureText, publicKey, refreshCapability, refreshSession, roleNoteText, runLogin, t]);

  // Resume the remembered session (#5785): no packet is sent. The node keeps
  // us in its ACL until it is evicted or wiped; if it has dropped us, the
  // first command times out and the transcript says to log in again.
  const handleResume = useCallback(() => {
    setLoggedIn(true);
    setResumed(true);
    setRole(null);
    setLoginError(null);
    bodyRef.current?.appendInfo(
      t('meshcore.remoteConsole.session_resumed', 'Resumed the saved session. Nothing was sent to the node.'),
    );
  }, [t]);

  // Log out (#5785): forget the remembered session on the server. Sends
  // nothing to the node; the next use logs in again.
  const handleLogout = useCallback(async () => {
    const ok = await actions.logoutRemote(publicKey);
    if (ok) {
      setLoggedIn(false);
      setResumed(false);
      setRole(null);
    }
    bodyRef.current?.appendInfo(
      ok
        ? t('meshcore.remoteConsole.logged_out', 'Logged out. The next use will log in again.')
        : t('meshcore.remoteConsole.logout_failed', 'Failed to log out'),
    );
    void refreshSession();
  }, [actions, publicKey, refreshSession, t]);

  const handleForgetCredential = useCallback(async () => {
    const ok = await actions.forgetRemoteCredential(publicKey);
    bodyRef.current?.appendInfo(
      ok
        ? t('meshcore.remoteConsole.credential_forgotten', 'Stored password forgotten')
        : t('meshcore.remoteConsole.credential_forget_failed', 'Failed to forget stored password'),
    );
    void refreshCapability();
    // Forgetting the password also forgets the remembered session.
    void refreshSession();
  }, [actions, publicKey, refreshCapability, refreshSession, t]);

  const isRotatedForThisContact =
    capability?.rotated.some((r) => r.publicKey.toLowerCase() === publicKey.toLowerCase()) ?? false;

  // A usable saved password exists for this contact (stored and decryptable —
  // i.e. not key-rotated). Drives the "✓ Saved password" indicator and the
  // one-click login button.
  const hasSavedCredential =
    (capability?.stored.some((s) => s.publicKey.toLowerCase() === publicKey.toLowerCase()) ?? false) &&
    !isRotatedForThisContact;

  const canResume = !loggedIn && session?.active === true;
  // Logged in, but the node granted less than admin: no CLI, no writes.
  const nonAdmin = loggedIn && isMeshcoreNonAdminRole(role);
  const roleChipText = role === 'read_only'
    ? t('meshcore.remoteConsole.session_active_read_only', 'Session active (read-only)')
    : role === 'guest'
      ? t('meshcore.remoteConsole.session_active_guest', 'Session active (guest)')
      : role === 'read_write'
        ? t('meshcore.remoteConsole.session_active_not_admin', 'Session active (not admin)')
        : t('meshcore.remoteConsole.session_active', 'Session active');
  const nonAdminPlaceholder = t(
    'meshcore.remoteConsole.cli_needs_admin',
    'CLI commands need an admin login. Log in again with the admin password.',
  );
  const sessionWhen = session?.loggedInAt ? new Date(session.loggedInAt).toLocaleString() : null;

  const loginAgainButton = (
    <button
      type="button"
      className="mrc-btn-secondary"
      onClick={() => {
        setLoginError(null);
        if (hasSavedCredential) void handleLoginWithSaved();
        else setShowLogin(true);
      }}
      disabled={loginBusy || blocked}
      title={blockedTitle}
    >
      {loginBusy
        ? t('meshcore.remoteConsole.logging_in', 'Logging in…')
        : t('meshcore.remoteConsole.login_again_button', 'Log in again')}
    </button>
  );

  const runCommand = useCallback(
    (text: string, opts?: { confirm?: boolean }) => actions.sendCliCommand(publicKey, text, opts),
    [actions, publicKey],
  );

  // `discover.neighbors` is simple_repeater-only firmware, so drop it for
  // Room Servers (#3351). Everything else is shared by both device types.
  const actionCatalog = useMemo(
    () => isRepeater ? REMOTE_ACTION_CATALOG : REMOTE_ACTION_CATALOG.filter(a => a.key !== 'discover_neighbors'),
    [isRepeater],
  );

  return (
    <section className="meshcore-remote-console" aria-label={t('meshcore.remoteConsole.title', 'Remote administration')}>
      <header className="mrc-header">
        <h3 className="mrc-title">
          {t('meshcore.remoteConsole.title', 'Remote administration')}
        </h3>
        <div className="mrc-status">
          {loggedIn ? (
            <span className="mrc-status-chip mrc-status-ok">
              {roleChipText}
            </span>
          ) : canResume ? (
            <span className="mrc-status-chip mrc-status-saved">
              <UiIcon name="check" size={14} /> {t('meshcore.remoteConsole.session_saved', 'Saved session')}
            </span>
          ) : hasSavedCredential ? (
            <span className="mrc-status-chip mrc-status-saved">
              <UiIcon name="check" size={14} /> {t('meshcore.remoteConsole.saved_password', 'Saved password')}
            </span>
          ) : (
            <span className="mrc-status-chip mrc-status-idle">
              {t('meshcore.remoteConsole.not_logged_in', 'Not logged in')}
            </span>
          )}
        </div>
      </header>

      {isRotatedForThisContact && (
        <div className="mrc-banner mrc-banner-warn" role="status">
          <strong>{t('meshcore.remoteConsole.rotated_banner_title', 'Saved password unreadable')}</strong>
          <p>
            {t(
              'meshcore.remoteConsole.rotated_banner_body',
              'The saved password for this node was encrypted with a previous SESSION_SECRET and can no longer be decrypted. Re-enter the password to continue, or forget the stored copy.',
            )}
          </p>
          <button type="button" className="mrc-link-btn" onClick={handleForgetCredential}>
            {t('meshcore.remoteConsole.forget_credential', 'Forget stored password')}
          </button>
        </div>
      )}

      {notOnDevice && (
        <div className="mrc-banner mrc-banner-warn" role="status">
          {t(
            'meshcore.not_on_device.console_banner',
            "The radio can't log in to this node: it is not in the radio's contact list. Add it to the radio first.",
          )}
        </div>
      )}

      {capability && !capability.canRemember && (
        <div className="mrc-banner mrc-banner-info" role="status">
          {t('meshcore.remoteConsole.persistence_disabled_hint', 'Saving passwords is disabled. ')}
          <span className="mrc-muted">{capability.reason}</span>
        </div>
      )}

      <div className="mrc-actions">
        {loggedIn ? (
          <>
            {/* On a resumed session the node may have dropped us: offer a
                fresh login without logging out first. */}
            {resumed && loginAgainButton}
            {/* A non-admin login (#6682): offer the admin login. Opens the
                password prompt even with a saved password, which may be the
                very one that granted less. */}
            {nonAdmin && (
              <button
                type="button"
                className="mrc-btn-primary"
                onClick={() => {
                  setLoginError(null);
                  setShowLogin(true);
                }}
                disabled={loginBusy || blocked}
                title={blockedTitle}
              >
                {t('meshcore.remoteConsole.login_as_admin', 'Log in as admin')}
              </button>
            )}
            <button type="button" className="mrc-btn-secondary" onClick={() => void handleLogout()}>
              <UiIcon name="power" size={14} /> {t('meshcore.remoteConsole.logout_button', 'Log out')}
            </button>
            <button type="button" className="mrc-btn-secondary" onClick={handleForgetCredential}>
              {t('meshcore.remoteConsole.forget_credential', 'Forget stored password')}
            </button>
          </>
        ) : canResume ? (
          <>
            <button
              type="button"
              className="mrc-btn-primary"
              onClick={handleResume}
              disabled={loginBusy || blocked}
              title={blockedTitle}
            >
              <UiIcon name="play" size={14} /> {t('meshcore.remoteConsole.resume_button', 'Resume session')}
            </button>
            {loginAgainButton}
          </>
        ) : hasSavedCredential ? (
          <>
            <button
              type="button"
              className="mrc-btn-primary"
              onClick={() => void handleLoginWithSaved()}
              disabled={loginBusy || blocked}
              title={blockedTitle}
            >
              {loginBusy
                ? t('meshcore.remoteConsole.logging_in', 'Logging in…')
                : t('meshcore.remoteConsole.login_with_saved_button', 'Log in with saved password')}
            </button>
            <button
              type="button"
              className="mrc-btn-secondary"
              onClick={() => setShowLogin(true)}
              disabled={loginBusy || blocked}
              title={blockedTitle}
            >
              {t('meshcore.remoteConsole.login_different', 'Use a different password')}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="mrc-btn-primary"
            onClick={() => {
              setLoginError(null);
              setShowLogin(true);
            }}
            disabled={loginBusy || blocked}
            title={blockedTitle}
          >
            {t('meshcore.remoteConsole.login_button', 'Log in to {{name}}', { name: contactName })}
          </button>
        )}
      </div>

      {canResume && (
        <p className={styles.sessionNote}>
          {sessionWhen
            ? t('meshcore.remoteConsole.session_note', 'Logged in {{when}}. Resuming sends nothing; the node keeps the login until it drops it.', { when: sessionWhen })
            : t('meshcore.remoteConsole.session_note_no_time', 'Resuming sends nothing; the node keeps the login until it drops it.')}
        </p>
      )}

      {loginProgressState && !showLogin && (
        <MeshCoreLoginProgress progress={loginProgressState} onCancel={() => void cancelLoginAttempt()} />
      )}
      {loginError && !showLogin && !loginProgressState && (
        <div className="mrc-banner mrc-banner-warn" role="alert">{loginError}</div>
      )}

      {loggedIn && isMeshcoreNonAdminRole(role) && (
        <div className="mrc-banner mrc-banner-info" role="status">
          {roleNoteText(role)}
        </div>
      )}

      {loggedIn && (
        <MeshCoreRemoteStatsPanel
          publicKey={publicKey}
          fetchStatus={actions.getRemoteStatus}
          receiveOnly={receiveOnly}
        />
      )}

      {loggedIn && !nonAdmin && actions.readRemoteSettings && actions.saveRemoteSettings && (
        <MeshCoreRemoteSettingsSection
          publicKey={publicKey}
          deviceType={isRepeater ? 'repeater' : 'room'}
          actions={{ readRemoteSettings: actions.readRemoteSettings, saveRemoteSettings: actions.saveRemoteSettings }}
          pathHops={pathHops}
          radio={radio}
          disabled={blocked}
        />
      )}

      {loggedIn && !nonAdmin && (
        <MeshCoreFirmwareUpdateSection
          sourceId={sourceId ?? null}
          deviceType={isRepeater ? 'repeater' : 'room'}
          disabled={blocked}
          result={otaResult}
          onStart={() => bodyRef.current?.requestConfirm('start ota')}
        />
      )}

      <CliConsoleBody
        ref={bodyRef}
        onCommandResult={handleCommandResult}
        targetId={publicKey}
        targetName={contactName}
        history={sourceId ? { sourceId, target: publicKey } : undefined}
        runCommand={runCommand}
        actionCatalog={loggedIn && !nonAdmin ? actionCatalog : []}
        disabled={!loggedIn || blocked || nonAdmin}
        disabledPlaceholder={blockedTitle ?? (nonAdmin ? nonAdminPlaceholder : undefined)}
        timeoutHint={
          resumed
            ? t('meshcore.remoteConsole.resumed_timeout_hint', 'No reply. If the node rebooted or dropped the session, log in again.')
            : undefined
        }
      />

      {loggedIn && !nonAdmin && <MeshCoreAclManager bodyRef={bodyRef} disabled={receiveOnly} />}

      {showLogin && (
        <div
          className="mrc-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mrc-login-title"
          onClick={() => !loginBusy && setShowLogin(false)}
        >
          <div className="mrc-modal" onClick={(e) => e.stopPropagation()}>
            <h4 id="mrc-login-title">
              {t('meshcore.remoteConsole.login_modal_title', 'Log in to {{name}}', { name: contactName })}
            </h4>
            <label className="mrc-modal-label">
              {t('meshcore.remoteConsole.password_label', 'Password')}
              <PasswordField
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                name="meshcore-node-password"
                noAutofill
                autoFocus
                disabled={loginBusy}
                className="mrc-input"
              />
            </label>
            {isRepeater ? (
              <p className="mrc-modal-hint">
                {t(
                  'meshcore.remoteConsole.password_hint_tiers',
                  'Admin password: full control. Read-only password (firmware 1.19 and newer, when the node has one): status and telemetry, no commands or changes. Guest password, or blank: guest access.',
                )}
              </p>
            ) : (
              <>
                <MeshCoreRoomGuestHint
                  className="mrc-modal-hint"
                  onUseDefault={setLoginPassword}
                  disabled={loginBusy}
                />
                <p className="mrc-modal-hint">
                  {t(
                    'meshcore.remoteConsole.admin_password_hint',
                    'Admin commands require the node’s configured admin password.',
                  )}
                </p>
              </>
            )}
            <label
              className={`mrc-modal-checkbox${capability && !capability.canRemember ? ' mrc-disabled' : ''}`}
              title={capability && !capability.canRemember ? capability.reason : undefined}
            >
              <input
                type="checkbox"
                checked={rememberPassword}
                disabled={!capability?.canRemember || loginBusy}
                onChange={(e) => setRememberPassword(e.target.checked)}
              />
              {t('meshcore.remoteConsole.remember_password', 'Remember this password on the server')}
            </label>
            {loginProgressState && (
              <MeshCoreLoginProgress progress={loginProgressState} onCancel={handleModalCancel} />
            )}
            {loginError && <div className="mrc-modal-error">{loginError}</div>}
            <div className="mrc-modal-actions">
              <button
                type="button"
                className="mrc-btn-secondary"
                onClick={handleModalCancel}
              >
                {t('meshcore.remoteConsole.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                className="mrc-btn-primary"
                onClick={() => void handleLogin()}
                disabled={loginBusy || blocked}
                title={blockedTitle}
              >
                {loginBusy
                  ? t('meshcore.remoteConsole.logging_in', 'Logging in…')
                  : t('meshcore.remoteConsole.login_confirm', 'Log in')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
