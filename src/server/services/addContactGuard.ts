/**
 * The one rule for "is it safe to send this node as an add_contact?", shared
 * by the pre-DM contact push and every favorite path.
 *
 * Firmware `NodeDB::addFromContact` replaces the target radio's whole stored
 * user record with the contact's, so every field MeshMonitor leaves out or
 * gets wrong overwrites what the radio already knew:
 * - no key: firmware before 2.8 copies the empty key over the stored one, and
 *   PKI DMs with that node fail until its next NodeInfo;
 * - a flagged key mismatch: the stored key is likely stale (the node rotated
 *   it, or a key repair is pending), and sending it overwrites the radio's
 *   newer key;
 * - no long or short name: the radio's names for the node go blank;
 * - no role: the radio stores CLIENT, and a router keeps hop_limit only for a
 *   favorite whose stored role is a router role, so zero-hop turns off.
 *
 * When any of these holds, callers skip add_contact. The favorite paths then
 * send set_favorite_node alone, which changes nothing but the favorite flag.
 */
import type { AddContactUser } from '../protobufService.js';

/** A stored node row, as far as add_contact is concerned. */
export type AddContactCandidate = Omit<AddContactUser, 'nodeId'> & {
  nodeId?: string | null;
  keyMismatchDetected?: boolean | null;
};

export type AddContactSkipReason = 'no-key' | 'key-mismatch' | 'no-names' | 'unknown-role';

export type AddContactCheck =
  | { ok: true; contact: AddContactUser }
  | { ok: false; reason: AddContactSkipReason };

export function checkAddContact(node: AddContactCandidate): AddContactCheck {
  if (!node.publicKey) return { ok: false, reason: 'no-key' };
  if (node.keyMismatchDetected) return { ok: false, reason: 'key-mismatch' };
  if (!node.longName || !node.shortName) return { ok: false, reason: 'no-names' };
  if (node.role == null) return { ok: false, reason: 'unknown-role' };

  return {
    ok: true,
    contact: {
      nodeNum: node.nodeNum,
      nodeId: node.nodeId || `!${node.nodeNum.toString(16).padStart(8, '0')}`,
      longName: node.longName,
      shortName: node.shortName,
      publicKey: node.publicKey,
      hwModel: node.hwModel,
      role: node.role,
      isLicensed: node.isLicensed,
      isUnmessagable: node.isUnmessagable,
    },
  };
}
