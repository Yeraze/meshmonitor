import type { TFunction } from 'i18next';

/** A source's mDNS announcing state as `/api/virtual-node/status` reports it (#6010). */
export interface VirtualNodeMdnsState {
  state?: string;
  reason?: string;
  serviceName?: string | null;
}

/**
 * The Info "Network discovery" line's value for a Virtual Node (#6010): shared by
 * Classic's InfoTab and the Workspace Info page (#6365), so the two cannot drift.
 */
export function virtualNodeDiscoveryText(t: TFunction, mdns: VirtualNodeMdnsState): string {
  if (mdns.state === 'announced') return t('info.virtual_node_discovery_announced', 'Announced as "{{name}}"', { name: mdns.serviceName ?? '' });
  if (mdns.state === 'unavailable') return t('info.virtual_node_discovery_unavailable', 'Could not announce; see the server log');
  switch (mdns.reason) {
    case 'source-disabled':
      return t('info.virtual_node_discovery_off_source', 'Off for this source');
    case 'process-disabled':
      return t('info.virtual_node_discovery_off_process', 'Off (MDNS_ANNOUNCE=false)');
    case 'not-running':
      return t('info.virtual_node_discovery_not_running', 'Off; the Virtual Node is not running (see the server log)');
    case 'container':
      return t('info.virtual_node_discovery_off_container', 'Off in a container; see the Virtual Node docs');
    default:
      return t('info.virtual_node_discovery_pending', 'Starting');
  }
}
