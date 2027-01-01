/**
 * Pure formatting and access helpers for MeshCore contact QR sharing (#6257).
 *
 * Per MeshCore's `docs/qr_codes.md`, scannable mobile QR codes use:
 *   `meshcore://contact/add?name=<name>&public_key=<64 hex>&type=<1-4>`
 * while `CMD_EXPORT_CONTACT` produces a signed advert "biz card" URL:
 *   `meshcore://<hex>`
 * used for clipboard import into MeshMonitor and other MeshCore clients.
 */

export interface ExportContactOptions {
  /** When true, suppress writing errors into the global useMeshCore error banner
   *  (used by callers such as MeshCoreContactQrBody that render inline errors). */
  quiet?: boolean;
  /** Invoked with the server-provided error string when export fails. */
  onError?: (message: string) => void;
}

/** True when `key` is a valid 64-char hex MeshCore public key. */
export function isValidMeshCorePublicKey(key: string | null | undefined): key is string {
  return typeof key === 'string' && /^[0-9a-fA-F]{64}$/.test(key);
}

/** True when `advType` is a valid MeshCore contact type (1=Companion, 2=Repeater, 3=Room Server, 4=Sensor). */
export function isValidMeshCoreContactType(advType: number | null | undefined): advType is 1 | 2 | 3 | 4 {
  return advType === 1 || advType === 2 || advType === 3 || advType === 4;
}

/** True when `key` is accepted by `GET /meshcore/contacts/:publicKey/export`. */
export function isValidMeshCoreExportKey(key: string): boolean {
  return key === 'self' || isValidMeshCorePublicKey(key);
}

/** Encode raw signed advert bytes into a `meshcore://<hex>` biz-card URL. */
export function formatMeshCoreContactUrl(advertBytes: readonly number[]): string {
  return `meshcore://${advertBytes.map((b) => (b & 0xff).toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Build the official MeshCore mobile app contact QR URL (`docs/qr_codes.md`):
 * `meshcore://contact/add?name=<name>&public_key=<64 hex>&type=<1-4>`.
 *
 * Returns `null` when `publicKey` is not 64-char hex or `advType` is not 1..4.
 */
export function formatMeshCoreContactAddUrl(opts: {
  name: string;
  publicKey: string | null | undefined;
  advType: number | null | undefined;
}): string | null {
  if (!isValidMeshCorePublicKey(opts.publicKey) || !isValidMeshCoreContactType(opts.advType)) {
    return null;
  }
  const cleanName = opts.name.trim() || opts.publicKey.slice(0, 8).toLowerCase();
  return `meshcore://contact/add?name=${encodeURIComponent(cleanName)}&public_key=${opts.publicKey.toLowerCase()}&type=${opts.advType}`;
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
 * Whether the viewer can display the scannable `meshcore://contact/add` QR
 * dialog for a node (#6257).
 *
 * Built locally from fields already visible in the UI — no radio round-trip,
 * so it works for DB-only nodes, manually added contacts without a stored
 * advert blob, disconnected sources, and Repeater sources alike. Hidden when
 * `nodes:read` is missing, public-instance redaction masks names or keys, or
 * the node lacks a valid 64-char hex public key / contact type (1–4).
 */
export function canShowMeshCoreContactQr(opts: {
  publicKey?: string | null;
  advType?: number | null;
  canReadNodes?: boolean;
  hidePublicKeys?: boolean;
  hideLongNames?: boolean;
}): boolean {
  if (opts.canReadNodes === false) return false;
  if (opts.hidePublicKeys || opts.hideLongNames) return false;
  return isValidMeshCorePublicKey(opts.publicKey) && isValidMeshCoreContactType(opts.advType);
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
