/**
 * MeshCore receive-only mode (#4547) — bridge-command classification.
 *
 * `sendBridgeCommand` carries BOTH over-the-air commands and local serial
 * config commands, so the receive-only gate must be command-name aware.
 *
 * FAIL-CLOSED: `isRfBridgeCommand()` returns true for any name not explicitly
 * listed as serial-only. A bridge command added in the future without touching
 * this file is therefore BLOCKED in receive-only mode rather than silently
 * transmitting. `meshcoreTx.test.ts` additionally fails the build so the
 * omission is caught at review time, not at runtime.
 */

/** Commands that put energy on the LoRa radio. Blocked in receive-only mode. */
export const RF_BRIDGE_COMMANDS: ReadonlySet<string> = new Set([
  'send_message',
  'send_advert',
  'send_cli',
  'discover_path',
  'discover_nodes',
  'request_owner',
  'request_regions',
  'request_telemetry',
  'trace_path',
  'share_contact',
  'get_neighbours',
  'login',
  'get_status',
  'reset_path',
  'send_raw_packet', // #6282: CMD_SEND_RAW_PACKET, a finished packet onto the air
  'send_channel_data', // #6680: CMD_SEND_CHANNEL_DATA (62), an MCOimg picture as group data
  'telemetry_subscribe', 'telemetry_unsubscribe', // #6695: REQ_TYPE_SUBSCRIBE / UNSUBSCRIBE binary requests
]);

/** Local-serial-only commands. Allowed in receive-only mode. */
export const SERIAL_ONLY_BRIDGE_COMMANDS: ReadonlySet<string> = new Set([
  'get_channels', 'set_channel', 'delete_channel',
  'get_channel_table', 'set_channel_verified', // #5379: on-device channel reorder, serial config only
  'get_self_info', 'get_contacts', 'remove_contact',
  'set_contact_favorite', 'set_contacts_favorite',
  'set_contact_name', // #5350: rewrites a saved contact's name, no RF TX
  'export_contact', 'import_contact',
  'export_private_key', 'import_private_key',
  'set_name', 'set_radio', 'set_tx_power', 'set_coords',
  'set_advert_loc_policy', 'set_other_params', 'set_flood_scope', 'set_out_path',
  'set_path_hash_mode', // #4945: writes NodePrefs.path_hash_mode, no RF TX
  'set_telemetry_mode_base', 'set_telemetry_mode_loc', 'set_telemetry_mode_env',
  'get_stats', 'get_device_time', 'set_device_time', 'device_query',
  'reboot', 'shutdown', 'ping',
  'has_contact', 'add_contact', // #5349: read / write the companion's contact table, no RF TX
  'add_contacts', // #5502: bulk "Push to radio", writes the contact table, no RF TX
  'set_auto_add_contacts', // #5502: SetOtherParams read-modify-write, no RF TX
  'get_autoadd_config', 'set_autoadd_config', // #5777: auto-add options (58/59), local serial, no RF TX
  'run_cli', // #5866: companion text CLI (66); fw 1.18 has no verb that transmits
  'set_device_pin', 'factory_reset', 'set_multi_acks', // P8a #6257: local companion prefs / wipe, no RF TX
  'set_other_params_raw', // P16 #6285: backup restore, SetOtherParams raw frame, no RF TX
  'get_default_flood_scope', // #6282: CMD_GET_DEFAULT_FLOOD_SCOPE (64), local read, no RF TX
  'set_contact_remote_cli', // #5867: contact flag 0x10 read-modify-write, no RF TX
  'reset_contact_sync', // #6579: remove + re-add one contact (resets sync_since), no RF TX
  'set_telemetry_push_tags', // #6695: in-process push-tag set, nothing reaches the radio
]);

export function isRfBridgeCommand(cmd: string): boolean {
  return !SERIAL_ONLY_BRIDGE_COMMANDS.has(cmd);
}

/** Local-CLI verbs (Companion synthetic CLI and Repeater serial CLI) that transmit. */
export const RF_LOCAL_CLI_VERBS: ReadonlySet<string> = new Set(['advert', 'advert.zerohop']);

export function isTransmittingLocalCliVerb(command: string): boolean {
  const verb = command.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return RF_LOCAL_CLI_VERBS.has(verb);
}

/** Single user-facing message for every receive-only rejection. */
export const MESHCORE_RECEIVE_ONLY_MESSAGE =
  'Transmission blocked: this MeshCore source is configured for receive-only operation.';
