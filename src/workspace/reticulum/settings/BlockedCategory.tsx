/**
 * A Reticulum device's blocked destinations (#6743), as today's list in
 * ReticulumSettingsView: messages from these are dropped on arrival for
 * every user of this source. Unblock is for a signed-in user who may send
 * here. It reads through today's hook (`useReticulum`, as Classic's view does
 * while open). Database only: nothing goes over RNS or LXMF.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../../contexts/AuthContext';
import { useSettings } from '../../../contexts/SettingsContext';
import { UiIcon } from '../../../components/icons';
import { useReticulum } from '../../../components/Reticulum/hooks/useReticulum';
import { formatRelativeTime } from '../../../utils/datetime';
import type { CategoryProps } from '../../settings/categories';
import SettingGroup from '../../settings/kit/SettingGroup';
import SettingRow from '../../settings/kit/SettingRow';
import { McPage } from '../../meshcore/settings/mcShared';
import mc from '../../meshcore/settings/McSettings.module.css';
import { peerName, shortHash } from '../runtime';
import styles from '../Reticulum.module.css';

export default function BlockedCategory({ sourceId }: CategoryProps) {
  const { t } = useTranslation();
  const { hasPermission, authStatus } = useAuth();
  const { timeFormat, dateFormat } = useSettings();
  const rns = useReticulum({ sourceId });
  const canWrite = hasPermission('messages', 'write', { sourceId }) && authStatus?.authenticated === true;
  // Only this page's own action reports here: the hook's other reads (nodes, status) are not what this page shows.
  const [failed, setFailed] = useState(false);
  const unblock = async (hash: string) => setFailed(!(await rns.unblockDestination(hash)));
  return (
    <McPage>
      <p className={mc.lead}>{t('reticulum.block.list_help')}</p>
      {failed && <p className={styles.errorText} role="alert">{rns.error ?? t('errors.generic')}</p>}
      <SettingGroup title={t('reticulum.block.list_title', 'Blocked destinations')}>
        {rns.blockedDestinations.length === 0 ? (
          <p className={mc.muted}>{t('reticulum.block.list_empty', 'No blocked destinations.')}</p>
        ) : (
          rns.blockedDestinations.map((b) => {
            const name = peerName(b.destinationHash, rns.destinations);
            return (
              <SettingRow
                key={b.destinationHash}
                id={`reticulum.blocked.${b.destinationHash}`}
                label={name}
                help={`${shortHash(b.destinationHash)} · ${t('reticulum.block.blocked_at', { when: formatRelativeTime(b.blockedAt, timeFormat, dateFormat) })}`}
              >
                <button
                  type="button"
                  className={mc.button}
                  disabled={!canWrite}
                  aria-label={t('reticulum.block.unblock_named', { peer: name })}
                  onClick={() => void unblock(b.destinationHash)}
                >
                  <UiIcon name="blocked" size={16} /> {t('reticulum.block.unblock', 'Unblock')}
                </button>
              </SettingRow>
            );
          })
        )}
      </SettingGroup>
    </McPage>
  );
}
