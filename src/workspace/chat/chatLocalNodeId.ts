/**
 * Our node id in a chat poll, as App and useChatRuntime choose it: the
 * MQTT-native generated node while Send over MQTT is on (#4305), else the
 * device's own node from the poll. The DM lists use the same rule, so a DM our
 * generated node sent is ours, not a conversation with ourselves.
 */
import type { PollData } from '../../hooks/usePoll';

export function chatLocalNodeId(
  poll: PollData | undefined,
  mqttNativeNodeId: string | null | undefined,
): string | undefined {
  return (
    mqttNativeNodeId ||
    (poll?.deviceConfig?.basic?.nodeId as string | undefined) ||
    poll?.config?.localNodeInfo?.nodeId ||
    undefined
  );
}
