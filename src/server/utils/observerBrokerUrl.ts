/**
 * Shape check for an Analyzer Observer broker URL (a ws/wss/mqtt/mqtts URL or
 * a bare host:port). Shared by the source config validation (sourceRoutes.ts)
 * and the saved observer brokers (meshcoreObserverBrokerPresetRoutes.ts), so
 * a saved broker is held to exactly the rule a source's broker row is.
 * `field` names the JSON path in the message (e.g. 'observer.brokers[2].url').
 *
 * Returns null when valid, or { status, error, code } for a 400.
 */
import { normalizeBrokerUrl } from '../transports/mqttBrokerClient.js';

export function validateBrokerUrlValue(
  value: unknown,
  field: string,
): { status: number; error: string; code: string } | null {
  if (typeof value !== 'string' || value.length === 0) {
    return { status: 400, error: `${field} must be a non-empty string`, code: 'INVALID_PARAMETER' };
  }
  // Reject an explicit disallowed scheme BEFORE normalization. normalizeBrokerUrl
  // (shared with the Phase 2 MQTT client — must not be modified here) only
  // recognizes mqtt/mqtts/ws/wss/tcp/tls as an explicit passthrough scheme; any
  // other explicit scheme (http://, https://, ftp://, ...) falls through its
  // "bare host" branch and gets silently prefixed with mqtt://, laundering a bad
  // scheme into an apparently-valid URL (e.g. "http://broker.example" would
  // otherwise normalize to a parseable "mqtt://http://broker.example" whose
  // hostname is "http"). Catch it here on the raw input instead.
  const schemeSepIdx = value.indexOf('://');
  if (schemeSepIdx !== -1) {
    const scheme = value.slice(0, schemeSepIdx).toLowerCase();
    if (!['ws', 'wss', 'mqtt', 'mqtts'].includes(scheme)) {
      return { status: 400, error: `${field} must be a ws/wss/mqtt/mqtts URL`, code: 'INVALID_BROKER_URL' };
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(normalizeBrokerUrl(value));
  } catch {
    return { status: 400, error: `${field} must be a ws/wss/mqtt/mqtts URL`, code: 'INVALID_BROKER_URL' };
  }
  if (!['ws:', 'wss:', 'mqtt:', 'mqtts:'].includes(parsed.protocol) || parsed.hostname.length === 0) {
    return { status: 400, error: `${field} must be a ws/wss/mqtt/mqtts URL`, code: 'INVALID_BROKER_URL' };
  }
  return null;
}
