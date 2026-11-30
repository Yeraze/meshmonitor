/**
 * In-process call into a v1 REST handler, for the MCP server.
 *
 * MCP tools must return exactly what the v1 API returns to the same user: the
 * same per-source permission gate, channel filtering, position redaction and
 * `default` alias. Rather than re-implement any of that, a tool calls the v1
 * handler itself (exported from `routes/v1/*.ts`) behind the same
 * `attachSource(resource, action)` gate the v1 router mounts in front of it.
 *
 * No HTTP loopback: the handler gets a minimal request carrying the
 * authenticated user, and a response that captures `status()` / `json()`.
 * The v1 handlers read only `req.user`, `req.params`, `req.query`,
 * `req.source`, `req.ip` (and `req.body` on writes, which MCP does not call);
 * they answer only through `res.status()` / `res.json()`.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { User } from '../../types/auth.js';
import type { PermissionAction, ResourceType } from '../../types/permission.js';
import { attachSource } from '../routes/v1/sourceParam.js';

export type V1Handler = (req: Request, res: Response) => Promise<unknown> | unknown;

export interface V1Gate {
  resource: ResourceType;
  action: PermissionAction;
}

export interface V1Call {
  user: User;
  /** Source id or the `default` alias. Required when `gate` is set. */
  sourceId?: string;
  params?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined>;
  /** The `attachSource` gate the v1 router mounts in front of this handler. */
  gate?: V1Gate;
}

export interface V1Result {
  status: number;
  body: unknown;
}

class CapturedResponse {
  statusCode = 200;
  body: unknown = undefined;
  finished = false;
  private headers: Record<string, unknown> = {};

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(body: unknown): this {
    this.body = body;
    this.finished = true;
    return this;
  }

  send(body: unknown): this {
    return this.json(body);
  }

  setHeader(name: string, value: unknown): this {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  set(name: string, value: unknown): this {
    return this.setHeader(name, value);
  }

  getHeader(name: string): unknown {
    return this.headers[name.toLowerCase()];
  }
}

function stringQuery(query: V1Call['query']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v !== undefined && v !== null) out[k] = String(v);
  }
  return out;
}

async function runGate(gate: RequestHandler, req: Request, res: CapturedResponse): Promise<boolean> {
  let passed = false;
  const next: NextFunction = (err?: unknown) => {
    if (err) throw err;
    passed = true;
  };
  await gate(req, res as unknown as Response, next);
  return passed && !res.finished;
}

const gateCache = new Map<string, RequestHandler>();
function gateFor({ resource, action }: V1Gate): RequestHandler {
  const key = `${resource}:${action}`;
  let gate = gateCache.get(key);
  if (!gate) {
    gate = attachSource(resource, action);
    gateCache.set(key, gate);
  }
  return gate;
}

export async function invokeV1(handler: V1Handler, call: V1Call): Promise<V1Result> {
  const params: Record<string, string> = { ...(call.params ?? {}) };
  if (call.sourceId !== undefined) params.sourceId = call.sourceId;
  const req = {
    user: call.user,
    params,
    query: stringQuery(call.query),
    body: {},
    headers: {},
    ip: 'mcp',
    method: 'GET',
    path: '/mcp',
    socket: { remoteAddress: 'mcp' },
  } as unknown as Request;
  const res = new CapturedResponse();

  if (call.gate) {
    if (call.sourceId === undefined) {
      return { status: 400, body: { success: false, error: 'sourceId is required' } };
    }
    const passed = await runGate(gateFor(call.gate), req, res);
    if (!passed) return { status: res.statusCode, body: res.body };
  }

  await handler(req, res as unknown as Response);
  if (!res.finished) {
    return { status: 500, body: { success: false, error: 'Handler produced no response' } };
  }
  return { status: res.statusCode, body: res.body };
}
