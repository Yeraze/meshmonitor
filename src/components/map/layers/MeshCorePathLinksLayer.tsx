/**
 * MeshCorePathLinksLayer — MeshCore path segments learned passively from the
 * relay paths of received packets. Drawn under each map's "Show Paths"
 * toggle, beside the per-contact path lines. A child of the map.
 *
 * Presentational: the caller fetches the segments and supplies the marker
 * positions, so a segment shows only when both ends are on the map. Thin
 * dotted lines in the path colour; weight and opacity grow with the number
 * of times the segment was heard. Reuses the shared `NeighborLinksLayer`
 * line mechanics.
 */
import { useMemo } from 'react';
import { Tooltip } from 'react-leaflet';
import { useTranslation } from 'react-i18next';
import { NeighborLinksLayer, type NeighborLinkDescriptor } from './NeighborLinksLayer';
import {
  formatPathLinkAge,
  meshcorePathLinkStyle,
  type MeshCorePathLinkDto,
} from '../../../utils/meshcorePathLinks';
import styles from './MeshCorePathLinksLayer.module.css';

export interface MeshCorePathLinksLayerProps {
  links: readonly MeshCorePathLinkDto[];
  /** Lower-case public key -> rendered marker position. */
  positionByKey: ReadonlyMap<string, [number, number]>;
  /** Lower-case public key -> display name (optional). */
  nameByKey?: ReadonlyMap<string, string>;
}

export function MeshCorePathLinksLayer({ links, positionByKey, nameByKey }: MeshCorePathLinksLayerProps) {
  const { t } = useTranslation();
  const descriptors = useMemo<NeighborLinkDescriptor[]>(() => {
    const now = Date.now();
    const out: NeighborLinkDescriptor[] = [];
    for (const l of links) {
      const a = l.nodeAPublicKey.toLowerCase();
      const b = l.nodeBPublicKey.toLowerCase();
      const pa = positionByKey.get(a);
      const pb = positionByKey.get(b);
      if (!pa || !pb) continue;
      const style = meshcorePathLinkStyle(l.observations);
      const nameA = nameByKey?.get(a) || a.substring(0, 8);
      const nameB = nameByKey?.get(b) || b.substring(0, 8);
      const heard = t('map.meshcore_paths.heard_tooltip', 'Times heard: {{times}}, last {{age}} ago', {
        times: l.observations,
        age: formatPathLinkAge(l.lastSeenAt, now),
      });
      out.push({
        key: `mc-path-${a}-${b}`,
        positions: [pa, pb],
        pathOptions: { weight: style.weight, opacity: style.opacity, dashArray: style.dashArray },
        className: styles.pathLink,
        children: <Tooltip sticky>{`${nameA} – ${nameB}: ${heard}`}</Tooltip>,
      });
    }
    return out;
  }, [links, positionByKey, nameByKey, t]);
  return <NeighborLinksLayer links={descriptors} />;
}
