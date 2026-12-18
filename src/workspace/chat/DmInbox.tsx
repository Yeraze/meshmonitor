/**
 * The DM inbox (boards c-home-e3-dms, 10-11-dm-inbox): `/source/:id/dms` on a
 * Meshtastic-family device, phone and desktop. One row per conversation with
 * its last message (ours as "You: …"), when, and its unread, each opening the
 * DM; today's DM list controls (Classic's MessagesTab) around it:
 *
 * - the filter field (names, short names, ids and message text; while it holds
 *   text it searches every node, so a new conversation can be started);
 * - today's DmFilterSelect and its sort (pinned, then unread, then hops or
 *   favourites / latest / last heard), through today's `passesDmFilter`;
 * - Mark All Read for every DM on this device;
 * - Pin, today's sticky list (same storage as Classic).
 *
 * One owner per screen (Ruling AD): App is not mounted here. The screen runs
 * the source's poll (the request App would run) and reads the shell's unread
 * counts. Nothing here sends on the mesh.
 */
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Trans, useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import { useToast } from '../../components/ToastContainer';
import { DmFilterSelect } from '../../components/messages/DmFilterSelect';
import { MarkAllReadButton } from '../../components/messages/MarkAllReadButton';
import { useAuth } from '../../contexts/AuthContext';
import { useSettings } from '../../contexts/SettingsContext';
import type { DashboardSource } from '../../hooks/useDashboardData';
import { useStickyDmNodes } from '../../hooks/useStickyDmNodes';
import { useMarkAsRead } from '../../hooks/useUnreadCounts';
import { useOpenDeviceUnread } from '../shell/shellUnread';
import { appBasename } from '../../init';
import type { DeviceInfo } from '../../types/device';
import type { DmFilter } from '../../types/ui';
import { BROADCAST_NODE_NUM } from '../../utils/broadcastNode';
import { formatRelativeTime } from '../../utils/datetime';
import { compareDmListEntries, matchesDmListSearch, passesDmFilter } from '../../utils/dmListFilter';
import { getMessageContentMatchNodeIds } from '../../utils/messageContentFilter';
import { formatMessagePreview } from '../../utils/messagePreview';
import { hasValidPosition, isInfrastructureNode, isNodeComplete } from '../../utils/nodeHelpers';
import { getEffectiveHops } from '../../utils/nodeHops';
import StateView from '../patterns/StateView';
import { useIsPhone } from '../shell/useIsPhone';
import ChatProviders from './ChatProviders';
import { isHeardRecently } from './channelLabel';
import { chatLocalNodeId } from './chatLocalNodeId';
import { useChatRuntime } from './useChatRuntime';
import threadStyles from './ChannelThread.module.css';
import styles from './DmInbox.module.css';

export interface DmInboxRouteProps {
  sourceId: string;
  source: DashboardSource;
}

export default function DmInboxRoute({ sourceId, source }: DmInboxRouteProps) {
  return (
    <ChatProviders sourceId={sourceId} source={source} classicTab="messages">
      <DmInbox sourceId={sourceId} deviceName={source.name} />
    </ChatProviders>
  );
}

/** A conversation row: the peer node as Classic's DM list sorts it, plus what the row shows. */
interface Row extends DeviceInfo {
  id: string;
  name: string;
  unreadCount: number;
  lastMessageTime: number;
  preview: string;
  pinned: boolean;
}

