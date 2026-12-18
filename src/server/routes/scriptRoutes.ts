import express, { Request, Response, Router } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { requirePermission, requireAdmin } from '../auth/authMiddleware.js';
import { logger } from '../../utils/logger.js';
import { dataPath } from '../config/dataDir.js';
import { getEnvironmentConfig } from '../config/environment.js';
import { buildScriptChildEnv } from '../utils/scriptRunner.js';
import { scrubScriptSecrets } from '../utils/scriptSecretsSnapshot.js';
import { compileUserRegex } from '../../utils/safeRegex.js';
import { normalizeTriggerPatterns } from '../../utils/autoResponderUtils.js';
import { safeFetch, SsrfBlockedError } from '../utils/ssrfGuard.js';
import {
  applyScriptUpdate,
  checkScriptForUpdate,
  rollbackScriptUpdate,
  setManualScriptSource,
} from '../services/scriptUpdateService.js';
import { getDependencyStatus, installDependencies } from '../services/scriptDependencyService.js';
import databaseService from '../../services/database.js';
import { computeScriptUsage, type SourceTriggers } from '../utils/scriptUsage.js';
import { ok, fail } from '../utils/apiResponse.js';
import { extendRequestTimeout } from '../middleware/requestTimeout.js';
import { listPermittedSourceIds } from '../utils/sourceScopedAccess.js';

// These routes can legitimately run past the 30s default socket timeout;
// extend it per-route so the caller gets the real result instead of a
// dropped-socket 504.
/**
 * Dependency install: pip and npm each run sequentially with their own
 * INSTALL_TIMEOUT_MS (5 min, scriptDependencyService.ts) when both a Python
 * and a Node manifest are present — worst case ~10 min. +15s margin.
 */
const SCRIPT_DEPENDENCY_INSTALL_TIMEOUT_MS = 615_000;
/** Script test run: execFileAsync's own 30s timeout, +15s margin. */
const SCRIPT_TEST_TIMEOUT_MS = 45_000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const env = getEnvironmentConfig();

/**
 * Gets the scripts directory path.
 * In development, uses relative path from project root (data/scripts).
 * In production, uses DATA_DIR env var (set by desktop sidecar) or defaults to /data.
 */
export const getScriptsDirectory = (): string => {
  let scriptsDir: string;

  if (env.isDevelopment) {
    // __dirname here is src/server/routes; the project root is three levels up
    // (vs. two from server.ts) so the resolved path matches the original helper.
    const projectRoot = path.resolve(__dirname, '../../../');
    scriptsDir = path.join(projectRoot, 'data', 'scripts');
  } else {
    scriptsDir = dataPath('scripts');
  }

  if (!fs.existsSync(scriptsDir)) {
    fs.mkdirSync(scriptsDir, { recursive: true });
    logger.debug(`📁 Created scripts directory: ${scriptsDir}`);
  }

  return scriptsDir;
};

/**
 * Converts a script path to the actual file system path.
 * Handles both /data/scripts/... (stored format) and actual file paths.
 */
const resolveScriptPath = (scriptPath: string): string | null => {
  // Validate script path (security check)
  if (!scriptPath.startsWith('/data/scripts/') || scriptPath.includes('..')) {
    logger.error(`🚫 Invalid script path: ${scriptPath}`);
    return null;
  }

  const scriptsDir = getScriptsDirectory();
  const filename = path.basename(scriptPath);
  const resolvedPath = path.join(scriptsDir, filename);

  // Additional security: ensure resolved path is within scripts directory
  const normalizedResolved = path.normalize(resolvedPath);
  const normalizedScriptsDir = path.normalize(scriptsDir);

  if (!normalizedResolved.startsWith(normalizedScriptsDir)) {
    logger.error(`🚫 Script path resolves outside scripts directory: ${scriptPath}`);
    return null;
  }

  return normalizedResolved;
};

/**
 * Script metadata interface for enhanced script display
 */
interface ScriptMetadata {
  path: string;           // Full path like /data/scripts/filename.py
  filename: string;       // Just the filename
  name?: string;          // Human-readable name from mm_meta
  emoji?: string;         // Emoji icon from mm_meta
  language: string;       // Inferred from extension or mm_meta
  version?: string;       // Version string from mm_meta, when provided
  author?: string;        // Author from mm_meta, when provided
  source?: string;        // Update source from mm_meta (#5255), e.g. owner/repo/path
  sizeBytes?: number;     // File size on disk
  lastModified?: number;  // mtime as unix ms (proxy for "last updated")
}

/**
 * Sanitize metadata value to prevent XSS
 * Strips HTML tags and limits length
 */
const sanitizeMetadataValue = (value: string, maxLength: number = 100): string => {
  // Strip HTML tags. A single pass is not enough because a stripped tag can
  // leave a new tag behind (e.g. `<scr<script>ipt>` → `<script>`), so loop
  // until the replacement is a fixed point.
  let stripped = value;
  // Bound the loop so a pathological input can't keep us iterating forever.
  for (let i = 0; i < 10; i++) {
    const next = stripped.replace(/<[^>]*>/g, '');
    if (next === stripped) break;
    stripped = next;
  }
  // Limit length
  return stripped.substring(0, maxLength).trim();
};

/**
 * Parse mm_meta block from script content
 * Format:
 * # mm_meta:
 * #   name: Script Display Name
 * #   emoji: 📡
 * #   language: Python
 */
