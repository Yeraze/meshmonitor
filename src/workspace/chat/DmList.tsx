/**
 * The open device's DM conversations in the layout D sidebar (board
 * a-chat-D-desktop): one row per peer, newest first, bold with a count while
 * unread, each linking to `/source/:id/dm/:nodeId`.
 *
 * Like ChannelList it reads the poll reply the page already holds and the
 * unread counts the shell already polls, so it adds no request. The caller
 * shows it only where Classic shows DMs (`messages:read` on the device).
 *
 * Each row has the board's presence dot: heard in the last 2 hours, the same
 * window as the shell's "N online" count.
 */
import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { skipToken, useQuery } from '@tanstack/react-query';
import { sourcePollQueryKey } from '../../hooks/pollQueryKey';
import type { PollData } from '../../hooks/usePoll';
import { useMqttNativeSendStatus } from '../../hooks/useMqttNativeSendStatus';
import { useOpenDeviceUnread } from '../shell/shellUnread';
import { isHeardRecently } from './channelLabel';
import { chatLocalNodeId } from './chatLocalNodeId';
import styles from './ChannelList.module.css';

interface DmListProps {
  sourceId: string;
  /** The device's type: an MQTT source with Send over MQTT on is its generated node. */
  sourceType: string;
  onNavigate?: () => void;
  /** Phone rows (52 px, board c-home-e1) on the device Home. */
  large?: boolean;
  /** Show only the most recent conversations (the device Home). */
  limit?: number;
}

export default function DmList({ sourceId, sourceType, onNavigate, large, limit }: DmListProps) {
  const { t } = useTranslation();
  const { data: poll } = useQuery<PollData>({ queryKey: sourcePollQueryKey(sourceId), queryFn: skipToken });
  const { data: unread } = useOpenDeviceUnread(sourceId);
  // The chat's status read (one shared cache entry per source), for our generated node.
  const isMqtt = sourceType === 'mqtt_bridge' || sourceType === 'mqtt_broker';
  const mqttNative = useMqttNativeSendStatus(sourceId, isMqtt);
  const mqttNativeNodeId = mqttNative?.enabled ? mqttNative.identity?.nodeId : undefined;

  const peers = useMemo(() => {
    const local = chatLocalNodeId(poll, mqttNativeNodeId);
    const latest = new Map<string, number>();
    for (const m of poll?.messages ?? []) {
      if (m.channel !== -1) continue;
      const peer = m.fromNodeId === local ? m.toNodeId : m.fromNodeId;
      if (!peer || peer === local) continue;
      latest.set(peer, Math.max(latest.get(peer) ?? 0, new Date(m.receivedAt ?? m.timestamp).getTime()));
    }
    return [...latest].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, limit);
  }, [poll, mqttNativeNodeId, limit]);

  const nodeOf = (id: string) => poll?.nodes?.find((n) => n.user?.id === id);
  const nameOf = (id: string) => nodeOf(id)?.user?.longName || nodeOf(id)?.user?.shortName || id;
  const lastHeardOf = (id: string) => nodeOf(id)?.lastHeard;

  return (
    <ul className={styles.list}>
      {peers.map((id) => {
        const count = unread?.directMessages[id] ?? 0;
        const name = nameOf(id);
        return (
          <li key={id}>
            <NavLink
              to={`/source/${encodeURIComponent(sourceId)}/dm/${encodeURIComponent(id)}`}
              className={({ isActive }) => `${styles.row} ${large ? styles.large : ''} ${isActive ? styles.on : ''} ${count > 0 ? styles.unread : ''}`}
              onClick={onNavigate}
              aria-label={count > 0 ? t('workspace.shell.device_unread', { name, count }) : undefined}
            >
              {/* In the channels' "#" column, so the names line up. */}
              <span className={styles.hash} aria-hidden="true">
                <span className={styles.presence} data-presence={isHeardRecently(lastHeardOf(id)) ? 'online' : 'offline'} />
              </span>
              <span className={styles.name}>{name}</span>
              {count > 0 && <span className={styles.badge} aria-hidden="true">{count}</span>}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}
