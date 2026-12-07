/**
 * User Preferences Routes
 *
 * GET /user/map-preferences  — read the caller's saved map preferences (optionalAuth)
 * POST /user/map-preferences — save the caller's map preferences (requireAuth).
 *   `{ showMqttMessages, sourceId }` sets the per-source MQTT message toggle (#5824).
 *
 * Extracted verbatim from server.ts (was `apiRouter.get/post('/user/map-preferences', ...)`,
 * L4204/L4220) as part of #3502. Mounted at '/user' in server.ts. Distinct from
 * `/users` (userRoutes.ts, admin CRUD) — do NOT merge.
 */
import express from 'express';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { optionalAuth, requireAuth } from '../auth/authMiddleware.js';
import { getMapTilesetValidationError, normalizeMapTilesetPayload } from '../utils/mapTilesetPreferences.js';
import { ok, fail } from '../utils/apiResponse.js';
import { checkUserPreferenceQuota, isAllowedUserPreferenceKey, validateUserPreferenceValue } from '../constants/userPreferenceKeys.js';
import { isAircraftDisplayMode } from '../../utils/aircraftClassification.js';

const router = express.Router();

// Get user's map preferences
router.get('/map-preferences', optionalAuth(), async (req, res) => {
  try {
    // Anonymous users get null (will fall back to defaults in frontend)
    if (!req.user || req.user.username === 'anonymous') {
      return res.json({ preferences: null });
    }

    const preferences = await databaseService.getMapPreferencesAsync(req.user.id);
    res.json({ preferences });
  } catch (error) {
    logger.error('Error fetching user map preferences:', error);
    res.status(500).json({ error: 'Failed to fetch map preferences' });
  }
});

// Save user's map preferences
router.post('/map-preferences', requireAuth(), async (req, res) => {
  try {
    // Prevent saving preferences for anonymous user
    if (req.user!.username === 'anonymous') {
      return fail(res, 403, 'ANONYMOUS_USER', 'Cannot save preferences for anonymous user');
    }

    // Per-source "Show MQTT/Bridge Messages" (#5824): `{ showMqttMessages, sourceId }`.
    // Validated and stored before the shared fields so a bad pair saves nothing.
    const { showMqttMessages, sourceId } = req.body;
    if (showMqttMessages !== undefined) {
      if (typeof showMqttMessages !== 'boolean') {
        return fail(res, 400, 'INVALID_PREFERENCE', 'showMqttMessages must be a boolean');
      }
      if (typeof sourceId !== 'string' || sourceId === '') {
        return fail(res, 400, 'MISSING_SOURCE_ID', 'sourceId is required with showMqttMessages');
      }
      // Only known sources get a key, so the stored map cannot grow without bound.
      if (!(await databaseService.sources.getSource(sourceId))) {
        return fail(res, 404, 'SOURCE_NOT_FOUND', 'Source not found');
      }
      await databaseService.setShowMqttMessagesForSourceAsync(req.user!.id, sourceId, showMqttMessages);
    }

    const { mapTileset, mapTilesetLight, mapTilesetDark, showPaths, showNeighborInfo, showRoute, showMotion, showMqttNodes, showUdpNodes, showRfNodes, showMeshCoreNodes, showWaypoints, showAnimations, showAccuracyRegions, showEstimatedPositions, showAtakContacts, positionHistoryPointsOnly, positionHistoryHours, mapMaxAgeHours, unreadIndicatorEnabled, unreadIncludeReplies, spreadNodes, colorNodesBySource, aircraftDisplayMode, showAircraftTrails, aircraftTrailHours } = req.body;

    // Validate boolean values
    const booleanFields = { showPaths, showNeighborInfo, showRoute, showMotion, showMqttNodes, showUdpNodes, showRfNodes, showMeshCoreNodes, showWaypoints, showAnimations, showAccuracyRegions, showEstimatedPositions, showAtakContacts, positionHistoryPointsOnly, unreadIndicatorEnabled, unreadIncludeReplies, spreadNodes, colorNodesBySource, showAircraftTrails };
    for (const [key, value] of Object.entries(booleanFields)) {
      if (value !== undefined && typeof value !== 'boolean') {
        return fail(res, 400, 'INVALID_PREFERENCE', `${key} must be a boolean`);
      }
    }

    // Validate tileset IDs (optional strings). Custom IDs are valid here.
    const tilesetValidationError = getMapTilesetValidationError({ mapTileset, mapTilesetLight, mapTilesetDark });
    if (tilesetValidationError) {
      return fail(res, 400, 'INVALID_TILESET', tilesetValidationError);
    }

    // Validate positionHistoryHours (optional number or null)
    if (positionHistoryHours !== undefined && positionHistoryHours !== null && typeof positionHistoryHours !== 'number') {
      return fail(res, 400, 'INVALID_PREFERENCE', 'positionHistoryHours must be a number or null');
    }

    // Validate mapMaxAgeHours (optional number or null)
    if (mapMaxAgeHours !== undefined && mapMaxAgeHours !== null && typeof mapMaxAgeHours !== 'number') {
      return fail(res, 400, 'INVALID_PREFERENCE', 'mapMaxAgeHours must be a number or null');
    }

    // Validate aircraftDisplayMode (optional 'show' | 'mark' | 'hide' | null)
    if (aircraftDisplayMode !== undefined && aircraftDisplayMode !== null && !isAircraftDisplayMode(aircraftDisplayMode)) {
      return fail(res, 400, 'INVALID_PREFERENCE', 'aircraftDisplayMode must be show, mark, or hide');
    }

    // Validate aircraftTrailHours (optional integer 1..168; telemetry keeps 7 days)
    if (
      aircraftTrailHours !== undefined &&
      (typeof aircraftTrailHours !== 'number' || !Number.isInteger(aircraftTrailHours) || aircraftTrailHours < 1 || aircraftTrailHours > 168)
    ) {
      return fail(res, 400, 'INVALID_PREFERENCE', 'aircraftTrailHours must be an integer from 1 to 168');
    }

    // Save preferences
    const normalizedTilesets = normalizeMapTilesetPayload({ mapTileset, mapTilesetLight, mapTilesetDark });
    await databaseService.saveMapPreferencesAsync(req.user!.id, {
      ...normalizedTilesets,
      showPaths,
      showNeighborInfo,
      showRoute,
      showMotion,
      showMqttNodes,
      showUdpNodes,
      showRfNodes,
      showMeshCoreNodes,
      showWaypoints,
      showAnimations,
      showAccuracyRegions,
      showEstimatedPositions,
      showAtakContacts,
      positionHistoryPointsOnly,
      positionHistoryHours,
      mapMaxAgeHours,
      unreadIndicatorEnabled,
      unreadIncludeReplies,
      spreadNodes,
      colorNodesBySource,
      aircraftDisplayMode,
      showAircraftTrails,
      aircraftTrailHours,
    });

    // Deliberately NOT `ok(res)`: that emits a bare `{ success: true }` and
    // drops `message`, which this route's own test asserts — i.e. the field is
    // a codified part of the contract, not incidental. Converting it is a
    // response-shape change that belongs in its own PR, not a drive-by here
    // (#5177). The error paths above DO use `fail()`, which is always safe.
    res.json({ success: true, message: 'Map preferences saved successfully' });
  } catch (error) {
    logger.error('Error saving user map preferences:', error);
    fail(res, 500, 'SAVE_FAILED', 'Failed to save map preferences');
  }
});

