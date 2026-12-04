/**
 * MeshCore v1.19 telemetry subscriptions (issue #6695): limits and wire format.
 *
 * Shared by server and browser, so it uses Uint8Array, never Buffer.
 *
 * Firmware (simple_repeater / simple_sensor MyMesh.cpp, v1.19.0):
 *  - REQ_TYPE_SUBSCRIBE 0x08 payload: push_tag u32 LE, timeout_secs u16 LE,
 *    reserved u8, min_deltas_len u8, then min_deltas (Cayenne LPP triples
 *    [channel][type][value, big-endian], at most 14 bytes, at least 3).
 *  - Reply (after the 4-byte tag the companion strips): expiry_secs u16 LE,
 *    2 reserved bytes, then the scope (region) name. expiry 0 = refused.
 *  - REQ_TYPE_UNSUBSCRIBE 0x09: no payload.
 *  - Needs a read-only or admin login; a guest login gets no reply.
 *  - Every 60 s the node pushes `[push_tag][timestamp u32 LE][LPP]` when a
 *    watched value moved more than its delta.
 *
 * Limits below were set by the maintainer (#6695): defaults 0.1 V / 1 °C,
 * floors 0.05 V / 0.5 °C, 10 subscriptions per source, renew 10 min early.
 */

export const REQ_TYPE_SUBSCRIBE = 0x08;
export const REQ_TYPE_UNSUBSCRIBE = 0x09;

/** Seconds we ask for; firmware caps at TELEM_SUBSCRIBE_MAX_SECS (3600). */
export const SUBSCRIBE_REQUEST_SECS = 3600;
/** Renew this long before expiry. */
export const SUBSCRIBE_RENEW_LEAD_MS = 10 * 60_000;
/** Most enabled subscriptions per source. */
export const MAX_SUBSCRIPTIONS_PER_SOURCE = 10;

export const DEFAULT_VOLTAGE_DELTA = 0.1;
export const DEFAULT_TEMPERATURE_DELTA = 1;
export const MIN_VOLTAGE_DELTA = 0.05;
export const MIN_TEMPERATURE_DELTA = 0.5;
export const MAX_VOLTAGE_DELTA = 10;
export const MAX_TEMPERATURE_DELTA = 50;

/** Node advTypes whose firmware implements subscribe: repeater (2), sensor (4). */
export const SUBSCRIBABLE_ADV_TYPES: readonly number[] = [2, 4];

/** Why the last subscribe attempt failed (stored in `lastError`). */
export type TelemetrySubscriptionError =
  | 'no_credential' // no saved password, or the saved login got no reply / was refused
  | 'guest_role' // logged in, but only as guest
  | 'refused' // node replied with expiry 0
  | 'no_reply'; // subscribe request timed out

const TELEM_CHANNEL_SELF = 1;
const LPP_TEMPERATURE = 103; // 2 bytes, 0.1 °C, signed
const LPP_VOLTAGE = 116; // 2 bytes, 0.01 V, unsigned

/** LPP min-deltas for battery voltage and temperature on the node's own channel. */
export function encodeMinDeltas(voltageDelta: number, temperatureDelta: number): number[] {
  const v = Math.max(0, Math.min(0xffff, Math.round(voltageDelta * 100)));
  const t = Math.max(0, Math.min(0x7fff, Math.round(temperatureDelta * 10)));
  return [
    TELEM_CHANNEL_SELF, LPP_VOLTAGE, (v >> 8) & 0xff, v & 0xff,
    TELEM_CHANNEL_SELF, LPP_TEMPERATURE, (t >> 8) & 0xff, t & 0xff,
  ];
}

/** Full SendBinaryReq body for a subscribe: [0x08][tag][timeout][0][len][deltas]. */
export function buildSubscribeRequest(pushTag: number, timeoutSecs: number, minDeltas: number[]): number[] {
  const tag = pushTag >>> 0;
  const secs = Math.max(0, Math.min(0xffff, Math.round(timeoutSecs)));
  return [
    REQ_TYPE_SUBSCRIBE,
    tag & 0xff, (tag >>> 8) & 0xff, (tag >>> 16) & 0xff, (tag >>> 24) & 0xff,
    secs & 0xff, (secs >> 8) & 0xff,
    0,
    minDeltas.length,
    ...minDeltas,
  ];
}

/** Parse a subscribe reply. `expirySecs` 0 means the node refused. */
export function parseSubscribeReply(data: ArrayLike<number>): { expirySecs: number; scope: string } {
  if (data.length < 2) return { expirySecs: 0, scope: '' };
  const expirySecs = data[0] | (data[1] << 8);
  let scope = '';
  for (let i = 4; i < data.length && data[i] !== 0; i++) {
    const c = data[i];
    if (c >= 0x20 && c <= 0x7e) scope += String.fromCharCode(c);
  }
  return { expirySecs, scope };
}

/** A random non-zero u32 push tag. */
export function randomPushTag(): number {
  const buf = new Uint32Array(1);
  do {
    globalThis.crypto.getRandomValues(buf);
  } while (buf[0] === 0);
  return buf[0];
}
