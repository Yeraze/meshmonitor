/**
 * The open device's channels in the layout D sidebar (boards a-chat-D-desktop,
 * 10-06): `# name`, bold with a count while unread, each a link to its thread
 * (`/source/:id/channel/:n`).
 *
 * It reads the poll reply the page already holds (no fetch of its own, so a
 * sidebar never adds a poll) and the unread counts the shell already polls
 * for the open device. Which channels show follows Classic's Channels tab:
 * configured slots that are not Disabled, plus any channel a message arrived
 * on, minus the DM pseudo-channel, each gated by `canReadChannel` (channel_N:read;
 * a Channel Database channel needs its entry; an MQTT bridge lists all), less
 * the virtual channels the server says only repeat a radio slot (#7025).
 */
import { useMemo } from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useAuth } from '../../contexts/AuthContext';
import { sourcePollQueryKey } from '../../hooks/pollQueryKey';
import type { PollData } from '../../hooks/usePoll';
import { useOpenDeviceUnread } from '../shell/shellUnread';
import { CHANNEL_DB_OFFSET, canReadChannel } from '../../utils/channelReadAccess';
import { channelLabel } from './channelLabel';
import { useChannelDatabaseEntries } from './useChannelDatabaseEntries';
import styles from './ChannelList.module.css';

interface ChannelListProps {
  sourceId: string;
  sourceType: string;
  onNavigate?: () => void;
  /** Phone rows (52 px, board c-home-e1) on the device Home. */
  large?: boolean;
}

export default function ChannelList({ sourceId, sourceType, onNavigate, large }: ChannelListProps) {
  const { t } = useTranslation();
  const { hasPermission } = useAuth();
  // The page's poll cache, read without fetching.
  const { data: poll } = useQuery<PollData>({ queryKey: sourcePollQueryKey(sourceId), queryFn: skipToken });
  const { data: unread } = useOpenDeviceUnread(sourceId);

  const heard = useMemo(() => {
    const configs = poll?.channels ?? [];
    const set = new Set<number>(configs.map((c) => c.id));
    for (const m of poll?.messages ?? []) set.add(m.channel);
    return [...set].filter((id) => id !== -1 && !poll?.hiddenVirtualChannels?.includes(id) && configs.find((c) => c.id === id)?.role !== 0).sort((a, b) => a - b);
  }, [poll]);
  // Channel Database entries are read only when a server-decrypted channel was heard.
  const { entries } = useChannelDatabaseEntries(heard.some((id) => id >= CHANNEL_DB_OFFSET));
  const ids = useMemo(
    () =>
      heard.filter((id) =>
        canReadChannel(id, {
          mqttReadOnly: sourceType === 'mqtt_bridge',
          channelDatabaseEntries: entries,
          hasPermission: (resource, action) => hasPermission(resource, action, { sourceId }),
        }),
      ),
    [heard, sourceType, entries, hasPermission, sourceId],
  );

  return (
    <ul className={styles.list}>
      {ids.map((id) => {
        const count = unread?.channels[id] ?? 0;
        const name = channelLabel(t, poll?.channels?.find((c) => c.id === id), id, entries);
        // Told apart from a radio slot of the same name (#7025).
        const tag = sourceType === 'meshtastic_tcp' && id >= CHANNEL_DB_OFFSET ? ` ${t('meshcore.channels.virtual_tag', '(Virtual)')}` : '';
        return (
          <li key={id}>
            <NavLink
              to={`/source/${encodeURIComponent(sourceId)}/channel/${id}`}
              className={({ isActive }) => `${styles.row} ${large ? styles.large : ''} ${isActive ? styles.on : ''} ${count > 0 ? styles.unread : ''}`}
              onClick={onNavigate}
              aria-label={count > 0 ? t('workspace.shell.device_unread', { name: name + tag, count }) : tag ? name + tag : undefined}
            >
              <span className={styles.hash} aria-hidden="true">#</span>
              <span className={styles.name}>{name}</span>
              {tag && <small>{tag.trim()}</small>}
              {count > 0 && <span className={styles.badge} aria-hidden="true">{count}</span>}
            </NavLink>
          </li>
        );
      })}
    </ul>
  );
}
