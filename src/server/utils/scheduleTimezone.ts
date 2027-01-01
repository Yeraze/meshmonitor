/**
 * The zone automation schedules and message {DATE}/{TIME} tokens use (#7019).
 *
 * One global setting, `scheduleTimezone`. Blank means the server's own zone
 * (`TZ`, else UTC in Docker), which is what every install did before it.
 */
import databaseService from '../../services/database.js';
import { normalizeTimeZone } from './nodeTimezone.js';

/**
 * The zone the user chose, or undefined to keep the process's own zone.
 * Never throws: a schedule must still arm when the setting cannot be read.
 */
export async function getScheduleTimezone(): Promise<string | undefined> {
  try {
    return normalizeTimeZone(await databaseService.settings.getSetting('scheduleTimezone')) ?? undefined;
  } catch {
    return undefined;
  }
}