// Generic per-user key/value preferences (#6365)
router.get('/preferences', optionalAuth(), async (req, res) => {
  try {
    if (!req.user || req.user.username === 'anonymous') return ok(res, { preferences: {} });
    ok(res, { preferences: await databaseService.getUserPreferencesAsync(req.user.id) });
  } catch (error) {
    logger.error('Error fetching user preferences:', error);
    fail(res, 500, 'FETCH_FAILED', 'Failed to fetch preferences');
  }
});

router.put('/preferences/:key', optionalAuth(), async (req, res) => {
  try {
    if (!req.user || req.user.username === 'anonymous') {
      return fail(res, 403, 'ANONYMOUS_USER', 'Cannot save preferences for anonymous user');
    }
    const key = req.params.key;
    if (!isAllowedUserPreferenceKey(key)) {
      return fail(res, 400, 'INVALID_PREFERENCE_KEY', 'Unknown preference key');
    }
    const value = req.body?.value;
    if (value === undefined) return fail(res, 400, 'INVALID_PREFERENCE_VALUE', 'value is required');
    const err = validateUserPreferenceValue(key, value);
    if (err === 'too large') return fail(res, 413, 'PREFERENCE_TOO_LARGE', 'Preference value is too large');
    if (err) return fail(res, 400, 'INVALID_PREFERENCE_VALUE', err);
    const quota = checkUserPreferenceQuota(await databaseService.getUserPreferenceSizesAsync(req.user.id), key, value);
    if (quota) return fail(res, 413, 'PREFERENCES_LIMIT', quota);
    await databaseService.setUserPreferenceAsync(req.user.id, key, value);
    ok(res);
  } catch (error) {
    logger.error('Error saving user preference:', error);
    fail(res, 500, 'SAVE_FAILED', 'Failed to save preference');
  }
});

router.delete('/preferences/:key', optionalAuth(), async (req, res) => {
  try {
    if (!req.user || req.user.username === 'anonymous') {
      return fail(res, 403, 'ANONYMOUS_USER', 'Cannot delete preferences for anonymous user');
    }
    if (!isAllowedUserPreferenceKey(req.params.key)) {
      return fail(res, 400, 'INVALID_PREFERENCE_KEY', 'Unknown preference key');
    }
    await databaseService.deleteUserPreferenceAsync(req.user.id, req.params.key);
    ok(res);
  } catch (error) {
    logger.error('Error deleting user preference:', error);
    fail(res, 500, 'DELETE_FAILED', 'Failed to delete preference');
  }
});

export default router;
