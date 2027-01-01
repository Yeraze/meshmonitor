/**
 * Auto-announce scheduler + send (#3962 Phase 4.2a PR3 §4b).
 *
 * Extracted from MeshtasticManager: arming the cron/interval scheduler for
 * periodic "I'm online" announcements (`startAnnounceScheduler` /
 * `setAnnounceInterval` / `restartAnnounceScheduler`), the actual send
 * (`sendAutoAnnouncement`), and the preview wrapper
 * (`previewAnnouncementMessage`).
 *
 * `replaceAnnouncementTokens` deliberately stays on `MeshtasticManager` —
 * spec §4b hazard: it is shared with `replaceAcknowledgementTokens`,
 * `replaceWelcomeTokens`, `replaceGeofenceTokens`, and the auto-responder's
 * `executeTimerTextMessage` token path. Moving it into an announce-only
 * module would break those other three callers. This service reaches back
 * into the manager for token expansion via the injected `mgr` reference
 * (`mgr.replaceAnnouncementTokens`) instead — the method's visibility was
 * widened from `private` to (default) `public` on the manager solely to
 * make that cross-class call legal; its body and location are unmoved.
 *
 * Import-cycle discipline (task42a_spec.md §3): constructor-injected
 * `import type` reference to MeshtasticManager, never a static value import.
 * A few pieces of manager state needed here (`isConnected`,
 * `rebootMergeInProgress`) are `private` on MeshtasticManager; narrow public
 * accessors bridge them (`isDeviceConnected()` already existed from PR2;
 * `isRebootMergeInProgress()` was added alongside this service) rather than
 * widening the fields themselves — same pattern as
 * `nodeDbMaintenanceService.ts`.
 */
import { parseHopLimitOverride } from '../../utils/hopLimitOverride.js';
import type { MeshtasticManager } from '../meshtasticManager.js';
import databaseService from '../../services/database.js';
import { getScheduleTimezone } from '../utils/scheduleTimezone.js';
import { CronOrIntervalScheduler, type ScheduleMode } from './cronOrIntervalScheduler.js';
import { logger } from '../../utils/logger.js';
import {
  AUTO_ANNOUNCE_HOURS,
  clampIntervalSetting,
  NODEINFO_BROADCAST_DELAY_SECONDS,
} from '../utils/schedulerInterval.js';

/** Skip-if-still-queued key for this source's announcements (#6330). */
const ANNOUNCE_BACKLOG_KEY = 'announce';

/**
 * Why the scheduler is being (re)armed (#6365). `startup` is the source
 * connecting (process start or a reconnect); `settingsSaved` is a save of the
 * announce settings. Only `startup` may send an Announce on Start
 * announcement, so a save never puts anything on the mesh by itself.
 */
export type AnnounceStartReason = 'startup' | 'settingsSaved';

/**
 * Delay to the first interval announcement after a save (#6365). A save must
 * never make the next announcement earlier than it would have been without
 * the save:
 * - nothing armed (the feature was off, or a cron schedule was): one full
 *   interval from the save;
 * - an interval tick armed: the later of that armed time and the persisted
 *   last announcement + the (new) interval. The last-announcement term is
 *   capped at one interval from now, so a timestamp in the future cannot push
 *   the schedule out further than a fresh start would.
 */
export function announceFirstTickAfterSaveMs(
  armedNextTickAt: number | null,
  lastAnnouncementAt: number | null,
  intervalMs: number,
  now: number,
): number {
  if (armedNextTickAt === null) return intervalMs;
  let nextAt = armedNextTickAt;
  if (lastAnnouncementAt !== null) {
    nextAt = Math.max(nextAt, Math.min(lastAnnouncementAt + intervalMs, now + intervalMs));
  }
  return Math.max(0, nextAt - now);
}

/** Announce on Start waits this long after connect (reboot detection, ghost cleanup). */
const START_ANNOUNCE_DELAY_MS = 30_000;
/** Announce on Start never sends within this long of the persisted last announcement. */
const START_ANNOUNCE_GUARD_MS = 60 * 60 * 1000;

