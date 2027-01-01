/** Which radio slot a Channel Database entry's traffic belongs to. */

/**
 * Find the device channel slot that owns a server-decrypted Channel Database
 * entry's traffic, matching on BOTH psk AND name. Channels share a PSK by
 * default — Meshtastic ships the sentinel `AQ==` (single byte 0x01) on every
 * preset slot — so matching on PSK alone would route every default-PSK packet
 * to whatever slot scans first (typically slot 0 = primary), no matter which
 * named slot actually originated it. The on-wire channel hash is
 * `xorHash(name) ^ xorHash(psk)`, so the name participates in the identity:
 * two slots with the same PSK but different names are genuinely different
 * channels and must not be conflated (#2375, #2413).
 *
 * Blank-primary exception (#6044): a freshly-connected device reports its
 * primary slot (role 1, id 0) with an empty name until config syncs, while
 * the auto-seeded channel-DB row carries the firmware-derived preset name
 * ("LongFast"). PSK matches (`AQ==`) but `"" !== "LongFast"`, so default-key
 * primary traffic from the MQTT-proxy path lands on a virtual
 * `CHANNEL_DB_OFFSET` channel instead of Primary #0. We therefore treat a
 * blank primary's effective name as `presetName` for the comparison. The
 * widening is narrow and deliberate: only the blank primary slot is affected,
 * and only when its preset name equals the DB row's name — a named slot, or a
 * non-matching preset (e.g. MediumSlow), is never conflated with LongFast
 * traffic. When `presetName` is `null` the effective name stays blank, so the
 * seeded "LongFast" row does not match and behavior is unchanged.
 */
export function matchDeviceChannelForDbChannel<T extends { id: number; name?: string | null; psk?: string | null; role?: number }>(
  dbChannel: { psk?: string | null; name?: string | null } | null | undefined,
  deviceChannels: T[],
  presetName: string | null,
): T | null {
  if (!dbChannel?.psk) return null;
  const dbName = (dbChannel.name ?? '').trim();
  return (
    deviceChannels.find(dc => {
      if (dc.psk !== dbChannel.psk || dc.role === 0) return false;
      const name = (dc.name ?? '').trim();
      // Only a blank-name PRIMARY slot (role 1, id 0) borrows the preset name.
      const effectiveName = name === '' && dc.role === 1 && dc.id === 0 ? (presetName ?? '') : name;
      return effectiveName === dbName;
    }) ?? null
  );
}
