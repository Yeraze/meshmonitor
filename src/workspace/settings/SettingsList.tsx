/**
 * A device's settings list (boards b-set-p1-list, 12-06, b-set-d2; note
 * s12n0): PINNED (the user's pins, Task 5.4 adds pinning), ON THE RADIO
 * (Identity, LoRa, Channels, Security, then Device ›, Modules › and
 * Maintenance ›, with the open child listed under its parent) and IN
 * MESHMONITOR. A group the viewer may only look at says "View only".
 *
 * Its search field (Task 5.4) filters this list to the device's categories
 * that match (label and today's section keywords) and offers "Search
 * everywhere", which opens ⌘, settings search with the same words.
 *
 * - `sidebar`: the desktop sidebar in settings mode, headed "← <Device> / Settings".
 * - `page`: the phone list page, headed "‹ Home  <Device>".
 *
 * An admin on a Meshtastic radio picks what the settings configure under the
 * head ("Configuring This radio ▾", Task 5.9). On a remote node the list is
 * that node's (b-set-d6): ON <NODE> with what today's Admin Commands offers
 * there, each category's last Send to node (Sending…, Sent,
 * No reply), and REMOTE ONLY (Node management, Remote console); In
 * MeshMonitor is about this server, so it is not listed.
 */
import { useId, useMemo, useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { UiIcon, type UiIconName } from '../../components/icons';
import { useAuth } from '../../contexts/AuthContext';
import { matchesQuery, tokenize } from '../../components/search/configSearchMatch';
import bar from '../patterns/PhoneBar.module.css';
import { useShellDevices } from '../shell/shellDevices';
import { useIsPhone } from '../shell/useIsPhone';
import { isMac } from './kit/useFieldRegistry';
import { usePins } from './usePins';
import {
  GROUPS,
  categoryById,
  categoryIndex,
  readOnlyFor,
  reticulumFacts,
  resolveSettingsPath,
  type CategoryDef,
} from './categories';
import { useVisibleCategories } from './useVisibleCategories';
import TargetPickerTrigger from './remote/TargetPickerTrigger';
import { meshcoreCategoryKeywords } from '../meshcore/settings/meshcoreSearch';
import { useRemoteEntry } from './remote/remoteTargetStore';
import { useDirtyCategories } from './dirtyCategoriesStore';
import styles from './SettingsList.module.css';

const ICONS: Record<string, UiIconName> = {
  identity: 'identity',
  lora: 'radioSignal',
  channels: 'channels',
  security: 'security',
  device: 'configuration',
  modules: 'package',
  maintenance: 'wrench',
  'mqtt-bridge': 'server',
  'node-display': 'nodes',
  telemetry: 'telemetry',
  notifications: 'notifications',
  'packet-monitor': 'activity',
  'pki-dm': 'key',
  'reliable-pki': 'encrypted',
  data: 'database',
  'coverage-recording': 'radio',
  console: 'terminal',
  // A MeshCore device's pages (Task 7.4, board 8-22).
  name: 'identity',
  location: 'location',
  radio: 'radioSignal',
  'tx-power': 'zap',
  'path-scope': 'route',
  'sender-names': 'users',
  contacts: 'user',
  observer: 'server',
  adverts: 'announcement',
  clock: 'time',
  connection: 'link',
  'receive-only': 'visibilityOff',
  reactions: 'reaction',
  'required-repeaters': 'repeater',
  corescope: 'visibility',
  regions: 'globe',
  display: 'visibility',
  filters: 'filter',
  // A Reticulum device's pages (Task 7.6, board 9-13).
  'lxmf-identity': 'identity',
  rnode: 'radio',
};

interface Row {
  key: string;
  to: string;
  label: string;
  icon: UiIconName;
  tone: 'pin' | 'radio' | 'device' | 'meshmonitor';
  active: boolean;
  chevron: boolean;
  child?: boolean;
  /** The viewer may only look (shown per row when its group is mixed). */
  readOnly: boolean;
  /** Holds queued radio edits: drawn as a dot after the label. */
  dirty?: boolean;
  /** A remote category's last Send to node. */
  status?: { text: string; tone: string };
  /** What the page holds now (a MeshCore device's list page, 8-22). */
  summary?: string;
  /** A short tag after the label (a Reticulum device's "own mode", 9-06). */
  tag?: string;
  /** Leaves the device's settings (a Reticulum device's Global Settings, 9-13). */
  external?: boolean;
}

export interface SettingsListProps {
  sourceId: string;
  sourceName: string;
  sourceType: string;
  variant: 'sidebar' | 'page';
  /** Called after a row is followed (closes the drawer). */
  onNavigate?: () => void;
}

export default function SettingsList({ sourceId, sourceName, sourceType, variant, onNavigate }: SettingsListProps) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { hasPermission, authStatus } = useAuth();
  const remote = useRemoteEntry(sourceId);
  // Today's remote admin: an admin on a Meshtastic radio; remote_admin:write on a MeshCore device (Task 7.3).
  const meshcore = sourceType === 'meshcore';
  // A Reticulum device (Task 7.6): its two pages, RNode radio in own mode only, and one Global Settings link.
  const reticulum = sourceType === 'reticulum';
  const { sources } = useShellDevices();
  const rnsFacts = reticulum ? reticulumFacts(sources.find((s) => s.id === sourceId)?.config) : undefined;
  // A MeshCore device's pages follow its role, which its settings frame reads (Task 7.4).
  const { categories } = useVisibleCategories(sourceId, sourceType, !!remote.node, meshcore ? remote.device ?? undefined : undefined, rnsFacts);
  const canPick = meshcore
    ? hasPermission('remote_admin', 'write', { sourceId })
    : authStatus?.user?.isAdmin === true && sourceType === 'meshtastic_tcp';
  const SENT: Record<string, string> = {
    sending: 'workspace.settings.remote.sent_waiting',
    sent: 'workspace.settings.remote.sent',
    noReply: 'workspace.settings.remote.no_reply',
  };
  const { pins } = usePins();
  const isPhone = useIsPhone();
  const { openSettingsSearch } = useShellDevices();
  const [query, setQuery] = useState('');
  // A query belongs to the page it was typed on: any move to another one (rail, link, Back) ends it.
  useEffect(() => setQuery(''), [pathname]);
  const fieldId = useId();
  const keywords = useMemo(
    () => (meshcore ? meshcoreCategoryKeywords() : new Map(categoryIndex().map((c) => [c.id, c.keywords.join(' ')]))),
    [meshcore],
  );
  const device = `/source/${encodeURIComponent(sourceId)}`;
  const base = `${device}/settings`;
  const rest = pathname.startsWith(`${base}/`) ? pathname.slice(base.length + 1) : '';
  const open = resolveSettingsPath(rest);
  const openGroup = open.group ?? (open.categoryId ? categoryById(open.categoryId)?.group : undefined);
  // This device's definition of an id (a MeshCore page may share a Meshtastic page's id).
  const visible = new Map(categories.map((c) => [c.id, c]));
  // A MeshCore device has no groups: its `maintenance` page reads as Meshtastic's group name.
  const openId = open.categoryId ?? (meshcore ? open.group : undefined);
  const canRemote = hasPermission('remote_admin', 'write', { sourceId });
  const dirty = useDirtyCategories(sourceId);

  const row = (c: CategoryDef, tone: Row['tone'], child = false): Row => ({
    key: c.id,
    to: `${base}/${c.id}`,
    label: t(c.labelKey),
    icon: ICONS[c.id] ?? ICONS[c.group ?? ''] ?? 'settings',
    tone,
    active: openId === c.id,
    chevron: false,
    child,
    readOnly: meshcore && remote.node ? !canRemote : readOnlyFor(c, hasPermission, sourceId),
    status: remote.sent[c.id] ? { text: t(SENT[remote.sent[c.id]]), tone: remote.sent[c.id] } : undefined,
    summary: meshcore && !remote.node ? remote.device?.summaries[c.id] : undefined,
    tag: reticulum && c.id === 'rnode' ? t('workspace.reticulum.settings.own_mode') : undefined,
    dirty: dirty.has(c.id),
  });

  const pinned: Row[] = pins
    .filter((id) => visible.has(id))
    .map((id) => ({ ...row(visible.get(id)!, 'pin'), key: `pin:${id}`, icon: 'favorite', active: false }));

  const radio: Row[] = [];
  // A MeshCore target's pages are all its own: listed under its name (8-06).
  for (const c of categories.filter((c) => c.scope === 'radio' && !c.group && (c.remote !== 'only' || meshcore))) radio.push(row(c, 'radio'));
  for (const g of GROUPS) {
    const children = categories.filter((c) => c.group === g);
    if (children.length === 0) continue;
    const openChild = children.find((c) => c.id === open.categoryId);
    const listedChild = variant === 'sidebar' && openGroup === g ? openChild : undefined;
    radio.push({
      key: g,
      to: `${base}/${g}`,
      label: t(`workspace.settings.group.${g}`),
      icon: ICONS[g],
      tone: 'device',
      active: open.group === g,
      chevron: true,
      readOnly: children.every((c) => readOnlyFor(c, hasPermission, sourceId)),
      // A queued child not listed under the group shows its dot here.
      dirty: children.some((c) => c !== listedChild && dirty.has(c.id)),
    });
    if (listedChild) radio.push(row(listedChild, 'device', true));
  }
  const meshmonitor: Row[] = [
    ...categories.filter((c) => c.scope === 'meshmonitor').map((c) => row(c, 'meshmonitor')),
    // A Reticulum device's other MeshMonitor settings are today's Settings view: one link there.
    ...(reticulum
      ? [{ key: 'global', to: '/server/general', label: t('nav.global_settings'), icon: 'settings', tone: 'meshmonitor', active: false, chevron: false, readOnly: false, external: true } as Row]
      : []),
  ];
  const remoteOnly = meshcore ? [] : categories.filter((c) => c.remote === 'only').map((c) => row(c, 'radio'));
  // Maintenance › closes the list on a remote node, as b-set-d6 draws it.
  const maintenance = remote.node ? radio.findIndex((r) => r.key === 'maintenance') : -1;
  const radioTail = maintenance >= 0 ? radio.splice(maintenance) : [];

  const sidebar = variant === 'sidebar';
  const tokens = tokenize(query);
  const found = categories
    .filter((c) => matchesQuery(`${t(c.labelKey)} ${keywords.get(c.id) ?? ''}`, tokens))
    .map((c) => row(c, c.scope === 'meshmonitor' ? 'meshmonitor' : c.group ? 'device' : 'radio'));
  const placeholder = isPhone ? t('config_search.title') : t('workspace.settings.search.device_placeholder', { device: sourceName });
  const followed = () => {
    setQuery('');
    onNavigate?.();
  };
  const Root = sidebar ? 'div' : 'main';
  return (
    <Root className={styles.frame} data-variant={variant}>
      <div className={sidebar ? styles.head : `${bar.bar} ${styles.head}`}>
        {sidebar ? (
          <Link to={device} className={styles.back} data-testid="settings-back" onClick={onNavigate}>
            <UiIcon name="back" size={20} />
            <span className={styles.headText}>
              <span className={styles.title} title={sourceName}>{sourceName}</span>
              <span className={styles.subtitle}>{t('nav.settings')}</span>
            </span>
          </Link>
        ) : (
          <>
            <Link to={device} className={`${bar.back} ${styles.pageBack}`} data-testid="settings-back">
              <UiIcon name="back" size={22} />
              <span className={bar.label}>{t('workspace.tabs.home')}</span>
            </Link>
            <h1 className={`${bar.title} ${styles.pageTitle}`}>{sourceName}</h1>
          </>
        )}
      </div>
      {canPick && (
        <div className={styles.picker}>
          <TargetPickerTrigger sourceId={sourceId} />
        </div>
      )}
      <div className={styles.search}>
        <UiIcon name="search" size={16} />
        <label htmlFor={fieldId} className={styles.srOnly}>{t('config_search.title')}</label>
        <input
          id={fieldId}
          type="search"
          className={styles.searchInput}
          value={query}
          placeholder={placeholder}
          title={placeholder}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!isPhone && (
          <kbd className={styles.kbd}>
            {t(isMac() ? 'workspace.settings.search.shortcut_mac' : 'workspace.settings.search.shortcut_other')}
          </kbd>
        )}
      </div>
      <nav className={styles.body} aria-label={t('nav.settings')}>
        {tokens.length > 0 ? (
          <>
            {found.length > 0 ? (
              <Section title={t('workspace.settings.categories')} rows={found} sidebar={sidebar} onNavigate={followed} />
            ) : (
              <p className={styles.empty}>{t('config_search.no_sections')}</p>
            )}
            {openSettingsSearch && (
              <button type="button" className={styles.everywhere} onClick={() => openSettingsSearch(query)}>
                <UiIcon name="search" size={16} />
                <span className={styles.label}>{t('workspace.settings.search.everywhere')}</span>
                <UiIcon name="chevronRight" size={16} />
              </button>
            )}
          </>
        ) : (
          <>
            <Section title={t('workspace.settings.pinned')} rows={pinned} sidebar={sidebar} onNavigate={onNavigate} />
            <Section
              title={
                remote.node
                  ? t('workspace.settings.remote.on_node', { name: remote.node.longName })
                  : t(reticulum ? 'workspace.reticulum.settings.on_node' : 'workspace.settings.on_radio')
              }
              rows={radio}
              sidebar={sidebar}
              count={(meshcore || reticulum) && !remote.node}
              note={reticulum && !sidebar ? t('workspace.reticulum.settings.rnode_note') : undefined}
              onNavigate={onNavigate}
            />
            <Section title={t('workspace.settings.remote.remote_only')} rows={[...remoteOnly, ...radioTail]} sidebar={sidebar} onNavigate={onNavigate} />
            <Section
              title={t('workspace.settings.in_meshmonitor')}
              rows={meshmonitor}
              sidebar={sidebar}
              count={meshcore}
              note={reticulum && !sidebar ? t('workspace.reticulum.settings.global_note') : undefined}
              onNavigate={onNavigate}
            />
            {remote.session && (
              // A MeshCore target's admin session (board 8-06).
              <section className={styles.section}>
                <h2 className={styles.sectionTitle}>{t('workspace.meshcore.remote.session')}</h2>
                <p className={styles.session}>
                  <span className={styles.sessionDot} data-on={remote.session.loggedIn || undefined} aria-hidden="true" />
                  <span className={styles.sessionLabel}>{t('workspace.meshcore.remote.admin_session')}</span>
                  <span className={styles.sessionStatus} data-on={remote.session.loggedIn || undefined}>{remote.session.status}</span>
                </p>
              </section>
            )}
          </>
        )}
      </nav>
    </Root>
  );
}

