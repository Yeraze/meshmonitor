/**
 * MCP server endpoint (Streamable HTTP), mounted at `/mcp` only when
 * ENABLE_MCP_SERVER=true. See docs/features/mcp-server.md.
 *
 * Mounted behind `mcpLimiter` and `requireAPIToken()`, so every request
 * (initialize, every later POST, GET stream, DELETE) re-validates the Bearer
 * token: revoking the token ends the agent's access on its next request.
 *
 * Sessions are stateful (`mcp-session-id`). Each is bound at initialize to the
 * user that opened it; a request for that session from any other user is
 * refused with 403, whatever token it carries.
 */
import { randomUUID } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { User } from '../../types/auth.js';
import { buildMcpServer } from '../mcp/mcpServerFactory.js';
import { fail } from '../utils/apiResponse.js';
import { logger } from '../../utils/logger.js';

/** Sessions idle this long are closed on the next request. */
export const MCP_SESSION_IDLE_MS = 30 * 60_000;
export const MCP_MAX_SESSIONS = 100;
export const MCP_MAX_SESSIONS_PER_USER = 10;

interface McpSession {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  userId: number;
  user: User;
  lastSeen: number;
}

const sessions = new Map<string, McpSession>();

function closeSession(id: string): void {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  void s.transport.close().catch(() => undefined);
}

function sweepIdle(now: number): void {
  for (const [id, s] of sessions) {
    if (now - s.lastSeen > MCP_SESSION_IDLE_MS) closeSession(id);
  }
}

/** Test hook: drop every session. */
export function resetMcpSessionsForTests(): void {
  for (const id of [...sessions.keys()]) closeSession(id);
}

/** Resolve the request's session, enforcing the session → user binding. */
function sessionFor(req: Request, res: Response): McpSession | null {
  const id = req.header('mcp-session-id');
  if (!id) {
    fail(res, 400, 'MCP_SESSION_REQUIRED', 'mcp-session-id header is required');
    return null;
  }
  const s = sessions.get(id);
  if (!s) {
    fail(res, 404, 'MCP_SESSION_NOT_FOUND', 'Unknown or expired MCP session; initialize again');
    return null;
  }
  const user = req.user as User;
  if (s.userId !== user.id) {
    logger.warn(`[mcp] session ${id} belongs to user ${s.userId}, request from user ${user.id}: refused`);
    fail(res, 403, 'MCP_SESSION_USER_MISMATCH', 'This MCP session belongs to another user');
    return null;
  }
  s.user = user;
  s.lastSeen = Date.now();
  return s;
}

const router = express.Router();

router.post('/', async (req: Request, res: Response) => {
  try {
    sweepIdle(Date.now());
    if (req.header('mcp-session-id')) {
      const s = sessionFor(req, res);
      if (!s) return;
      await s.transport.handleRequest(req, res, req.body);
      return;
    }
    if (!isInitializeRequest(req.body)) {
      return fail(res, 400, 'MCP_NOT_INITIALIZED', 'Send an initialize request first');
    }
    const user = req.user as User;
    const mine = [...sessions.values()].filter((s) => s.userId === user.id).length;
    if (sessions.size >= MCP_MAX_SESSIONS || mine >= MCP_MAX_SESSIONS_PER_USER) {
      return fail(res, 429, 'MCP_TOO_MANY_SESSIONS', 'Too many open MCP sessions; close one first');
    }

    // The transport and the server each need the session; it is filled in below.
    const holder: { session?: McpSession } = {};
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        if (holder.session) sessions.set(id, holder.session);
      },
    });
    const server = buildMcpServer(() => holder.session?.user ?? user);
    holder.session = { transport, server, userId: user.id, user, lastSeen: Date.now() };
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    logger.error('[mcp] POST failed:', error);
    if (!res.headersSent) fail(res, 500, 'INTERNAL_ERROR', 'MCP request failed');
  }
});

async function sessionRequest(req: Request, res: Response): Promise<void> {
  try {
    const s = sessionFor(req, res);
    if (!s) return;
    await s.transport.handleRequest(req, res);
    if (req.method === 'DELETE' && s.transport.sessionId) sessions.delete(s.transport.sessionId);
  } catch (error) {
    logger.error(`[mcp] ${req.method} failed:`, error);
    if (!res.headersSent) fail(res, 500, 'INTERNAL_ERROR', 'MCP request failed');
  }
}

router.get('/', sessionRequest);
router.delete('/', sessionRequest);

export default router;
