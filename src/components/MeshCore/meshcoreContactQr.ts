/**
 * Pure formatting and access helpers for MeshCore contact QR export (#6257).
 */

export interface ExportContactOptions {
  /** When true, suppress writing errors into the global useMeshCore error banner
   *  (used by callers such as MeshCoreContactQrBody that render inline errors). */
  quiet?: boolean;
  /** Invoked with the server-provided error string when export fails. */
  onError?: (message: string) => void;
}

/** True when `key` is accepted by `GET /meshcore/contacts/:publicKey/export`. */
export function isValidMeshCoreExportKey(key: string): boolean {
  return key === 'self' || /^[0-9a-fA-F]{64}$/.test(key);
}

/** Encode raw signed advert bytes into a `meshcore://` contact URL. */
export function formatMeshCoreContactUrl(advertBytes: readonly number[]): string {
  return `meshcore://${advertBytes.map((b) => (b & 0xff).toString(16).padStart(2, '0')).join('')}`;
}

/** Build a filesystem-safe PNG filename for a contact QR download. */
export function meshcoreContactQrFilename(contactName: string, publicKey?: string | null): string {
  const slug = contactName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const fallback = publicKey && /^[0-9a-fA-F]{8,}$/.test(publicKey)
    ? publicKey.slice(0, 8).toLowerCase()
    : 'contact';
  return `${slug || fallback}-meshcore-qr.png`;
}

/**
 * Whether the current viewer may call `GET /meshcore/contacts/:pk/export`.
 *
 * The backend enforces `requireAuth()` + `nodes:read` on the source because
 * the signed advert blob packs unredacted name, public key, and GPS position
 * that the public-instance redactor cannot inspect. Exporting also requires a
 * Companion radio holding the contact (`onDevice !== false`) and a valid key.
 */
export function canExportMeshCoreContact(opts: {
  authenticated: boolean;
  canReadNodes: boolean;
  isCompanion: boolean;
  connected?: boolean;
  onDevice?: boolean;
  exportKey?: string;
}): boolean {
  if (!opts.authenticated || !opts.canReadNodes || !opts.isCompanion) return false;
  if (opts.connected === false) return false;
  if (opts.onDevice === false) return false;
  if (opts.exportKey !== undefined && !isValidMeshCoreExportKey(opts.exportKey)) return false;
  return true;
}
