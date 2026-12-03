/**
 * The role a MeshCore repeater / room server granted on login (#6682).
 *
 * Isomorphic: the server derives it from the LoginSuccess push, the console
 * uses it to hide what the node would refuse.
 *
 * Wire facts (meshcore-dev/MeshCore @ 7df3b98, PR #4014, firmware 1.19.0):
 *  - The remote's reply (`examples/simple_repeater/MyMesh.cpp` handleLoginReq):
 *    `[ts:4][RESP_SERVER_LOGIN_OK][0][is_admin][acl_permissions][rand:4][fw_ver_level]`.
 *  - The companion relays it as push 0x85
 *    (`examples/companion_radio/MyMesh.cpp` onContactResponse):
 *    `[0x85][is_admin][pubkey_prefix:6][server_ts:u32le][acl_permissions][fw_ver_level]`.
 *    Older firmware sends only the first 8 bytes. meshcore.js parses the trailing
 *    fields as `aclPermissions` / `firmwareVerLevel` when present.
 *  - The low two bits of `acl_permissions` are the role (`helpers/ClientACL.h`):
 *    0 guest, 1 read-only, 2 read-write, 3 admin.
 *  - The node runs CLI text only from an admin (`onPeerDataRecv`:
 *    `client->isAdmin()`), on both repeaters and room servers. Anything less is
 *    dropped with no reply. Status, telemetry and neighbours are binary requests
 *    that guests and read-only clients may still make.
 *  - 1.19.0 adds `ro.password`: checked after the admin password and before the
 *    guest password, a match grants the read-only role. A shared (guest or
 *    read-only) password does not change a saved ACL entry, so a key that is
 *    already admin stays admin, and the reply says so.
 */

export type MeshCoreLoginRole = 'guest' | 'read_only' | 'read_write' | 'admin';

/** `PERM_ACL_ROLE_MASK` in `helpers/ClientACL.h`. */
export const MESHCORE_ACL_ROLE_MASK = 0x03;

const ROLE_BY_BITS: readonly MeshCoreLoginRole[] = ['guest', 'read_only', 'read_write', 'admin'];

/**
 * The granted role, or null when the reply does not say (legacy firmware sends
 * no ACL byte, and its is_admin byte is always 0, so it proves nothing).
 */
export function meshcoreLoginRole(result: {
  isAdmin?: boolean;
  aclPermissions?: number;
} | null | undefined): MeshCoreLoginRole | null {
  if (!result) return null;
  if (typeof result.aclPermissions === 'number' && Number.isInteger(result.aclPermissions)) {
    return ROLE_BY_BITS[result.aclPermissions & MESHCORE_ACL_ROLE_MASK];
  }
  return null;
}

/** True for a known role the node will not take CLI commands from. */
export function isMeshcoreNonAdminRole(role: MeshCoreLoginRole | null | undefined): role is Exclude<MeshCoreLoginRole, 'admin'> {
  return role === 'guest' || role === 'read_only' || role === 'read_write';
}

/** Parse a role coming back from the API; anything else is null. */
export function parseMeshcoreLoginRole(v: unknown): MeshCoreLoginRole | null {
  return typeof v === 'string' && (ROLE_BY_BITS as readonly string[]).includes(v) ? (v as MeshCoreLoginRole) : null;
}
