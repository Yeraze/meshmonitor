/**
 * Sentences for the MQTT overlap warnings (#5794 Phase 3). en.json holds the
 * same text under `mqtt_overlap.*`.
 */
import type { MqttOverlapWarning } from '../../utils/mqttOverlap';
import type { TranslateFn } from '../../types/translate';

const DEFAULTS = {
  shared_broker:
    '{{a}} and {{b}} use the same broker with overlapping topics ({{topic}}). Each keeps its own connection, so packets can arrive or be published twice, and per-gateway bridges can knock each other off the server.',
  node_direct:
    "{{node}}'s own MQTT module connects to the same broker as {{bridge}}, on overlapping topics ({{topic}}). Its traffic reaches the broker twice: directly and through the bridge. Use one MQTT path per node.",
  multiple_downlinks:
    '{{broker}} gets downlink from both {{a}} and {{b}} on overlapping topics ({{topic}}). A packet both servers carry arrives twice, which doubles that traffic on the bridges, the broker and your nodes\' WiFi. Radios drop the second copy, but one that arrives with more hops left can be relayed again.',
  multiple_downlinks_nodes:
    '{{nodes}} have Downlink Enabled and are all linked to {{target}}. If they are in radio range of each other, keep Downlink Enabled on only one.',
  bridge_loop:
    'Possible forwarding loop through {{names}}: traffic one bridge sends can come back to where it started.',
  node_unverified_not_loaded:
    "Could not check {{node}} for MQTT overlaps: its MQTT settings have not loaded from the device. This is not a clean result.",
  node_unverified_no_permission:
    "Could not check {{node}} for MQTT overlaps: you cannot read its device configuration. This is not a clean result.",
} as const;

function names(w: MqttOverlapWarning, from = 0, to?: number): string {
  return w.sources.slice(from, to).map((s) => s.name).join(', ');
}

/** One sentence for one warning, naming its sources. */
export function describeOverlapWarning(t: TranslateFn, w: MqttOverlapWarning): string {
  const topic = w.topic ?? '';
  switch (w.kind) {
    case 'shared_broker':
      return t('mqtt_overlap.shared_broker', {
        defaultValue: DEFAULTS.shared_broker,
        a: w.sources[0]?.name,
        b: w.sources[1]?.name,
        topic,
      });
    case 'node_direct':
      return t('mqtt_overlap.node_direct', {
        defaultValue: DEFAULTS.node_direct,
        node: w.sources[0]?.name,
        bridge: w.sources[1]?.name,
        topic,
      });
    case 'multiple_downlinks':
      if (w.severity === 'info') {
        return t('mqtt_overlap.multiple_downlinks_nodes', {
          defaultValue: DEFAULTS.multiple_downlinks_nodes,
          nodes: names(w, 0, -1),
          target: w.sources[w.sources.length - 1]?.name,
        });
      }
      return t('mqtt_overlap.multiple_downlinks', {
        defaultValue: DEFAULTS.multiple_downlinks,
        a: w.sources[0]?.name,
        b: w.sources[1]?.name,
        broker: w.sources[2]?.name,
        topic,
      });
    case 'bridge_loop':
      return t('mqtt_overlap.bridge_loop', { defaultValue: DEFAULTS.bridge_loop, names: names(w) });
    case 'node_unverified':
      return w.reason === 'no_permission'
        ? t('mqtt_overlap.node_unverified_no_permission', {
            defaultValue: DEFAULTS.node_unverified_no_permission,
            node: w.sources[0]?.name,
          })
        : t('mqtt_overlap.node_unverified_not_loaded', {
            defaultValue: DEFAULTS.node_unverified_not_loaded,
            node: w.sources[0]?.name,
          });
    default:
      return '';
  }
}