function DmInbox({ sourceId, deviceName }: { sourceId: string; deviceName: string }) {
  const { t } = useTranslation();
  const isPhone = useIsPhone();
  const { authStatus, hasPermission } = useAuth();
  const { pollData: poll, mqttNativeIdentity } = useChatRuntime(-1);
  const mqttNativeNodeId = mqttNativeIdentity?.nodeId;
  // A guest has no DMs tab (TabBar); by URL the inbox reads, with nothing to write.
  const guest = authStatus?.authenticated !== true;
  const { nodeHopsCalculation, hideIncompleteNodes, timeFormat, dateFormat } = useSettings();
  const canRead = hasPermission('messages', 'read', { sourceId });
  const { data: unread } = useOpenDeviceUnread(sourceId);
  const { mutateAsync: markRead } = useMarkAsRead({ baseUrl: appBasename });
  const { showToast } = useToast();
  const [sticky, toggleSticky] = useStickyDmNodes();
  const [filter, setFilter] = useState<DmFilter>('all');
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  const rows = useMemo<Row[]>(() => {
    const local = chatLocalNodeId(poll, mqttNativeNodeId);
    const localNum = local ? parseInt(local.slice(1), 16) : null;
    // Each peer's latest DM, from the poll the screen holds.
    const byPeer = new Map<string, { text: string; time: number; ours: boolean }>();
    for (const m of poll?.messages ?? []) {
      if (m.channel !== -1) continue;
      const ours = m.fromNodeId === local;
      const peer = ours ? m.toNodeId : m.fromNodeId;
      if (!peer || peer === local) continue;
      // getMessageSortTime's rule (receive time, else send time) on the poll's raw rows.
      const time = new Date(m.receivedAt ?? m.timestamp).getTime();
      if (time > (byPeer.get(peer)?.time ?? -1)) byPeer.set(peer, { text: m.text ?? '', time, ours });
    }
    // Classic's list rules (MessagesTab): the filter field (with #3922's message match), Hide Incomplete
    // Nodes and the DM filter; a pinned row skips all three.
    const contentMatchIds = getMessageContentMatchNodeIds(poll?.messages ?? [], query);
    return (poll?.nodes ?? [])
      .flatMap((node): Row[] => {
        const id = node.user?.id;
        if (!id || id === local) return [];
        // #6771: the synthetic Broadcast row is not a peer you can DM, even when a search reaches it.
        if (node.nodeNum === BROADCAST_NODE_NUM) return [];
        const last = byPeer.get(id);
        const pinned = sticky.has(node.nodeNum);
        // Without a search, the inbox is conversations (and pins); a search reaches every node.
        if (!query && !last && !pinned) return [];
        const unreadCount = unread?.directMessages[id] ?? 0;
        const lastMessageTime = last ? last.time : 0;
        if (
          !pinned &&
          (!matchesDmListSearch(node, query, contentMatchIds) ||
            (hideIncompleteNodes && !isNodeComplete(node)) ||
            !passesDmFilter(
              {
                unread: unreadCount > 0,
                lastMessageTime,
                isFavorite: node.isFavorite === true,
                hasPosition: hasValidPosition(node),
                isInfrastructure: isInfrastructureNode(node),
              },
              filter,
            ))
        ) {
          return [];
        }
        const name = node.user?.longName || t('messages.node_fallback', { nodeNum: node.nodeNum });
        const text = last ? formatMessagePreview(last.text) : '';
        const preview = last ? (last.ours ? t('workspace.dms.you_prefix', { text }) : text) : t('messages.no_messages_preview');
        return [{ ...node, id, name, unreadCount, lastMessageTime, preview, pinned }];
      })
      .sort((a, b) =>
        compareDmListEntries(a, b, sticky, filter, (n) => getEffectiveHops(n, nodeHopsCalculation, poll?.traceroutes, localNum)),
      );
  }, [poll, mqttNativeNodeId, unread, sticky, filter, query, hideIncompleteNodes, nodeHopsCalculation, t]);

  // As Classic's markMessagesAsRead: log a failure; and say so, since nothing else on this screen would.
  const markAllRead = async () => {
    try {
      await markRead({ allDMs: true, sourceId });
    } catch (error) {
      console.error('Error marking messages as read:', error);
      showToast(t('workspace.dms.mark_read_failed'), 'error');
    }
  };

  const totalUnread = Object.values(unread?.directMessages ?? {}).reduce((sum, n) => sum + n, 0);

  return (
    <div className={threadStyles.page} data-phone={isPhone || undefined}>
      <header className={threadStyles.header}>
        <div className={threadStyles.titles}>
          <h1 className={threadStyles.title}>{t('workspace.shell.direct_messages')}</h1>
          <p className={threadStyles.subtitle}>{deviceName}</p>
        </div>
        {canRead && !guest && (
          <button
            type="button"
            className={styles.iconButton}
            onClick={() => searchRef.current?.focus()}
            aria-label={t('workspace.shell.message_a_node')}
            title={t('workspace.shell.message_a_node')}
          >
            <UiIcon name="edit" size={22} />
          </button>
        )}
      </header>
      {!canRead ? (
        <StateView kind="noPermission" title={<Trans i18nKey="messages.permission_denied" components={{ strong: <strong /> }} />} />
      ) : (
        <>
          <div className={styles.controls}>
            <label className={styles.search}>
              <UiIcon name="search" size={18} />
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('messages.filter_placeholder')}
                aria-label={t('messages.filter_placeholder')}
              />
            </label>
            <div className={styles.row2}>
              <DmFilterSelect value={filter} onChange={setFilter} />
              {!guest && (
                <MarkAllReadButton
                  className={styles.markAll}
                  label={t('messages.mark_all_read_button')}
                  title={t('messages.mark_all_read_title')}
                  unreadCount={totalUnread}
                  confirmMessage={t('workspace.chat.mark_read_confirm')}
                  onMarkAll={markAllRead}
                />
              )}
            </div>
          </div>
          {query && rows.length === 0 ? (
            <p className={threadStyles.empty}>{t('workspace.dms.no_match')}</p>
          ) : (
            <ul className={styles.list} aria-label={t('workspace.shell.direct_messages')}>
              {rows.map((r) => (
                <li key={r.id} className={styles.item}>
                  <Link
                    to={`/source/${encodeURIComponent(sourceId)}/dm/${encodeURIComponent(r.id)}`}
                    className={`${styles.link} ${r.unreadCount > 0 ? styles.unread : ''}`}
                  >
                    <span className={styles.avatar} aria-hidden="true">
                      {r.user?.shortName || '?'}
                      <span className={styles.presence} data-presence={isHeardRecently(r.lastHeard) ? 'online' : 'offline'} />
                    </span>
                    <span className={styles.text}>
                      <span className={styles.line}>
                        <span className={styles.name}>{r.name}</span>
                        {r.lastMessageTime > 0 && <span className={styles.time}>{formatRelativeTime(r.lastMessageTime, timeFormat, dateFormat)}</span>}
                      </span>
                      <span className={styles.line}>
                        <span className={styles.preview}>{r.preview}</span>
                        {r.unreadCount > 0 && <span className={styles.badge}>{r.unreadCount}</span>}
                      </span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    className={`${styles.pin} ${r.pinned ? styles.pinned : ''}`}
                    aria-pressed={r.pinned}
                    title={t(r.pinned ? 'messages.unpin_node' : 'messages.pin_node')}
                    onClick={() => toggleSticky(r.nodeNum)}
                  >
                    <UiIcon name="pin" size={18} />
                    <span className={threadStyles.srOnly}>{`${t(r.pinned ? 'messages.unpin_node' : 'messages.pin_node')}: ${r.name}`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {rows.length === 0 && !query && <StateView kind="empty" />}
        </>
      )}
    </div>
  );
}
