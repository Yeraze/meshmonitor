/**
 * Under the phone map (boards 5-08, 5-10): the hint while nothing is
 * inspected, then today's inspector while something is (its phone form: a
 * sheet docked under the map, at most 45 % of the height), with "Open node
 * page" for a node or trail. Not modal: the map above stays live, so the next
 * tap inspects the next thing. Close clears the selection.
 *
 * One at a time (`heldBy`): nothing shows while a tool is on or a tool's
 * panel holds the bottom of the map; while the GNSS DOP panel holds it, the
 * hint says to close it, so a tap that opens nothing is explained.
 *
 * The inspect hint shows until the viewer first inspects something, then
 * stays gone (per browser) to give the phone map its height back (#6787).
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../../components/icons';
import AnalysisInspectorPanel from '../../../components/MapAnalysis/AnalysisInspectorPanel';
import { useMapAnalysisCtx } from '../../../components/MapAnalysis/MapAnalysisContext';
import { nodePageOf } from './nodePage';
import styles from './PhoneInspector.module.css';

const HINT_SEEN_KEY = 'mm.workspace.inspectHintSeen';

function readHintSeen(): boolean {
  try {
    return window.localStorage.getItem(HINT_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export default function PhoneInspector({ heldBy }: { heldBy: 'tool' | 'dop' | null }) {
  const { t } = useTranslation();
  const { selected, setSelected } = useMapAnalysisCtx();
  const [hintSeen, setHintSeen] = useState(readHintSeen);
  useEffect(() => {
    if (!selected || hintSeen) return;
    setHintSeen(true);
    try {
      window.localStorage.setItem(HINT_SEEN_KEY, '1');
    } catch {
      // Storage blocked: the hint comes back next visit, nothing worse.
    }
  }, [selected, hintSeen]);
  if (heldBy === 'tool') return null;
  if (!selected && heldBy !== 'dop' && hintSeen) return null;
  if (heldBy === 'dop' || !selected) {
    return (
      <p className={styles.hint}>
        <UiIcon name="info" size={18} />
        {t(heldBy === 'dop' ? 'workspace.overview.inspect_dop' : 'workspace.overview.inspect_hint')}
      </p>
    );
  }
  const to = nodePageOf(selected);
  return (
    <AnalysisInspectorPanel
      onClose={() => setSelected(null)}
      footer={to && (
        <Link className={styles.open} to={to}>
          {t('workspace.overview.open_node_page')}
          <UiIcon name="chevronRight" size={16} />
        </Link>
      )}
    />
  );
}
