/**
 * How many bytes an MCOimg picture costs, and against which limit (#6680).
 * Shared by the image dialog, the composer counter, the send route and the
 * MeshCore manager, so they cannot disagree.
 *
 * Two transports, as in MeshCore One's PixelPaintTransport:
 * - text: the UTF-8 length of the message against the conversation's text
 *   limit (Meshtastic, MeshCore DMs and rooms, a pre-1.15 MeshCore channel,
 *   a sender-name override).
 * - channel data: the real group-data payload (varuint name length, name,
 *   subtype byte, body) against MAX_GROUP_DATA_LENGTH = 165, for one picture
 *   on a MeshCore channel whose companion has CMD_SEND_CHANNEL_DATA.
 * Text that is not one picture always counts as text.
 */
import { MESHCORE_CHANNEL_DATA_MIN_FW_VER } from '../meshcoreMessageLimits.js';
import { mcoChannelDatagramLength, MESHCORE_MAX_GROUP_DATA_LENGTH } from './channelDatagram.js';

export type McoImageBudget =
  | { kind: 'text'; textLimit: number }
  | { kind: 'channelData'; senderName: string; textLimit: number };

/**
 * True when a picture on this MeshCore conversation goes as group data:
 * a channel, no sender-name override, and a companion code known to be 11+.
 * An unknown code is false, so the caller uses the safe text budget.
 */
export function meshcoreChannelDataAvailable(c: {
  isChannel: boolean;
  senderNameOverride?: boolean;
  firmwareVer: number | null | undefined;
}): boolean {
  return (
    c.isChannel &&
    !c.senderNameOverride &&
    typeof c.firmwareVer === 'number' &&
    c.firmwareVer >= MESHCORE_CHANNEL_DATA_MIN_FW_VER
  );
}

/** The budget for a conversation: channel data when `channelDataSenderName` is set. */
export function mcoImageBudget(textLimit: number, channelDataSenderName?: string | null): McoImageBudget {
  return typeof channelDataSenderName === 'string'
    ? { kind: 'channelData', senderName: channelDataSenderName, textLimit }
    : { kind: 'text', textLimit };
}

const encoder = new TextEncoder();

export interface McoMessageMeasure {
  bytes: number;
  limit: number;
  /** True when the count is the group-data size (the message is one picture). */
  channelData: boolean;
}

/** Bytes and limit for a message under this budget. */
export function measureMcoMessage(text: string, budget: McoImageBudget): McoMessageMeasure {
  if (budget.kind === 'channelData') {
    const len = mcoChannelDatagramLength(text, budget.senderName);
    if (len !== null) return { bytes: len, limit: MESHCORE_MAX_GROUP_DATA_LENGTH, channelData: true };
  }
  return { bytes: encoder.encode(text).length, limit: budget.textLimit, channelData: false };
}

/** The limit a picture is held to under this budget. */
export function mcoImageLimit(budget: McoImageBudget): number {
  return budget.kind === 'channelData' ? MESHCORE_MAX_GROUP_DATA_LENGTH : budget.textLimit;
}
