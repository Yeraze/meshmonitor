/**
 * The channel header's ⋯ menu on desktop (board 10-03): today's channel
 * actions in one list. Channel info (opens ChannelInfoSheet), Mute (today's
 * MuteMenu items: indefinitely, 1 hour, 1 week, or Unmute), Mark all as Read
 * (asks first above today's threshold), Show MQTT/Bridge Messages, Beacons
 * with the pending count. Nothing here transmits.
 *
 * Opening focuses the first item; ArrowUp / ArrowDown / Home / End move between
 * items (wrapping), Escape closes and returns focus to ⋯, and a held Enter does
 * not repeat an item.
 *
 * On the phone the ⋯ opens ChannelInfoSheet directly, which carries the same
 * rows (board 10-12).
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import { MuteMenu } from '../../components/notifications/MuteMenu';
import { MarkAllReadButton } from '../../components/messages/MarkAllReadButton';
import styles from './ChannelHeaderMenu.module.css';

export interface ChannelHeaderMenuProps {
  channelName: string;
  /** Mute and Mark all as Read are the signed-in user's own state: a guest gets neither. */
  signedIn: boolean;
  muted: boolean;
  onMute(until: number | null): void;
  onUnmute(): void;
  onInfo(): void;
  unreadCount: number;
  onMarkAll(): void;
  /** null: not offered (an MQTT bridge mirror is all MQTT). */
  showMqtt: boolean | null;
  onToggleMqtt(): void;
  /** null: no beacon heard on this device, so no Beacons row (as today). */
  beaconsPending: number | null;
  onBeacons(): void;
}

export default function ChannelHeaderMenu(props: ChannelHeaderMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const label = t('channels.channel_options', 'Channel options');

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const then = (fn: () => void) => () => {
    setOpen(false);
    // Focus the trigger first, so a sheet the item opens records it as its opener.
    triggerRef.current?.focus();
    fn();
  };

  const onMenuKeyDown = (e: KeyboardEvent) => {
    // Enter on a focused button clicks on every auto-repeat; one press runs an item once.
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      return;
    }
    const list = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []);
    const at = list.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (to === undefined || list.length === 0) return;
    e.preventDefault();
    list[(to + list.length) % list.length].focus();
  };

  return (
    <div className={styles.wrap} ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={styles.trigger}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((o) => !o)}
      >
        <UiIcon name="more" size={18} />
      </button>
      {open && (
        <div className={styles.menu} role="menu" aria-label={label} ref={menuRef} onKeyDown={onMenuKeyDown}>
          <p className={styles.heading}># {props.channelName}</p>
          <button type="button" role="menuitem" className={styles.item} onClick={then(props.onInfo)}>
            <UiIcon name="info" size={18} />
            <span className={styles.text}>
              <span className={styles.title}>{t('channels.info_modal_title')}</span>
              <span className={styles.desc}>{t('workspace.chat.info_desc')}</span>
            </span>
            <UiIcon name="chevronRight" size={16} />
          </button>
          {props.signedIn && (
            <>
              <div className={styles.group}>
                <UiIcon name="notifications" size={18} />
                <span className={styles.text}>
                  <span className={styles.title}>{t('notifications.mute_channel')}</span>
                  <span className={styles.segments}>
                    <MuteMenu
                      variant="items"
                      muted={props.muted}
                      onMute={props.onMute}
                      onUnmute={props.onUnmute}
                      itemClassName={styles.segment}
                      onDone={() => setOpen(false)}
                    />
                  </span>
                </span>
              </div>
              <div className={styles.group}>
                <UiIcon name="checkAll" size={18} />
                <span className={styles.text}>
                  <MarkAllReadButton
                    className={styles.inlineButton}
                    label={t('channels.mark_all_read_button')}
                    title={t('channels.mark_all_read_title')}
                    unreadCount={props.unreadCount}
                    confirmMessage={t('workspace.chat.mark_read_confirm')}
                    onMarkAll={then(props.onMarkAll)}
                  />
                  <span className={styles.desc}>{t('workspace.chat.mark_read_desc')}</span>
                </span>
              </div>
            </>
          )}
          {props.showMqtt !== null && (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={props.showMqtt}
              className={styles.item}
              onClick={props.onToggleMqtt}
            >
              <UiIcon name="network" size={18} />
              <span className={styles.text}>
                <span className={styles.title}>{t('channels.show_mqtt_messages')}</span>
                <span className={styles.desc}>{t('workspace.chat.mqtt_desc')}</span>
              </span>
              <span className={styles.switch} data-on={props.showMqtt || undefined} aria-hidden="true" />
            </button>
          )}
          {props.beaconsPending !== null && (
            <button type="button" role="menuitem" className={styles.item} onClick={then(props.onBeacons)}>
              <UiIcon name="announcement" size={18} />
              <span className={styles.text}>
                <span className={styles.title}>{t('beacons.button')}</span>
                <span className={styles.desc}>{t('beacons.button_title')}</span>
              </span>
              {props.beaconsPending > 0 && <span className={styles.badge}>{props.beaconsPending}</span>}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