const parseScriptMetadata = (content: string, _filename: string): Partial<ScriptMetadata> => {
  const metadata: Partial<ScriptMetadata> = {};

  // Look for mm_meta block - supports both # and // comment styles
  const metaMatch = content.match(/^[#/]{1,2}\s*mm_meta:\s*\n((?:[#/]{1,2}\s+\w+:.*\n?)+)/m);

  if (metaMatch) {
    const metaBlock = metaMatch[1];

    // Parse name (sanitize to prevent XSS, max 100 chars)
    const nameMatch = metaBlock.match(/^[#/]{1,2}\s+name:\s*(.+)$/m);
    if (nameMatch) {
      metadata.name = sanitizeMetadataValue(nameMatch[1], 100);
    }

    // Parse emoji (sanitize, limit to 10 chars for emoji sequences)
    const emojiMatch = metaBlock.match(/^[#/]{1,2}\s+emoji:\s*(.+)$/m);
    if (emojiMatch) {
      metadata.emoji = sanitizeMetadataValue(emojiMatch[1], 10);
    }

    // Parse language (sanitize, max 20 chars)
    const langMatch = metaBlock.match(/^[#/]{1,2}\s+language:\s*(.+)$/m);
    if (langMatch) {
      metadata.language = sanitizeMetadataValue(langMatch[1], 20);
    }

    // Parse version (sanitize, max 20 chars)
    const versionMatch = metaBlock.match(/^[#/]{1,2}\s+version:\s*(.+)$/m);
    if (versionMatch) {
      // Drop a leading "v" so the UI's own "v" prefix doesn't double it (#5255).
      metadata.version = sanitizeMetadataValue(versionMatch[1].trim().replace(/^v(?=\d)/i, ''), 20);
    }

    // Parse author (sanitize, max 60 chars)
    const authorMatch = metaBlock.match(/^[#/]{1,2}\s+author:\s*(.+)$/m);
    if (authorMatch) {
      metadata.author = sanitizeMetadataValue(authorMatch[1], 60);
    }

    // Parse the update source (#5255). `source:` and `repository:` both work,
    // since the issue proposed the latter name. Validated when it is used, not
    // here, so a malformed value shows in the UI instead of vanishing.
    const sourceMatch = metaBlock.match(/^[#/]{1,2}\s+(?:source|repository):\s*(.+)$/m);
    if (sourceMatch) {
      metadata.source = sanitizeMetadataValue(sourceMatch[1], 200);
    }
  }

  return metadata;
};

/**
 * Get language display name from file extension
 */
const getLanguageFromExtension = (filename: string): string => {
  const ext = path.extname(filename).toLowerCase();
  switch (ext) {
    case '.py': return 'Python';
    case '.js': return 'JavaScript';
    case '.mjs': return 'JavaScript';
    case '.sh': return 'Shell';
    default: return 'Script';
  }
};

/**
 * Enumerate the scripts on disk with their parsed mm_meta metadata plus size
 * and mtime. Shared by the public listing endpoint and the authenticated
 * inventory endpoint. Returns [] when the directory is absent.
 */
export const collectScripts = (): ScriptMetadata[] => {
  const scriptsDir = getScriptsDirectory();

  if (!fs.existsSync(scriptsDir)) {
    logger.debug(`📁 Scripts directory does not exist: ${scriptsDir}`);
    return [];
  }

  const files = fs.readdirSync(scriptsDir);
  const validExtensions = ['.js', '.mjs', '.py', '.sh'];

  const scriptFiles = files
    .filter(file => validExtensions.includes(path.extname(file).toLowerCase()))
    .sort();

  return scriptFiles.map(file => {
    const filePath = path.join(scriptsDir, file);
    const scriptPath = `/data/scripts/${file}`;

    const script: ScriptMetadata = {
      path: scriptPath,
      filename: file,
      language: getLanguageFromExtension(file),
    };

    // Size + mtime for the inventory view. Errors leave the fields undefined.
    try {
      const stat = fs.statSync(filePath);
      script.sizeBytes = stat.size;
      script.lastModified = stat.mtimeMs;
    } catch {
      // ignore — fields stay undefined
    }

    // Parse mm_meta from the first 1KB (performance optimization).
    try {
      const fd = fs.openSync(filePath, 'r');
      const buffer = Buffer.alloc(1024);
      const bytesRead = fs.readSync(fd, buffer, 0, 1024, 0);
      fs.closeSync(fd);

      const content = buffer.toString('utf8', 0, bytesRead);
      const metadata = parseScriptMetadata(content, file);

      if (metadata.name) script.name = metadata.name;
      if (metadata.emoji) script.emoji = metadata.emoji;
      if (metadata.language) script.language = metadata.language;
      if (metadata.version) script.version = metadata.version;
      if (metadata.source) script.source = metadata.source;
      if (metadata.author) script.author = metadata.author;
    } catch (readError) {
      logger.debug(`📜 Could not read metadata from ${file}: ${readError}`);
    }

    return script;
  });
};

// Public endpoint to list available scripts (no CSRF or auth required).
// Exported so server.ts can mount it directly on the app (bypassing the
// apiRouter's CSRF protection) at /api/scripts.
export const scriptsEndpoint = (_req: any, res: any) => {
  try {
    const scripts = collectScripts();
    if (env.isDevelopment && scripts.length > 0) {
      logger.debug(`📜 Found ${scripts.length} script(s)`);
    }
    res.json({ scripts });
  } catch (error) {
    logger.error('❌ Error listing scripts:', error);
    res.status(500).json({ error: 'Failed to list scripts', scripts: [] });
  }
};

const router: Router = express.Router();

// Trigger settings scanned for script usage. Meshtastic auto-responder/timer/
// geofence plus the MeshCore auto-responder/timer variants (no MeshCore
// geofence). All are stored per-source.
const USAGE_SETTING_KEYS = [
  'autoResponderTriggers',
  'timerTriggers',
  'geofenceTriggers',
  'meshcoreAutoResponderTriggers',
  'meshcoreTimerTriggers',
] as const;

const safeParseArray = (json: string | undefined): unknown => {
  if (!json) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

// Authenticated inventory endpoint (issue #4942): the scripts on disk enriched
// with the automations that use each one, so orphaned/unused scripts are
// obvious. Requires settings:read since it reads every source's automation
// configuration.
router.get('/scripts/inventory', requirePermission('settings', 'read'), async (req: Request, res: Response) => {
  try {
    const scripts = collectScripts();

    // Only the sources whose settings the caller may read: the gate above
    // passes on a grant for ANY one source, and the trigger config is per
    // source (#6646 N23).
    const permitted = await listPermittedSourceIds(req.user, 'settings', 'read');
    const sources = (await databaseService.sources.getAllSources())
      .filter(s => permitted === 'all' || permitted.includes(s.id));
    const sourceIds = sources.map(s => s.id);

    // One prefix-scoped query per key across all sources — a fixed 5 round
    // trips (the USAGE_SETTING_KEYS count), NOT per-source, since each call
    // fans out over every sourceId in a single IN query. Key order is
    // irrelevant; results are merged into sourceTriggers regardless. If the
    // key list grows large, batch these into one query instead.
    const perKey: Record<string, Map<string, string>> = {};
    for (const key of USAGE_SETTING_KEYS) {
      perKey[key] = sourceIds.length
        ? await databaseService.settings.getSettingForSources(sourceIds, key)
        : new Map();
    }

    const sourceTriggers: SourceTriggers[] = sources.map(s => ({
      sourceId: s.id,
      sourceName: s.name,
      autoResponderTriggers: safeParseArray(perKey.autoResponderTriggers.get(s.id)),
      timerTriggers: safeParseArray(perKey.timerTriggers.get(s.id)),
      geofenceTriggers: safeParseArray(perKey.geofenceTriggers.get(s.id)),
      meshcoreAutoResponderTriggers: safeParseArray(perKey.meshcoreAutoResponderTriggers.get(s.id)),
      meshcoreTimerTriggers: safeParseArray(perKey.meshcoreTimerTriggers.get(s.id)),
    }));

    const usage = computeScriptUsage(sourceTriggers);

    const enriched = scripts.map(script => ({
      ...script,
      usedBy: usage.get(script.filename) ?? [],
    }));

    ok(res, { scripts: enriched });
  } catch (error) {
    logger.error('❌ Error building script inventory:', error);
    fail(res, 500, 'SCRIPT_INVENTORY_ERROR', 'Failed to build script inventory');
  }
});

// Script test endpoint - allows testing script execution with sample parameters
// Supports triggerType: 'auto-responder' (default), 'geofence', or 'timer'
//
// Admin-only (#6052/#6051). This endpoint executes arbitrary code from the
// scripts directory as the server process, so it must require at least the same
// privilege as uploading a script (which is also admin). `settings` is a
// per-source resource, and omitting `sourceIdFrom` on a global capability like
// this let any single-source settings grant reach it (AUTHZ-01); scripts are
// global infrastructure with no sourceId, so the correct gate is admin.
router.post('/scripts/test', extendRequestTimeout(SCRIPT_TEST_TIMEOUT_MS), requireAdmin(), async (req: Request, res: Response) => {
  const startTime = Date.now();
  try {
    const {
      script,
      triggerType = 'auto-responder',
      // Auto-responder specific
      trigger,
      testMessage,
      scriptArgs,
      // Geofence specific
      geofenceName,
      geofenceId,
      eventType,
      nodeLat,
      nodeLon,
      // Timer specific
      timerName,
      timerId,
      // Mock node info (optional)
      mockNode,
      // Protocol discriminator. Defaults to 'meshtastic' for backwards
      // compatibility. When 'meshcore', adds MESHCORE_* env vars so a
      // MeshCore-targeting script can branch on which stack invoked it.
      protocol = 'meshtastic',
      meshcoreSourceId,
      meshcoreDeviceType,
    } = req.body;

    // Validate based on trigger type
    if (triggerType === 'auto-responder') {
      if (!script || !trigger || !testMessage) {
        return res.status(400).json({ error: 'Missing required fields: script, trigger, testMessage' });
      }
    } else if (triggerType === 'geofence') {
      if (!script) {
        return res.status(400).json({ error: 'Missing required field: script' });
      }
    } else if (triggerType === 'timer') {
      if (!script) {
        return res.status(400).json({ error: 'Missing required field: script' });
      }
    } else {
      return res.status(400).json({ error: `Invalid triggerType: ${triggerType}. Expected 'auto-responder', 'geofence', or 'timer'` });
    }

    // Validate script path (security check)
    if (!script.startsWith('/data/scripts/') || script.includes('..')) {
      return res.status(400).json({ error: 'Invalid script path' });
    }

    // Resolve script path
    const resolvedPath = resolveScriptPath(script);
    if (!resolvedPath) {
      return res.status(400).json({ error: 'Failed to resolve script path' });
    }

    // Check if file exists
    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: 'Script file not found' });
    }

    let matchedPattern: string | null = null;
    let extractedParams: Record<string, string> = {};

    // Auto-responder: Extract parameters from test message using trigger pattern
    if (triggerType === 'auto-responder') {
      const allPatterns = normalizeTriggerPatterns(trigger);
      // Cap the number of candidate patterns to prevent user input from
      // driving an unbounded match loop.
      const MAX_PATTERNS = 100;
      const patterns = allPatterns.slice(0, MAX_PATTERNS);

      // Try each pattern until one matches
      for (const patternStr of patterns) {
        // ReDoS guard: reject overly long patterns and classic catastrophic-
        // backtracking shapes before compiling. Script-trigger patterns are
        // admin-authored but CodeQL flags the regex compile below as
        // user-controlled, so we enforce the same bounds the UI does.
        if (patternStr.length > 500) {
          return res.status(400).json({ error: 'Trigger pattern too long (max 500 characters).' });
        }
        if (/(\.\*){2,}|(\+.*\+)|(\*.*\*)|(\{[0-9]{3,}\})|(\{[0-9]+,\})/.test(patternStr)) {
          return res.status(400).json({ error: 'Trigger pattern too complex or may cause performance issues.' });
        }
        interface ParamSpec {
          name: string;
          pattern?: string;
        }
        const params: ParamSpec[] = [];
        let i = 0;

        // Extract parameter specifications
        while (i < patternStr.length) {
          if (patternStr[i] === '{') {
            const startPos = i + 1;
            let depth = 1;
            let colonPos = -1;
            let endPos = -1;

            for (let j = startPos; j < patternStr.length && depth > 0; j++) {
              if (patternStr[j] === '{') {
                depth++;
              } else if (patternStr[j] === '}') {
                depth--;
                if (depth === 0) {
                  endPos = j;
                }
              } else if (patternStr[j] === ':' && depth === 1 && colonPos === -1) {
                colonPos = j;
              }
            }

            if (endPos !== -1) {
              const paramName =
                colonPos !== -1 ? patternStr.substring(startPos, colonPos) : patternStr.substring(startPos, endPos);
              const paramPattern = colonPos !== -1 ? patternStr.substring(colonPos + 1, endPos) : undefined;

              if (!params.find(p => p.name === paramName)) {
                params.push({ name: paramName, pattern: paramPattern });
              }

              i = endPos + 1;
            } else {
              i++;
            }
          } else {
            i++;
          }
        }

        // Build regex pattern
        let regexPattern = '';
        const replacements: Array<{ start: number; end: number; replacement: string }> = [];
        i = 0;

        while (i < patternStr.length) {
          if (patternStr[i] === '{') {
            const startPos = i;
            let depth = 1;
            let endPos = -1;

            for (let j = i + 1; j < patternStr.length && depth > 0; j++) {
              if (patternStr[j] === '{') {
                depth++;
              } else if (patternStr[j] === '}') {
                depth--;
                if (depth === 0) {
                  endPos = j;
                }
              }
            }

            if (endPos !== -1) {
              const paramIndex = replacements.length;
              if (paramIndex < params.length) {
                const paramRegex = params[paramIndex].pattern || '[^\\s]+';
                replacements.push({
                  start: startPos,
                  end: endPos + 1,
                  replacement: `(${paramRegex})`,
                });
              }
              i = endPos + 1;
            } else {
              i++;
            }
          } else {
            i++;
          }
        }

        // Build the final pattern by replacing placeholders
        for (let i = 0; i < patternStr.length; i++) {
          const replacement = replacements.find(r => r.start === i);
          if (replacement) {
            regexPattern += replacement.replacement;
            i = replacement.end - 1;
          } else {
            const char = patternStr[i];
            if (/[.*+?^${}()|[\]\\]/.test(char)) {
              regexPattern += '\\' + char;
            } else {
              regexPattern += char;
            }
          }
        }

        // Length cap on the assembled regex so a pathological combination of
        // param patterns (each up to /[^\s]+/) plus a long pattern string can't
        // produce a multi-kilobyte regex that the engine spends real CPU
        // compiling. Triggers are admin-configured and 100 chars max each, so
        // 2000 chars is generous headroom. Closes CodeQL js/regex-injection #32.
        if (regexPattern.length > 2000) {
          continue;
        }
        const triggerRegex = compileUserRegex(`^${regexPattern}$`, 'i');
        const triggerMatch = testMessage.match(triggerRegex);

        if (triggerMatch) {
          extractedParams = {};
          params.forEach((param, index) => {
            // Guard against prototype-pollution / remote-property-injection:
            // only accept simple identifier-style names, never `__proto__` etc.
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(param.name)) {
              return;
            }
            Object.defineProperty(extractedParams, param.name, {
              value: triggerMatch[index + 1],
              enumerable: true,
              writable: true,
              configurable: true,
            });
          });
          matchedPattern = patternStr;
          break;
        }
      }

      if (!matchedPattern) {
        return res.status(400).json({ error: `Test message does not match trigger pattern: "${trigger}"` });
      }
    }

    // Determine interpreter based on file extension
    const ext = script.split('.').pop()?.toLowerCase();
    let interpreter: string;

    const useSystemBin = process.env.NODE_ENV !== 'production' || process.env.IS_DESKTOP === 'true';

    switch (ext) {
      case 'js':
      case 'mjs':
        interpreter = useSystemBin ? 'node' : '/usr/local/bin/node';
        break;
      case 'py':
        interpreter = useSystemBin ? 'python3' : '/opt/apprise-venv/bin/python3';
        break;
      case 'sh':
        interpreter = useSystemBin ? 'sh' : '/bin/sh';
        break;
      default:
        return res.status(400).json({ error: `Unsupported script extension: ${ext}` });
    }

    // Execute script
    const { execFile } = await import('child_process');
    const { promisify } = await import('util');
    const execFileAsync = promisify(execFile);

    // Prepare base environment variables
    const scriptEnv: Record<string, string> = {
      ...(process.env as Record<string, string>),
    };

    // Default mock node info
    const mockNodeNum = mockNode?.nodeNum?.toString() || '12345';
    const mockShortName = mockNode?.shortName || 'TEST';
    const mockLongName = mockNode?.longName || 'Test Node';
    const mockNodeLat = mockNode?.lat?.toString() || nodeLat?.toString() || '37.7749';
    const mockNodeLon = mockNode?.lon?.toString() || nodeLon?.toString() || '-122.4194';

    // Set environment variables based on trigger type
    if (triggerType === 'auto-responder') {
      scriptEnv.MESSAGE = testMessage;
      scriptEnv.FROM_NODE = mockNodeNum;
      scriptEnv.FROM_SHORT_NAME = mockShortName;
      scriptEnv.FROM_LONG_NAME = mockLongName;
      scriptEnv.PACKET_ID = '99999';
      scriptEnv.TRIGGER = Array.isArray(trigger) ? trigger.join(', ') : trigger;
      // Add extracted parameters as PARAM_* environment variables
      Object.entries(extractedParams).forEach(([key, value]) => {
        scriptEnv[`PARAM_${key}`] = value;
      });
    } else if (triggerType === 'geofence') {
      scriptEnv.GEOFENCE_NAME = geofenceName || 'Test Geofence';
      scriptEnv.GEOFENCE_ID = geofenceId || 'test-geofence-id';
      scriptEnv.GEOFENCE_EVENT = eventType || 'entry';
      scriptEnv.EVENT = eventType || 'entry';
      scriptEnv.NODE_LAT = mockNodeLat;
      scriptEnv.NODE_LON = mockNodeLon;
      scriptEnv.NODE_NUM = mockNodeNum;
      scriptEnv.NODE_ID = mockNodeNum;
      scriptEnv.SHORT_NAME = mockShortName;
      scriptEnv.LONG_NAME = mockLongName;
      scriptEnv.DISTANCE_TO_CENTER = '0.5'; // Test distance in km
    } else if (triggerType === 'timer') {
      scriptEnv.TIMER_NAME = timerName || 'Test Timer';
      scriptEnv.TIMER_ID = timerId || 'test-timer-id';
      scriptEnv.TIMER_SCRIPT = script;
    }

    // Common environment variables for all trigger types
    const meshtasticIp = process.env.MESHTASTIC_NODE_IP || process.env.MESHTASTIC_IP || process.env.NODE_IP || '127.0.0.1';
    const meshtasticPort = process.env.MESHTASTIC_NODE_PORT || process.env.MESHTASTIC_PORT || process.env.NODE_PORT || '4403';
    scriptEnv.IP = meshtasticIp;
    scriptEnv.PORT = meshtasticPort;
    scriptEnv.MESHTASTIC_IP = meshtasticIp;
    scriptEnv.MESHTASTIC_PORT = meshtasticPort;
    scriptEnv.VERSION = process.env.VERSION || 'test';

    // Protocol discriminator. Leaves the MESHTASTIC_* vars in place
    // (harmless for MeshCore scripts) but adds MESHCORE_* so scripts
    // can branch on which stack invoked them.
    if (protocol === 'meshcore') {
      scriptEnv.MESHCORE_SOURCE_ID = String(meshcoreSourceId || 'test-source');
      scriptEnv.MESHCORE_DEVICE_TYPE = String(meshcoreDeviceType || 'companion');
    }

    // Build script arguments if provided.
    const scriptArgList: string[] = [resolvedPath];
    if (scriptArgs) {
      // MISC-06 (#6076): tokenize the template into argv FIRST, then expand the
      // tokens inside each resulting element. Expanding before the split let a
      // user-controlled token value (e.g. a SHORT_NAME of "legit --flag x")
      // break into extra argv elements. Per-element expansion keeps each token's
      // value confined to the single argument it appears in.
      const rawParts = (scriptArgs.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [])
        .map((arg: string) => arg.replace(/^["']|["']$/g, ''));

      const expandArg = (arg: string): string => {
        let out = arg
          .replace(/\{IP\}/g, scriptEnv.IP)
          .replace(/\{PORT\}/g, scriptEnv.PORT)
          .replace(/\{VERSION\}/g, scriptEnv.VERSION)
          .replace(/\{NODE_ID\}/g, mockNodeNum)
          .replace(/\{NODE_NUM\}/g, mockNodeNum)
          .replace(/\{SHORT_NAME\}/g, mockShortName)
          .replace(/\{LONG_NAME\}/g, mockLongName);

        if (triggerType === 'geofence') {
          out = out
            .replace(/\{GEOFENCE_NAME\}/g, scriptEnv.GEOFENCE_NAME)
            .replace(/\{EVENT\}/g, scriptEnv.GEOFENCE_EVENT)
            .replace(/\{NODE_LAT\}/g, mockNodeLat)
            .replace(/\{NODE_LON\}/g, mockNodeLon);
        }
        return out;
      };

      scriptArgList.push(...rawParts.map(expandArg));
    }

    try {
      const { stdout, stderr } = await execFileAsync(interpreter, scriptArgList, {
        timeout: 30000,
        // Strip server secrets + block Python module shadowing (INJ-01/MISC-01).
        env: buildScriptChildEnv(scriptEnv, ext ?? ''),
        maxBuffer: 1024 * 1024, // 1MB max output
      });

      const executionTimeMs = Date.now() - startTime;
      // Stored Script Secrets are masked in everything this route returns
      // (no API returns a secret value; the parsed fields below derive from these).
      const output = scrubScriptSecrets(stdout.trim());
      const errorOutput = scrubScriptSecrets(stderr.trim());

      // Parse JSON output to extract "would send" messages
      let wouldSendMessages: string[] = [];
      let returnValue: unknown = null;

      if (output) {
        try {
          const parsed = JSON.parse(output);
          returnValue = parsed;
          // Look for response/responses fields that indicate messages to send
          if (parsed.response) {
            wouldSendMessages = Array.isArray(parsed.response) ? parsed.response : [parsed.response];
          } else if (parsed.responses) {
            wouldSendMessages = Array.isArray(parsed.responses) ? parsed.responses : [parsed.responses];
          } else if (typeof parsed === 'string') {
            wouldSendMessages = [parsed];
          }
        } catch {
          // Not JSON - the output itself might be the message
          if (output && output !== '(no output)') {
            wouldSendMessages = [output];
          }
        }
      }

      return res.json({
        success: true,
        stdout: output || '(no output)',
        stderr: errorOutput || undefined,
        wouldSendMessages,
        returnValue,
        extractedParams: triggerType === 'auto-responder' ? extractedParams : undefined,
        matchedPattern: triggerType === 'auto-responder' ? matchedPattern : undefined,
        executionTimeMs,
      });
    } catch (error: any) {
      const executionTimeMs = Date.now() - startTime;

      // Handle execution errors
      if (error.code === 'ETIMEDOUT' || error.signal === 'SIGTERM') {
        return res.status(408).json({
          success: false,
          error: 'Script execution timed out after 30 seconds',
          executionTimeMs,
        });
      }

      // Handle Windows EPERM errors gracefully (process may have already terminated)
      if (error.code === 'EPERM' && process.platform === 'win32') {
        // On Windows, EPERM can occur when trying to kill a process that's already dead
        // If we got stdout/stderr before the error, return that
        if (error.stdout || error.stderr) {
          const output = scrubScriptSecrets(error.stdout?.toString().trim() || '');
          let wouldSendMessages: string[] = [];
          let returnValue: unknown = null;

          if (output) {
            try {
              const parsed = JSON.parse(output);
              returnValue = parsed;
              if (parsed.response) {
                wouldSendMessages = Array.isArray(parsed.response) ? parsed.response : [parsed.response];
              } else if (parsed.responses) {
                wouldSendMessages = Array.isArray(parsed.responses) ? parsed.responses : [parsed.responses];
              }
            } catch {
              if (output) wouldSendMessages = [output];
            }
          }

          return res.json({
            success: true,
            stdout: output || '(no output)',
            stderr: scrubScriptSecrets(error.stderr?.toString().trim() || '') || undefined,
            wouldSendMessages,
            returnValue,
            extractedParams: triggerType === 'auto-responder' ? extractedParams : undefined,
            matchedPattern: triggerType === 'auto-responder' ? matchedPattern : undefined,
            executionTimeMs,
          });
        }
        // Otherwise, return a more user-friendly error
        return res.status(500).json({
          success: false,
          error: 'Script execution completed but encountered a cleanup error (this is usually harmless)',
          stderr: scrubScriptSecrets(error.stderr?.toString() || '') || undefined,
          executionTimeMs,
        });
      }

      return res.status(500).json({
        success: false,
        error: scrubScriptSecrets(error.message || 'Script execution failed'),
        stderr: scrubScriptSecrets(error.stderr?.toString() || '') || undefined,
        executionTimeMs,
      });
    }
  } catch (error: any) {
    const executionTimeMs = Date.now() - startTime;
    // Message only (scrubbed): an execFile error would quote the script's stderr.
    logger.error('❌ Error testing script:', scrubScriptSecrets(String(error?.message ?? error)));
    return res.status(500).json({
      success: false,
      error: scrubScriptSecrets(error.message || 'Internal server error'),
      executionTimeMs,
    });
  }
});

// HTTP trigger test endpoint - allows testing HTTP triggers safely through backend proxy.
//
// Needs settings:write (#6646 N23), the permission that saving an HTTP trigger
// needs: the route fetches a LAN-reachable URL and echoes part of the body, so
// a read-only grant must not reach it. A user who can save the trigger can
// already make the server fetch its URL, so this adds no new reach for them.
router.post('/http/test', requirePermission('settings', 'write'), async (req: Request, res: Response) => {
  try {
    const { url } = req.body;

    if (!url) {
      return res.status(400).json({ error: 'Missing required field: url' });
    }

    // Validate URL
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      return res.status(400).json({ error: 'Invalid URL format' });
    }

    // Security: Only allow HTTP and HTTPS protocols
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return res.status(400).json({ error: 'Only HTTP and HTTPS URLs are allowed' });
    }

    // Make the HTTP request with timeout
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    try {
      const response = await safeFetch(url, {
        method: 'GET',
        headers: {
          Accept: 'text/plain, text/*, application/json',
          'User-Agent': 'MeshMonitor/AutoResponder-Test',
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        return res.status(response.status).json({
          error: `HTTP ${response.status}: ${response.statusText}`,
        });
      }

      const text = await response.text();

      return res.json({
        result: text.substring(0, 500) + (text.length > 500 ? '...' : ''),
        status: response.status,
        statusText: response.statusText,
      });
    } catch (fetchError: any) {
      clearTimeout(timeoutId);

      if (fetchError instanceof SsrfBlockedError) {
        logger.warn(`HTTP test blocked by SSRF guard (${fetchError.reason}): ${url}`);
        return res.status(400).json({ error: 'URL target not allowed' });
      }

      if (fetchError.name === 'AbortError') {
        return res.status(408).json({ error: 'Request timed out after 10 seconds' });
      }

      return res.status(500).json({
        error: fetchError.message || 'Failed to fetch URL',
      });
    }
  } catch (error: any) {
    logger.error('❌ Error testing HTTP trigger:', error);
    return res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

// Script import endpoint - upload a script file.
//
// Admin-only (#6052/#6051). Uploading a script places executable code in the
// scripts directory that the auto-responder, timers, geofence triggers and the
// automation engine will run as the server process — i.e. remote code
// execution. `settings` is per-source, so the prior check granted this to any
// user holding settings:write on a single source (AUTHZ-01). Scripts are global
// with no sourceId to scope against, so this is gated on admin.
router.post(
  '/scripts/import',
  requireAdmin(),
  express.raw({ type: '*/*', limit: '5mb' }),
  async (req: Request, res: Response) => {
    try {
      const filename = req.headers['x-filename'] as string;

      if (!filename) {
        return res.status(400).json({ error: 'Filename header (x-filename) is required' });
      }

      // Security: Validate filename
      const sanitizedFilename = path.basename(filename); // Remove any path components
      const ext = path.extname(sanitizedFilename).toLowerCase();
      const validExtensions = ['.js', '.mjs', '.py', '.sh'];

      if (!validExtensions.includes(ext)) {
        return res.status(400).json({ error: `Invalid file extension. Allowed: ${validExtensions.join(', ')}` });
      }

      const scriptsDir = getScriptsDirectory();
      const resolvedScriptsDir = path.resolve(scriptsDir);
      const filePath = path.resolve(path.join(scriptsDir, sanitizedFilename));

      // Defense in depth: reject any filename that, after resolution, would
      // escape the scripts directory (e.g. symlink tricks or odd basename edge
      // cases). path.basename() already stripped path components above.
      if (!filePath.startsWith(resolvedScriptsDir + path.sep)) {
        return res.status(400).json({ error: 'Invalid filename' });
      }

      // Ensure scripts directory exists
      if (!fs.existsSync(scriptsDir)) {
        fs.mkdirSync(scriptsDir, { recursive: true });
      }

      // Write file
      fs.writeFileSync(filePath, req.body);

      // Set executable permissions (Unix-like systems)
      if (process.platform !== 'win32') {
        fs.chmodSync(filePath, 0o755);
      }

      logger.info(`✅ Script imported: ${sanitizedFilename}`);
      res.json({ success: true, filename: sanitizedFilename, path: `/data/scripts/${sanitizedFilename}` });
    } catch (error: any) {
      logger.error('❌ Error importing script:', error);
      res.status(500).json({ error: error.message || 'Failed to import script' });
    }
  }
);

// Script export endpoint - download selected scripts as zip
router.post('/scripts/export', requirePermission('settings', 'read'), async (req: Request, res: Response) => {
  try {
    const { scripts } = req.body;

    if (!Array.isArray(scripts) || scripts.length === 0) {
      return fail(res, 400, 'INVALID_INPUT', 'Scripts array is required');
    }
    // Each entry is a `/data/scripts/...` path. Reject anything else up front:
    // the loop below calls string methods on it, and once the zip stream is
    // piped a thrown error can no longer become a clean 4xx.
    if (!scripts.every((entry: unknown) => typeof entry === 'string')) {
      return fail(res, 400, 'INVALID_INPUT', 'Each script must be a path string');
    }

    const scriptsDir = getScriptsDirectory();
    // archiver v8 exposes only named class exports; @types/archiver still ships v7 types.
    const { ZipArchive } = (await import('archiver')) as unknown as {
      ZipArchive: new (opts: import('archiver').ArchiverOptions) => import('archiver').Archiver;
    };
    const archive = new ZipArchive({ zlib: { level: 9 } });

    res.attachment('scripts-export.zip');
    archive.pipe(res);

    for (const scriptPath of scripts) {
      // Validate script path
      if (!scriptPath.startsWith('/data/scripts/') || scriptPath.includes('..')) {
        logger.warn(`⚠️  Skipping invalid script path: ${scriptPath}`);
        continue;
      }

      const filename = path.basename(scriptPath);
      const filePath = path.join(scriptsDir, filename);

      if (fs.existsSync(filePath)) {
        archive.file(filePath, { name: filename });
      } else {
        logger.warn(`⚠️  Script not found: ${filename}`);
      }
    }

    await archive.finalize();
    logger.debug(`✅ Exported ${scripts.length} script(s) as zip`);
  } catch (error: any) {
    logger.error('❌ Error exporting scripts:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message || 'Failed to export scripts' });
    }
  }
});

// Script dependency management (Option A): declare deps via manifests in the
// scripts directory (requirements.txt / package.json) and install them next to
// the scripts. Status is settings:read; installing runs third-party code so it
// requires settings:write.
router.get('/scripts/dependencies', requirePermission('settings', 'read'), async (_req: Request, res: Response) => {
  try {
    res.json(await getDependencyStatus());
  } catch (error) {
    logger.error('[API] Error getting script dependency status:', error);
    res.status(500).json({ error: 'Failed to get script dependency status' });
  }
});

// Admin-only (#6052/#6051/#6056): installing downloads and runs third-party
// package code next to the scripts. Same global-RCE reasoning as import/test.
router.post('/scripts/dependencies/install', extendRequestTimeout(SCRIPT_DEPENDENCY_INSTALL_TIMEOUT_MS), requireAdmin(), async (_req: Request, res: Response) => {
  try {
    const result = await installDependencies();
    res.status(result.success ? 200 : 400).json(result);
  } catch (error) {
    logger.error('[API] Error installing script dependencies:', error);
    res.status(500).json({ success: false, log: '', error: 'Failed to install script dependencies' });
  }
});

// Script update checks and one-click updates (#5255).
//
// Checking reaches out to GitHub, so it is never automatic: the UI asks, an
// admin reads the result, and installing new code needs settings:write.
router.get('/scripts/updates', requirePermission('settings', 'read'), async (_req: Request, res: Response) => {
  try {
    const scriptsDir = getScriptsDirectory();
    const scripts = collectScripts();
    const results = await Promise.all(
      scripts.map(script => checkScriptForUpdate(scriptsDir, {
        filename: script.filename,
        version: script.version ?? null,
        source: script.source ?? null,
      }))
    );
    ok(res, { scripts: results, checkedAt: Date.now() });
  } catch (error) {
    logger.error('[API] Error checking scripts for updates:', error);
    fail(res, 500, 'SCRIPT_UPDATE_CHECK_FAILED', 'Failed to check scripts for updates');
  }
});

// Point a script at a GitHub file, for scripts whose own mm_meta names none.
// Admin-only (#6051): feeds the update endpoint, which fetches and writes code.
router.put('/scripts/:filename/source', requireAdmin(), async (req: Request, res: Response) => {
  const filename = path.basename(req.params.filename);
  try {
    if (!fs.existsSync(path.join(getScriptsDirectory(), filename))) {
      return fail(res, 404, 'SCRIPT_NOT_FOUND', 'Script not found');
    }
    const value = typeof req.body?.source === 'string' ? req.body.source : null;
    const parsed = await setManualScriptSource(filename, value);
    ok(res, { filename, source: parsed });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to set the update source';
    logger.warn(`[API] Rejected update source for ${filename}: ${message}`);
    fail(res, 400, 'SCRIPT_SOURCE_INVALID', message);
  }
});

// Admin-only (#6051): fetches code from GitHub and writes it into the scripts
// directory, so it carries the same RCE weight as import.
router.post('/scripts/:filename/update', requireAdmin(), async (req: Request, res: Response) => {
  const filename = path.basename(req.params.filename);
  try {
    const scriptsDir = getScriptsDirectory();
    const script = collectScripts().find(s => s.filename === filename);
    if (!script) return fail(res, 404, 'SCRIPT_NOT_FOUND', 'Script not found');

    const result = await applyScriptUpdate(scriptsDir, {
      filename,
      version: script.version ?? null,
      source: script.source ?? null,
    });
    // Hand back this script's fresh status so the UI can refresh one card
    // instead of re-checking every script against GitHub.
    const status = await checkScriptForUpdate(scriptsDir, {
      filename,
      version: result.newVersion,
      source: script.source ?? null,
    });
    ok(res, { ...result, status });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to update the script';
    logger.error(`[API] Error updating script ${filename}: ${message}`);
    fail(res, 400, 'SCRIPT_UPDATE_FAILED', message);
  }
});

// Admin-only (#6051): rewrites the on-disk script from a backup copy.
router.post('/scripts/:filename/rollback', requireAdmin(), async (req: Request, res: Response) => {
  const filename = path.basename(req.params.filename);
  try {
    const scriptsDir = getScriptsDirectory();
    const result = rollbackScriptUpdate(scriptsDir, filename);
    const script = collectScripts().find(s => s.filename === filename);
    const status = await checkScriptForUpdate(scriptsDir, {
      filename,
      version: script?.version ?? result.restoredVersion,
      source: script?.source ?? null,
    });
    ok(res, { ...result, status });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to roll back the script';
    logger.error(`[API] Error rolling back script ${filename}: ${message}`);
    fail(res, 400, 'SCRIPT_ROLLBACK_FAILED', message);
  }
});

// Script delete endpoint. Admin-only (#6051): part of the admin-gated script
// management surface, matching import/update/rollback.
router.delete('/scripts/:filename', requireAdmin(), async (req: Request, res: Response) => {
  try {
    const filename = req.params.filename;

    // Security: Validate filename
    const sanitizedFilename = path.basename(filename);

    const scriptsDir = getScriptsDirectory();
    const filePath = path.join(scriptsDir, sanitizedFilename);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Script not found' });
    }

    fs.unlinkSync(filePath);
    logger.info(`✅ Script deleted: ${sanitizedFilename}`);
    res.json({ success: true, filename: sanitizedFilename });
  } catch (error: any) {
    logger.error('❌ Error deleting script:', error);
    res.status(500).json({ error: error.message || 'Failed to delete script' });
  }
});

export default router;
