/**
 * New conversation (#6710): today's Classic picker (ReticulumDmsView) in a Workspace
 * sheet. LXMF delivery destinations this source heard, matched by name or hash (at most 20), and a
 * pasted 32-character hash even when never heard (named, when heard as another type). Picking opens the thread; nothing is sent.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import { isLxmfDeliveryDestination, isReticulumDestinationHash } from '../../components/Reticulum/reticulumDestinationTypes';
import { sanitizeReticulumName } from '../../utils/reticulumName';
import Sheet from '../patterns/Sheet';
import { peerMark, peerTone, shortHash, type RnsLists } from './runtime';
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
  const extra = pasted && !matches.some((d) => d.destinationHash.toLowerCase() === pasted) ? pasted : null;
  // A pasted hash this source heard as another type (a propagation node, NomadNet…) is known: name it.
  const heard = extra ? destinations.find((d) => d.destinationHash.toLowerCase() === extra) : undefined;
  const first = extra ?? matches[0]?.destinationHash ?? null;
  const label = t('reticulum.dms.new_conversation', 'New conversation');

  const hashText = (hash: string) => <span className={styles.pickerHash}>{shortHash(hash)}</span>;
  const row = (hash: string, name: string | null, title: ReactNode, sub: ReactNode) => (
    <li key={hash}>
      <button type="button" className={styles.pickerRow} data-unknown={name === null || undefined} onClick={() => onPick(hash)}>
        {/* A never-heard hash gets the neutral "?" tile, as a peer with no announced name. */}
        <span className={styles.avatar} data-tone={name ? peerTone(name) : undefined} data-anon={!name || name.startsWith('<') || undefined} aria-hidden="true">
          {name ? peerMark(name) : '?'}
        </span>
        <span className={styles.convoText}>
          <span className={styles.pickerTitle}>{title}</span>
          <span className={styles.pickerSub}>{sub}</span>
        </span>
      </button>
    </li>
  );
  const named = (d: RnsLists['destinations'][number]) => {
    const name = sanitizeReticulumName(d.displayName) ?? shortHash(d.destinationHash);
    return row(d.destinationHash, name, name, hashText(d.destinationHash));
  };
  // The hash sits in monospace inside translated copy: split the copy at a marker it cannot contain.
  const [before, after = ''] = t('reticulum.dms.picker_start_with', 'Start a conversation with {{hash}}', { hash: '\u0000' }).split('\u0000');

  return (
    <Sheet open title={label} onClose={onClose}>
      <div className={styles.pickerSearchWrap}>
        <label className={styles.pickerSearch}>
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
      </div>
      <ul className={styles.pickerList}>
        {extra && (heard
          ? named(heard)
          : row(extra, null, <>{before}{hashText(extra)}{after}</>, t('reticulum.dms.picker_unknown_hash', 'Not heard by this source yet. A send waits for a path.')))}
        {matches.map(named)}
      </ul>
      {!extra && matches.length === 0 && (
        <p className={styles.pickerEmpty}>{t('reticulum.dms.picker_no_match', 'No LXMF destinations match. Paste a 32-character hex hash to message any peer.')}</p>
      )}
    </Sheet>
  );
}