/**
 * "View only" beside the group when the viewer may only look at all of it, else beside each such row.
 * `count`: the phone list page says how many pages the group holds (8-22: "On the radio · 12").
 */
function Section({ title, rows, sidebar, count, note, onNavigate }: { title: string; rows: Row[]; sidebar: boolean; count?: boolean; note?: string; onNavigate?: () => void }) {
  const { t } = useTranslation();
  const id = useId();
  if (rows.length === 0) return null;
  const viewOnly = rows.every((r) => r.readOnly);
  return (
    <section className={styles.section}>
      <h2 className={styles.sectionTitle}>
        <span id={id}>{count && !sidebar ? `${title} · ${rows.length}` : title}</span>
        {viewOnly && <span className={styles.viewOnly}>{t('workspace.settings.view_only')}</span>}
      </h2>
      <ul className={styles.list} aria-labelledby={id}>
        {rows.map((r) => (
          <li key={r.key}>
            <Link
              to={r.to}
              className={styles.row}
              data-child={r.child || undefined}
              aria-current={r.active ? 'page' : undefined}
              onClick={() => {
                // The open category has no new hash for the shell's bridge to see; SectionNav still wants one to scroll back.
                if (r.active) window.dispatchEvent(new HashChangeEvent('hashchange'));
                onNavigate?.();
              }}
            >
              {!sidebar && (
                <span className={styles.tile} data-tone={r.tone} aria-hidden="true">
                  <UiIcon name={r.icon} size={20} />
                </span>
              )}
              {sidebar && r.tone === 'pin' && <UiIcon name="favorite" size={14} />}
              <span className={styles.label}>{r.label}</span>
              {r.dirty && <span className={styles.dirtyDot} role="img" aria-label={t('workspace.settings.unsaved_changes')} />}
              {r.tag && <span className={styles.tag}>{r.tag}</span>}
              {r.summary && !sidebar && <span className={styles.summary}>{r.summary}</span>}
              {r.status && <span className={styles.status} data-tone={r.status.tone}>{r.status.text}</span>}
              {!viewOnly && r.readOnly && <span className={styles.viewOnly}>{t('workspace.settings.view_only')}</span>}
              {r.external && <UiIcon name="link" size={16} />}
              {(r.chevron || !sidebar) && <UiIcon name="chevronRight" size={sidebar ? 16 : 20} />}
            </Link>
          </li>
        ))}
      </ul>
      {note && (
        <p className={styles.note}>
          <UiIcon name="info" size={16} />
          <span>{note}</span>
        </p>
      )}
    </section>
  );
}
