/**
 * New conversation (#6710): today's Classic picker (ReticulumDmsView) in a Workspace
 * sheet. LXMF delivery destinations this source heard, matched by name or hash (at most 20), and a
 * pasted 32-character hash even when never heard. Picking opens the thread; nothing is sent.
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import { isLxmfDeliveryDestination, isReticulumDestinationHash } from '../../components/Reticulum/reticulumDestinationTypes';
import { sanitizeReticulumName } from '../../utils/reticulumName';
import Sheet from '../patterns/Sheet';
import { peerMark, peerTone, shortHash, type RnsLists } from './runtime';
import mcStyles from '../meshcore/MeshCoreSidebar.module.css';
import styles from './Reticulum.module.css';

/** Classic's PICKER_MAX_RESULTS. */
const MAX_RESULTS = 20;

export default function NewConversationSheet({ destinations, onClose, onPick }: {
  destinations: RnsLists['destinations'];
  onClose(): void;
  onPick(hash: string): void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const trimmed = query.trim();
  const matches = useMemo(() => {
    const q = trimmed.toLowerCase();
    const lxmf = destinations.filter(isLxmfDeliveryDestination);
    return (q
      ? lxmf.filter((d) => d.destinationHash.toLowerCase().includes(q) || (sanitizeReticulumName(d.displayName) ?? '').toLowerCase().includes(q))
      : lxmf
    ).slice(0, MAX_RESULTS);
  }, [destinations, trimmed]);
  const pasted = isReticulumDestinationHash(trimmed) ? trimmed.toLowerCase() : null;
  const unheard = pasted && !matches.some((d) => d.destinationHash.toLowerCase() === pasted) ? pasted : null;
  const first = unheard ?? matches[0]?.destinationHash ?? null;
  const label = t('reticulum.dms.new_conversation', 'New conversation');

  const row = (hash: string, name: string, sub: string | null) => (
    <li key={hash}>
      <button type="button" className={styles.convo} onClick={() => onPick(hash)}>
        <span className={styles.avatar} data-tone={peerTone(name)} data-anon={name.startsWith('<') || undefined} aria-hidden="true">{peerMark(name)}</span>
        <span className={styles.convoText}>
          <span className={styles.convoName}>{name}</span>
          {sub && <span className={styles.convoPreview}>{sub}</span>}
        </span>
      </button>
    </li>
  );

  return (
    <Sheet open title={label} onClose={onClose}>
      <label className={styles.search}>
        <UiIcon name="search" size={16} />
        <input
          type="search"
          className={styles.searchInput}
          value={query}
          autoFocus
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && first && trimmed) {
              e.preventDefault();
              onPick(first);
            }
          }}
          placeholder={t('reticulum.dms.picker_placeholder', 'Search by name or paste a destination hash')}
          aria-label={t('reticulum.dms.picker_placeholder', 'Search by name or paste a destination hash')}
        />
      </label>
      <ul className={styles.pickerList}>
        {unheard && row(unheard, t('reticulum.dms.picker_start_with', 'Start a conversation with {{hash}}', { hash: shortHash(unheard) }),
          t('reticulum.dms.picker_unknown_hash', 'Not heard by this source yet. A send waits for a path.'))}
        {matches.map((d) => {
          const name = sanitizeReticulumName(d.displayName) ?? shortHash(d.destinationHash);
          return row(d.destinationHash, name, shortHash(d.destinationHash));
        })}
      </ul>
      {!unheard && matches.length === 0 && (
        <p className={mcStyles.empty}>{t('reticulum.dms.picker_no_match', 'No LXMF destinations match. Paste a 32-character hex hash to message any peer.')}</p>
      )}
    </Sheet>
  );
}