export class AutoAnnounceService {
  private announceScheduler: CronOrIntervalScheduler | null = null;
  /** The pending Announce on Start timer: at most one per source. */
  private startTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly mgr: MeshtasticManager) {}

  /** `true` while a cron job or interval timer is armed. */
  get running(): boolean {
    return this.announceScheduler !== null;
  }

  /**
   * (Re)arm the scheduler from this source's settings. On `startup` an
   * interval schedule runs one interval from now and Announce on Start may
   * send 30 s later (persisted 1 h guard, checked again when the timer fires). On `settingsSaved` nothing is sent by the
   * restart itself and an armed interval tick is never moved earlier (see
   * {@link announceFirstTickAfterSaveMs}) (#6365). Cron schedules fire on
   * their own ticks either way.
   */
  async startAnnounceScheduler(reason: AnnounceStartReason = 'startup'): Promise<void> {
    const sourceId = this.mgr.sourceId;
    // The interval tick armed now, if any: a save must not move it earlier.
    const armedNextTickAt = this.announceScheduler?.nextTickAt ?? null;

    // Clear any existing scheduler
    this.announceScheduler?.stop();
    this.announceScheduler = null;

    // Check if auto-announce is enabled
    const autoAnnounceEnabled = await databaseService.settings.getSettingForSource(sourceId, 'autoAnnounceEnabled');
    if (autoAnnounceEnabled !== 'true') {
      logger.debug('📢 Auto-announce is disabled');
      return;
    }

    // Determine schedule mode (cron vs interval — per-source, written by
    // AutoAnnounceSection via /api/settings?sourceId=)
    const useSchedule = (await databaseService.settings.getSettingForSource(sourceId, 'autoAnnounceUseSchedule')) === 'true';

    let mode: ScheduleMode;
    if (useSchedule) {
      const scheduleExpression = (await databaseService.settings.getSettingForSource(sourceId, 'autoAnnounceSchedule')) || '0 */6 * * *';
      logger.debug(`📢 Starting announce scheduler with cron expression: ${scheduleExpression}`);
      mode = { kind: 'cron', expression: scheduleExpression, timezone: await getScheduleTimezone() };
    } else {
      // Clamp to the UI's 3–24 h: nothing upstream bounds the stored value, and
      // above ~596 h the delay overflows so setInterval announces every 1 ms.
      const intervalHours = clampIntervalSetting(
        parseInt((await databaseService.settings.getSettingForSource(sourceId, 'autoAnnounceIntervalHours')) || '6'),
        AUTO_ANNOUNCE_HOURS,
        `Source ${sourceId} autoAnnounceIntervalHours`,
        6,
      );
      const intervalMs = intervalHours * 60 * 60 * 1000;
      mode = { kind: 'interval', intervalMs };
      if (reason === 'settingsSaved') {
        const lastStr = await databaseService.settings.getSettingForSource(sourceId, 'lastAnnouncementTime');
        const lastNum = Number(lastStr);
        const lastAt = lastStr && Number.isFinite(lastNum) && lastNum > 0 ? lastNum : null;
        mode.firstTickDelayMs = announceFirstTickAfterSaveMs(armedNextTickAt, lastAt, intervalMs, Date.now());
      }
      logger.debug(
        `📢 Starting announce scheduler with ${intervalHours} hour interval` +
        (mode.firstTickDelayMs === undefined ? '' : `, next in ${Math.round(mode.firstTickDelayMs / 60_000)} min (${reason})`),
      );
    }

    // Another start (a connect and a save racing) may have armed one while
    // this call was reading settings; replace it rather than orphan it. A
    // pending Announce on Start timer is left alone: a save neither sends
    // one nor cancels one.
    this.stopPeriodic();
    this.announceScheduler = new CronOrIntervalScheduler({
      label: `Meshtastic:${sourceId}`,
      mode,
      onTick: () => {
        logger.debug(`📢 Announce tick triggered (connected: ${this.mgr.isDeviceConnected()}, canTransmit: ${this.mgr.canTransmit()})`);
        // TX-disabled radios cannot broadcast announcements; skip quietly and let
        // the scheduler keep running so a later TX re-enable resumes automatically (#4294).
        // UDP Broadcast counts as a transmit path — a LAN peer relays for us (#4394).
        if (this.mgr.isDeviceConnected() && this.mgr.canTransmit()) {
          return this.sendAutoAnnouncement(true).catch((error: Error) => {
            logger.error('❌ Error in auto-announce:', error);
          });
        }
        logger.debug('📢 Skipping announcement - not connected to node or TX disabled');
      },
    });

    if (!this.announceScheduler.start()) {
      // cron expression was invalid; warning already logged by the scheduler
      if (mode.kind === 'cron') {
        logger.error(`❌ Invalid cron expression: ${mode.expression}`);
      }
      this.announceScheduler = null;
      return;
    }

    logger.debug('📢 Announce scheduler started');

    // A settings save never sends (#6365): Announce on Start belongs to the
    // source connecting, not to a restart of the schedule.
    if (reason !== 'startup') return;

    await this.armStartAnnouncement();
  }

  /**
   * Announce on Start: 30 s after each connect to the node, at most one per
   * hour per source.
   *
   * The guard reads the persisted `lastAnnouncementTime`, so neither a
   * reconnect nor a container restart inside the hour sends anything. It is
   * checked when the timer is armed and again, with the settings, when it
   * fires. Arming again replaces the pending timer, never adds a second one,
   * so two connects within 30 s send one announcement; a disconnect clears it.
   */
  private async armStartAnnouncement(): Promise<void> {
    const blocked = await this.startAnnouncementBlockedReason();
    if (blocked) {
      logger.debug(`📢 Skipping startup announcement - ${blocked}`);
      return;
    }
    this.clearStartTimer();
    logger.debug('📢 Startup announcement in 30 s');
    // Delay startup announcement to allow reboot detection and ghost cleanup to complete
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      void this.fireStartAnnouncement();
    }, START_ANNOUNCE_DELAY_MS);
  }

  private async fireStartAnnouncement(): Promise<void> {
    if (!this.mgr.isDeviceConnected()) {
      logger.debug('📢 Skipping startup announcement for now - not connected; the next connect re-arms it');
      return;
    }
    try {
      const blocked = await this.startAnnouncementBlockedReason();
      if (blocked) {
        logger.debug(`📢 Skipping startup announcement - ${blocked}`);
        return;
      }
      await this.sendAutoAnnouncement(true);
    } catch (error) {
      logger.error('❌ Error in startup announcement:', error);
    }
  }

  /** Why Announce on Start must not send now, or null when it may. */
  private async startAnnouncementBlockedReason(): Promise<string | null> {
    const sourceId = this.mgr.sourceId;
    const settings = databaseService.settings;
    if ((await settings.getSettingForSource(sourceId, 'autoAnnounceEnabled')) !== 'true') {
      return 'auto-announce is disabled';
    }
    if ((await settings.getSettingForSource(sourceId, 'autoAnnounceOnStart')) !== 'true') {
      return 'Announce on Start is off';
    }
    // Spam protection: don't send if announced within the last hour.
    const lastAnnouncementTime = await settings.getSettingForSource(sourceId, 'lastAnnouncementTime');
    if (lastAnnouncementTime) {
      const timeSinceLastAnnouncement = Date.now() - parseInt(lastAnnouncementTime);
      if (timeSinceLastAnnouncement < START_ANNOUNCE_GUARD_MS) {
        const minutesRemaining = Math.ceil((START_ANNOUNCE_GUARD_MS - timeSinceLastAnnouncement) / 60000);
        return `last announcement was ${Math.floor(timeSinceLastAnnouncement / 60000)} minutes ago (spam protection: ${minutesRemaining} minutes remaining)`;
      }
    }
    return null;
  }

  private clearStartTimer(): void {
    if (this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
  }

  setAnnounceInterval(hours: number): void {
    if (hours < 3 || hours > 24) {
      throw new Error('Announce interval must be between 3 and 24 hours');
    }

    logger.debug(`📢 Announce interval updated to ${hours} hours`);

    if (this.mgr.isDeviceConnected()) {
      this.startAnnounceScheduler('settingsSaved').catch(err => logger.error('Error starting announce scheduler:', err));
    }
  }

  restartAnnounceScheduler(): void {
    logger.debug('📢 Restarting announce scheduler due to settings change');

    if (this.mgr.isDeviceConnected()) {
      this.startAnnounceScheduler('settingsSaved').catch(err => logger.error('Error restarting announce scheduler:', err));
    }
  }

  /**
   * Disarm the scheduler, if armed, and any pending Announce on Start timer.
   * Idempotent — safe to call from both `disconnect()` and `userDisconnect()`.
   * `startAnnounceScheduler()` re-arms on the next (re)connect via
   * `handleConnected`.
   */
  stop(): void {
    this.clearStartTimer();
    this.stopPeriodic();
  }

  /** Disarm the cron/interval scheduler only. */
  private stopPeriodic(): void {
    if (this.announceScheduler) {
      this.announceScheduler.stop();
      this.announceScheduler = null;
      logger.debug('📢 Stopped announce scheduler');
    }
  }

  async sendAutoAnnouncement(triggeredByAutomation = false): Promise<void> {
    if (this.mgr.isRebootMergeInProgress()) {
      logger.debug('📢 Skipping auto-announcement - reboot merge in progress');
      return;
    }

    // Airtime cutoff: skip scheduled announcements while the mesh is congested.
    // Manual "Send Announcement" requests (triggeredByAutomation = false) are
    // always allowed through.
    if (triggeredByAutomation && await this.mgr.isAutomationAirtimeGated()) {
      return;
    }

    // Skip if still queued (#6330): the previous announcement has not left
    // this source's message queue yet. Scheduled fires only; the manual
    // "Send Announcement" button always goes through.
    if (triggeredByAutomation && this.mgr.isAutomationBacklogged(ANNOUNCE_BACKLOG_KEY)) {
      logger.info(`📢 Auto-announce (${ANNOUNCE_BACKLOG_KEY}, source ${this.mgr.sourceId}): skipped, the previous announcement is still in the message queue`);
      return;
    }

    try {
      // All auto-announce settings are per-source (written by AutoAnnounceSection
      // via /api/settings?sourceId=).
      const settings = databaseService.settings;
      const sourceId = this.mgr.sourceId;

      const message = await settings.getSettingForSource(sourceId, 'autoAnnounceMessage') || 'MeshMonitor {VERSION} online for {DURATION} {FEATURES}';

      // Multi-channel support: read JSON array, fall back to legacy single index
      let channelIndexes: number[];
      const channelIndexesStr = await settings.getSettingForSource(sourceId, 'autoAnnounceChannelIndexes');
      if (channelIndexesStr) {
        try {
          const parsed = JSON.parse(channelIndexesStr);
          channelIndexes = Array.isArray(parsed) ? parsed.filter(n => typeof n === 'number') : [0];
        } catch {
          channelIndexes = [0];
        }
      } else {
        // Legacy migration: read old single channel setting (pre-4.0, global-only)
        const legacyIndex = parseInt(await settings.getSetting('autoAnnounceChannelIndex') || '0');
        channelIndexes = [legacyIndex];
      }

      if (channelIndexes.length === 0) {
        channelIndexes = [0];
      }

      // Hop-limit override (#5121). Unset/'inherit' keeps the node's own hop
      // limit; 0 keeps a status announcement to the local RF neighbourhood.
      const hopLimitOverride = parseHopLimitOverride(
        await settings.getSettingForSource(sourceId, 'autoAnnounceHopLimit'),
      );

      // Replace tokens
      const replacedMessage = await this.mgr.replaceAnnouncementTokens(message);

      logger.debug(`📢 Sending auto-announcement to ${channelIndexes.length} channel(s) [${channelIndexes.join(',')}]: "${replacedMessage}"`);

      // A scheduled/automation-triggered announcement is automation traffic
      // (#5414); the manual "Send Announcement" button is not.
      const origin = triggeredByAutomation ? 'automation' : 'manual';

      // Split long messages (#6330, opt-in, off by default): up to 3 marked
      // parts, part i to every channel, then part i+1. Off: cut to the
      // 200-byte cap. Queue items keep the single-attempt broadcast rule.
      const split = (await settings.getSettingForSource(sourceId, 'autoAnnounceSplitLongMessages')) === 'true';
      // Not awaited: a split sequence waits between parts, and the last-fire
      // time below must be stamped now.
      void this.mgr.runAutomationFire(ANNOUNCE_BACKLOG_KEY, () => this.mgr.sendAutomatedText(replacedMessage, {
        channels: channelIndexes,
        split,
        label: 'Auto-announcement',
        maxAttempts: 1, // single attempt, no retry for broadcasts
        hopLimitOverride,
        origin,
        backlogKey: ANNOUNCE_BACKLOG_KEY,
      })).catch((error: Error) => {
        logger.warn(`❌ Auto-announcement send failed: ${error.message}`);
      });

      // Update last announcement time (per-source)
      if (sourceId) {
        await databaseService.settings.setSourceSetting(sourceId, 'lastAnnouncementTime', Date.now().toString());
      } else {
        await databaseService.settings.setSetting('lastAnnouncementTime', Date.now().toString());
      }
      logger.debug('📢 Last announcement time updated');

      // Check if NodeInfo broadcasting is enabled (per-source)
      const nodeInfoEnabled = await settings.getSettingForSource(sourceId, 'autoAnnounceNodeInfoEnabled') === 'true';
      if (nodeInfoEnabled) {
        try {
          const nodeInfoChannelsStr = await settings.getSettingForSource(sourceId, 'autoAnnounceNodeInfoChannels') || '[]';
          const nodeInfoChannels = JSON.parse(nodeInfoChannelsStr) as number[];
          // Clamp to the UI's 10–300 s. A 0/NaN/overflowed delay sent the
          // per-channel NodeInfo broadcasts back to back.
          const nodeInfoDelaySeconds = clampIntervalSetting(
            parseInt(await settings.getSettingForSource(sourceId, 'autoAnnounceNodeInfoDelaySeconds') || '30'),
            NODEINFO_BROADCAST_DELAY_SECONDS,
            `Source ${sourceId} autoAnnounceNodeInfoDelaySeconds`,
            30,
          );

          if (nodeInfoChannels.length > 0) {
            logger.debug(`📢 NodeInfo broadcasting enabled - will broadcast to ${nodeInfoChannels.length} channel(s)`);
            // Run NodeInfo broadcasting asynchronously (don't block the announcement)
            this.mgr.broadcastNodeInfoToChannels(nodeInfoChannels, nodeInfoDelaySeconds, { origin }).catch(error => {
              logger.error('❌ Error in NodeInfo broadcasting:', error);
            });
          }
        } catch (parseError) {
          logger.error('❌ Error parsing NodeInfo channels setting:', parseError);
        }
      }
    } catch (error) {
      logger.error('❌ Error sending auto-announcement:', error);
    }
  }

  /**
   * Public wrapper for `mgr.replaceAnnouncementTokens`, used by the preview
   * API endpoint (`GET /api/announce/preview`).
   */
  async previewAnnouncementMessage(message: string): Promise<string> {
    return this.mgr.replaceAnnouncementTokens(message);
  }
}
