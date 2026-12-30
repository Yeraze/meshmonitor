/**
 * Saved MeshCore Analyzer Observer brokers.
 *
 *   GET    /api/meshcore-observer-broker-presets      { canManage, presets }
 *   POST   /api/meshcore-observer-broker-presets      admin: create
 *   PUT    /api/meshcore-observer-broker-presets/:id  admin: replace
 *   DELETE /api/meshcore-observer-broker-presets/:id  admin: delete
 *
 * The table is GLOBAL: one broker is offered on every MeshCore source, next to
 * the built-in presets. Reading it needs a login and `sources:write` or
 * `configuration:write` on any source (the grants that can edit an observer
 * broker list), like the Meshtastic saved brokers (mqttBrokerPresetRoutes.ts).
 *
 * A saved broker holds no secret: URL, login mode, token audience and the
 * certificate check. A username/password broker's login is still entered per
 * source, under the observer's Credentials. So every reader gets the full row.
 *
 * Saving or deleting one never touches a source: picking it copies its values
 * into the source's broker list, which the source's own Save stores.
 */
import { Router, type Request, type Response } from 'express';
import databaseService from '../../services/database.js';
import { hasPermission, requireAdmin, requireAuth } from '../auth/authMiddleware.js';
import { ok, fail } from '../utils/apiResponse.js';
import { logger } from '../../utils/logger.js';
import { validateBrokerUrlValue } from '../utils/observerBrokerUrl.js';
import { maskUrlForEditor } from '../utils/sourceConfigRedaction.js';
import type {
  MeshCoreObserverBrokerPresetInput,
} from '../../db/repositories/meshcoreObserverBrokerPresets.js';
import type { User } from '../../types/auth.js';

const router = Router();

/** Same caps as a broker row in a source's observer block (sourceRoutes.ts). */
export const OBSERVER_PRESET_NAME_MAX = 64;
export const OBSERVER_PRESET_FIELD_MAX = 255;

/**
 * Validate a create/replace body. Returns the stored input, or an error and
 * its code for a 400.
 */
export function parseObserverPresetBody(body: unknown): {
  input?: MeshCoreObserverBrokerPresetInput;
  error?: string;
  code?: string;
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'body must be an object', code: 'INVALID_INPUT' };
  }
  const b = body as Record<string, unknown>;

  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name) return { error: 'name is required', code: 'INVALID_INPUT' };
  if (name.length > OBSERVER_PRESET_NAME_MAX) {
    return { error: `name must be at most ${OBSERVER_PRESET_NAME_MAX} characters`, code: 'INVALID_INPUT' };
  }

  const url = typeof b.url === 'string' ? b.url.trim() : b.url;
  if (typeof url === 'string' && url.length > OBSERVER_PRESET_FIELD_MAX) {
    return { error: `url must be at most ${OBSERVER_PRESET_FIELD_MAX} characters`, code: 'INVALID_BROKER_URL' };
  }
  const urlErr = validateBrokerUrlValue(url, 'url');
  if (urlErr) return { error: urlErr.error, code: urlErr.code };

  // Every reader and the audit log get the URL as stored, so it must carry
  // nothing the source editor would hide (login, query string, fragment).
  if (maskUrlForEditor(url as string).masked) {
    return {
      error: 'A saved broker URL cannot contain a login, query string or fragment. Set the login under Credentials on each source.',
      code: 'INVALID_BROKER_URL',
    };
  }

  const authModeRaw = b.authMode === undefined ? 'token' : b.authMode;
  if (authModeRaw !== 'token' && authModeRaw !== 'password') {
    return { error: "authMode must be 'token' or 'password'", code: 'INVALID_OBSERVER_AUTH_MODE' };
  }

  let tokenAudience: string | null = null;
  if (authModeRaw === 'token') {
    const aud = typeof b.tokenAudience === 'string' ? b.tokenAudience.trim() : '';
    if (!aud || aud.length > OBSERVER_PRESET_FIELD_MAX || /\s/.test(aud)) {
      return {
        error: 'tokenAudience must be a non-empty string with no whitespace for a signed-token broker',
        code: 'INVALID_INPUT',
      };
    }
    tokenAudience = aud;
  }

  if (b.verifyTls !== undefined && typeof b.verifyTls !== 'boolean') {
    return { error: 'verifyTls must be true or false', code: 'INVALID_INPUT' };
  }
  const verifyTls = b.verifyTls !== false;

  return { input: { name, url: url as string, authMode: authModeRaw, tokenAudience, verifyTls } };
}

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Login + a grant that can edit an observer broker list. */
async function canUsePresets(user: User): Promise<boolean> {
  if (user.isAdmin) return true;
  return (
    (await hasPermission(user, 'sources', 'write')) ||
    (await hasPermission(user, 'configuration', 'write'))
  );
}

