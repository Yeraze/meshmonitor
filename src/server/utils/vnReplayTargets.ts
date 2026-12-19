/**
 * Who may receive a Virtual Node message replay (#6160 Meshtastic, #6868
 * MeshCore). Shared so both servers apply the same exclude rules.
 */
import { logger } from '../../utils/logger.js';
import databaseService from '../../services/database.js';

/** Env-var fallback for the exclude list (scripts, loggers). */
function envExcludedIps(): string[] {
  return (process.env.VN_REPLAY_EXCLUDE_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** Strip the IPv4-mapped IPv6 prefix so `::ffff:10.0.0.5` reads as `10.0.0.5`. */
export function normalizeClientIp(remoteAddress: string | undefined): string {
  return (remoteAddress || '').replace(/^::ffff:/, '');
}

/**
 * Excluded IPs. The `virtualNodeReplayExcludeIps` setting wins over the
 * `VN_REPLAY_EXCLUDE_IPS` env var when it has any entry.
 */
export async function getVnReplayExcludedIps(): Promise<string[]> {
  try {
    const raw = await databaseService.settings.getSetting('virtualNodeReplayExcludeIps');
    const fromSetting = (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return fromSetting.length > 0 ? fromSetting : envExcludedIps();
  } catch (error) {
    logger.warn('Virtual node replay: could not read the exclude list:', error);
    return envExcludedIps();
  }
}

/** Any client except localhost and the excluded IPs. */
export function isVnReplayTarget(remoteAddress: string | undefined, excludedIps: string[]): boolean {
  const ip = normalizeClientIp(remoteAddress);
  if (!ip || ip === '127.0.0.1' || ip === '::1') return false;
  return !excludedIps.includes(ip);
}
