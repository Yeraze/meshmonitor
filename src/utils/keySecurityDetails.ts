/**
 * `keySecurityIssueDetails` is one text field shared by three findings: a
 * low-entropy key, a key mismatch, and a key other nodes also use. Only the
 * daily security scan knows the last one, and it writes the peers as
 * "Key shared with nodes: 1, 2".
 */
const SHARED_KEY_TEXT = /Key shared with nodes?: \d+(?:, *\d+)*/i;

/**
 * The details to store when a writer that knows nothing about duplicate keys
 * sets `next`: the scan's peer list is kept, so a node still flagged as a
 * duplicate never loses the text that explains why (#6922).
 */
export function keepSharedKeyText(next: string | null | undefined, stored: string | null | undefined): string | null {
  const shared = stored?.match(SHARED_KEY_TEXT)?.[0];
  if (!shared || (next && SHARED_KEY_TEXT.test(next))) return next || null;
  return next ? `${next}; ${shared}` : shared;
}

/** Node numbers of the peers named in the details; empty when none are. */
export function sharedKeyPeers(details: string | null | undefined): number[] {
  const list = details?.match(SHARED_KEY_TEXT)?.[0].split(':')[1];
  return list ? list.split(',').map(Number) : [];
}