function auditDetails(p: { id: number; name: string; url: string; authMode: string }): string {
  return JSON.stringify({ id: p.id, name: p.name, url: p.url, authMode: p.authMode });
}

router.get('/', requireAuth(), async (req: Request, res: Response) => {
  try {
    const user = req.user as User;
    if (!(await canUsePresets(user))) {
      return fail(res, 403, 'FORBIDDEN', 'Saved observer brokers need permission to edit sources or configuration');
    }
    const presets = await databaseService.meshcoreObserverBrokerPresets.listAsync();
    return ok(res, { canManage: user.isAdmin === true, presets });
  } catch (error) {
    logger.error('Error listing saved MeshCore observer brokers:', error);
    return fail(res, 500, 'OBSERVER_BROKER_PRESETS_FAILED', 'Failed to list saved observer brokers');
  }
});

router.post('/', requireAdmin(), async (req: Request, res: Response) => {
  try {
    const { input, error, code } = parseObserverPresetBody(req.body);
    if (!input) return fail(res, 400, code ?? 'INVALID_INPUT', error ?? 'invalid saved broker');
    if (await databaseService.meshcoreObserverBrokerPresets.isNameTakenAsync(input.name)) {
      return fail(res, 409, 'OBSERVER_BROKER_PRESET_NAME_TAKEN', `A saved broker is already named "${input.name}"`);
    }
    const preset = await databaseService.meshcoreObserverBrokerPresets.createAsync(input);
    void databaseService.auditLogAsync(
      req.user!.id,
      'meshcore_observer_broker_preset_created',
      'settings',
      auditDetails(preset),
      req.ip || null,
    );
    return ok(res, preset);
  } catch (error) {
    logger.error('Error creating saved MeshCore observer broker:', error);
    return fail(res, 500, 'OBSERVER_BROKER_PRESETS_FAILED', 'Failed to save the observer broker');
  }
});

router.put('/:id', requireAdmin(), async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return fail(res, 400, 'INVALID_INPUT', 'id must be a positive integer');
    if (!(await databaseService.meshcoreObserverBrokerPresets.getAsync(id))) {
      return fail(res, 404, 'OBSERVER_BROKER_PRESET_NOT_FOUND', 'No saved observer broker has that id');
    }
    const { input, error, code } = parseObserverPresetBody(req.body);
    if (!input) return fail(res, 400, code ?? 'INVALID_INPUT', error ?? 'invalid saved broker');
    if (await databaseService.meshcoreObserverBrokerPresets.isNameTakenAsync(input.name, id)) {
      return fail(res, 409, 'OBSERVER_BROKER_PRESET_NAME_TAKEN', `A saved broker is already named "${input.name}"`);
    }
    const preset = await databaseService.meshcoreObserverBrokerPresets.updateAsync(id, input);
    if (!preset) return fail(res, 404, 'OBSERVER_BROKER_PRESET_NOT_FOUND', 'No saved observer broker has that id');
    void databaseService.auditLogAsync(
      req.user!.id,
      'meshcore_observer_broker_preset_updated',
      'settings',
      auditDetails(preset),
      req.ip || null,
    );
    return ok(res, preset);
  } catch (error) {
    logger.error('Error updating saved MeshCore observer broker:', error);
    return fail(res, 500, 'OBSERVER_BROKER_PRESETS_FAILED', 'Failed to save the observer broker');
  }
});

router.delete('/:id', requireAdmin(), async (req: Request, res: Response) => {
  try {
    const id = parseId(req.params.id);
    if (id === null) return fail(res, 400, 'INVALID_INPUT', 'id must be a positive integer');
    const stored = await databaseService.meshcoreObserverBrokerPresets.getAsync(id);
    if (!stored || !(await databaseService.meshcoreObserverBrokerPresets.deleteAsync(id))) {
      return fail(res, 404, 'OBSERVER_BROKER_PRESET_NOT_FOUND', 'No saved observer broker has that id');
    }
    void databaseService.auditLogAsync(
      req.user!.id,
      'meshcore_observer_broker_preset_deleted',
      'settings',
      auditDetails(stored),
      req.ip || null,
    );
    return ok(res);
  } catch (error) {
    logger.error('Error deleting saved MeshCore observer broker:', error);
    return fail(res, 500, 'OBSERVER_BROKER_PRESETS_FAILED', 'Failed to delete the observer broker');
  }
});

export default router;
