/**
 * ReticulumSettingsView — the per-source Settings tab of a Reticulum source.
 *
 * Holds this source's blocked destinations (#6743), with an Unblock button
 * for viewers who may change messages here. The destination retention cap
 * applies to every Reticulum source, so it lives in Global Settings (#5683
 * follow-up; see `settings/ReticulumRetentionSection.tsx`) and this tab only
 * points to it.
 */
import React, { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MovedSettingNote } from '../common/MovedSettingNote';
import { GLOBAL_SETTINGS_PATH } from '../nav/sourceNavEntries';
import { GlobalSettingsLink } from '../nav/GlobalSettingsLink';
import { RETICULUM_SETTINGS_SECTION_ID } from '../settings/ReticulumRetentionSection';
import { UiIcon } from '../icons';
import { useSettings } from '../../contexts/SettingsContext';
import { formatTimeOrDate } from '../../utils/datetime';
import { sanitizeReticulumName } from '../../utils/reticulumName';
import type { ReticulumBlockedDestination, ReticulumDestinationRow } from '../../types/reticulum';
import styles from './ReticulumSettingsView.module.css';

interface ReticulumSettingsViewProps {
  /** Source UUID. */
  sourceId: string;
  /** This source's blocked destinations (#6743). */
  blockedDestinations?: ReticulumBlockedDestination[];
  /** Known destinations, for display names. */
  destinations?: ReticulumDestinationRow[];
  /** Unblocks a destination. Omitted for read-only viewers: no button then. */
  onUnblockDestination?: (hash: string) => Promise<boolean>;
}

export const ReticulumSettingsView: React.FC<ReticulumSettingsViewProps> = ({
  sourceId,
  blockedDestinations = [],
  destinations = [],
  onUnblockDestination,
}) => {
  const { t } = useTranslation();
  const { timeFormat, dateFormat } = useSettings();
  const [busyHash, setBusyHash] = useState<string | null>(null);

  const nameByHash = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of destinations) {
      const name = sanitizeReticulumName(d.displayName);
      if (name) map.set(d.destinationHash.toLowerCase(), name);
    }
    return map;
  }, [destinations]);

  const unblock = async (hash: string) => {
    if (!onUnblockDestination || busyHash) return;
    setBusyHash(hash);
    try {
      await onUnblockDestination(hash);
    } finally {
      setBusyHash(null);
    }
  };

  return (
    <div className={styles.view} data-testid="reticulum-settings-view" data-source-id={sourceId}>
      <h2 className={styles.title}>{t('nav.settings', 'Settings')}</h2>
      <GlobalSettingsLink variant="banner" />

      <section className={styles.section} data-testid="reticulum-blocked-list">
        <h3 className={styles.sectionTitle}>
          <UiIcon name="blocked" size={15} />
          {t('reticulum.block.list_title', 'Blocked destinations')}
        </h3>
        <p className={styles.help}>
          {t('reticulum.block.list_help', 'Messages from these destinations are dropped when they arrive, for every user of this source. Blocking works by destination hash, so a sender who changes identity is not blocked.')}
        </p>
        {blockedDestinations.length === 0 ? (
          <p className={styles.empty}>{t('reticulum.block.list_empty', 'No blocked destinations.')}</p>
        ) : (
          <ul className={styles.blockedList}>
            {blockedDestinations.map(b => {
              const name = nameByHash.get(b.destinationHash.toLowerCase());
              return (
                <li key={b.destinationHash} className={styles.blockedRow}>
                  <div className={styles.blockedInfo}>
                    {name && <span className={styles.blockedName}>{name}</span>}
                    <span className={styles.blockedHash} title={b.destinationHash}>{b.destinationHash}</span>
                    <span className={styles.blockedMeta}>
                      {t('reticulum.block.blocked_at', 'Blocked {{when}}', {
                        when: formatTimeOrDate(new Date(b.blockedAt), timeFormat, dateFormat),
                      })}
                      {b.note ? ` · ${b.note}` : ''}
                    </span>
                  </div>
                  {onUnblockDestination && (
                    <button
                      type="button"
                      className={styles.unblockBtn}
                      onClick={() => void unblock(b.destinationHash)}
                      disabled={busyHash !== null}
                      aria-label={t('reticulum.block.unblock_named', 'Unblock {{peer}}', { peer: name ?? b.destinationHash })}
                    >
                      {t('reticulum.block.unblock', 'Unblock')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <MovedSettingNote
        testId="reticulum-retention-moved"
        text={t(
          'moved.reticulum_retention',
          'The destination retention cap applies to every Reticulum source, so it moved to Global Settings.',
        )}
        linkLabel={t('moved.open_global_settings', 'Open Global Settings')}
        to={`${GLOBAL_SETTINGS_PATH}#${RETICULUM_SETTINGS_SECTION_ID}`}
      />
    </div>
  );
};

export default ReticulumSettingsView;
