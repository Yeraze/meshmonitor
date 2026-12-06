/**
 * Shared naming and default rules for announcing a Virtual Node over mDNS
 * (#6010). Pure and dependency-free: the server's announcer and the browser
 * both import it, so what the UI shows is what goes on the wire.
 */

/** Appended to every name MeshMonitor announces, so an app's device list tells
 *  a radio on WiFi apart from the Virtual Node that fronts it. */
export const MM_VN_SUFFIX = ' (MM Virtual Node)';

/** DNS-SD service type the official Meshtastic apps browse for (`_meshtastic._tcp`). */
export const MESHTASTIC_MDNS_SERVICE_TYPE = 'meshtastic';

/** A DNS label, and so a DNS-SD instance name, holds at most 63 bytes of UTF-8. */
export const MAX_DNS_LABEL_BYTES = 63;

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/**
 * `<base> (MM Virtual Node)`, cut to fit one DNS label. The base name is
 * shortened on a character boundary; the suffix is never cut. An empty base
 * falls back to "MeshMonitor".
 */
export function withVirtualNodeSuffix(base: string | null | undefined, maxBytes = MAX_DNS_LABEL_BYTES): string {
  const budget = Math.max(0, maxBytes - utf8Length(MM_VN_SUFFIX));
  let name = '';
  let used = 0;
  // Iterating a string walks code points, so a surrogate pair is never split.
  for (const ch of (base ?? '').trim()) {
    const size = utf8Length(ch);
    if (used + size > budget) break;
    name += ch;
    used += size;
  }
  name = name.trimEnd();
  return `${name || 'MeshMonitor'}${MM_VN_SUFFIX}`;
}

export interface VirtualNodeAnnounceSettings {
  announce?: boolean;
  allowAdminCommands?: boolean;
}

/**
 * Whether a source wants its Virtual Node announced.
 *
 * A stored `announce` always wins. With none stored, announcing is on unless
 * the source allows admin commands: the Virtual Node port has no login, and
 * announcing it makes it easy to find, so that case starts off and the user
 * turns it on deliberately.
 */
export function isVirtualNodeAnnounceEnabled(vn: VirtualNodeAnnounceSettings | null | undefined): boolean {
  if (!vn) return false;
  if (typeof vn.announce === 'boolean') return vn.announce;
  return vn.allowAdminCommands !== true;
}

export interface MeshtasticAnnouncementInput {
  sourceName: string;
  /** The radio's short name, once MeshMonitor has learned it. */
  shortName?: string | null;
  /** The radio's node id (`!a1b2c3d4`), once known. */
  nodeId?: string | null;
}

export interface VirtualNodeAnnouncement {
  /** DNS-SD instance name. */
  name: string;
  txt: Record<string, string>;
}

/**
 * The record a Meshtastic Virtual Node is announced under. TXT keys follow
 * what firmware radios send (`shortname`, `id`); the apps read both as
 * optional and match `id` to their node database, so it is the real radio's
 * id and is left out until known.
 */
export function buildMeshtasticAnnouncement(input: MeshtasticAnnouncementInput): VirtualNodeAnnouncement {
  const shortName = input.shortName?.trim();
  const txt: Record<string, string> = {
    shortname: withVirtualNodeSuffix(shortName || input.sourceName),
    via: 'meshmonitor',
  };
  const nodeId = input.nodeId?.trim();
  if (nodeId && /^![0-9a-f]{8}$/i.test(nodeId)) txt.id = nodeId.toLowerCase();
  return { name: withVirtualNodeSuffix(input.sourceName), txt };
}
