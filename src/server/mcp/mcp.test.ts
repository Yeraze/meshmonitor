/**
 * MCP server (read tier): permission gating, session binding, and zero transmit.
 * Real auth (requireAPIToken + real tokens) and real permission rows via the
 * route harness; the SDK's own client over a real HTTP listener.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import databaseService from '../../services/database.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { requireAPIToken } from '../auth/authMiddleware.js';
import mcpRouter, { resetMcpSessionsForTests } from '../routes/mcpRoutes.js';
import v1Router from '../routes/v1/index.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import type { ISourceManager } from '../sourceManagerRegistry.js';
import { getEnvironmentConfig, resetEnvironmentConfig } from '../config/environment.js';
import { readFileSync } from 'node:fs';
import { V1_GATES } from './mcpServerFactory.js';

const READ_TOOLS = [
  'whoami', 'list_sources', 'get_status', 'list_nodes', 'get_node', 'list_channels', 'list_messages',
  'search_messages', 'get_telemetry', 'list_traceroutes', 'list_neighbors', 'list_packets', 'get_recent_activity',
];

let h: RouteTestHarness;
let server: http.Server;
let base: string;
const clients: Client[] = [];

async function connect(token: string): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  clients.push(client);
  return { client, transport };
}

function parse(r: Awaited<ReturnType<Client['callTool']>>): any {
  const c = (r.content as Array<{ type: string; text: string }>)[0];
  return JSON.parse(c.text);
}

async function seed() {
  const now = Date.now();
  const nodes = databaseService.nodes;
  await nodes.upsertNode({ nodeNum: 1, nodeId: '!00000001', longName: 'Alpha', shortName: 'ALPH', lastHeard: Math.floor(now / 1000), channel: 0 } as never, h.sourceA);
  await nodes.upsertNode({ nodeNum: 2, nodeId: '!00000002', longName: 'Hidden', shortName: 'HIDE', lastHeard: Math.floor(now / 1000), channel: 1 } as never, h.sourceA);
  await nodes.upsertNode({ nodeNum: 3, nodeId: '!00000003', longName: 'OtherSrc', shortName: 'OTHR', lastHeard: Math.floor(now / 1000), channel: 0 } as never, h.sourceB);
  const msg = (id: string, channel: number, sourceId: string) => databaseService.messages.insertMessage({
    id, fromNodeNum: 1, toNodeNum: 0xffffffff, fromNodeId: '!00000001', toNodeId: '!ffffffff',
    text: `text ${id}`, channel, portnum: 1, timestamp: now, rxTime: now, createdAt: now,
  } as never, sourceId);
  await msg('mcp-a0', 0, h.sourceA);
  await msg('mcp-a1', 1, h.sourceA);
  await msg('mcp-b0', 0, h.sourceB);
}

beforeEach(async () => {
  h = await createRouteTestApp({
    useOptionalAuth: false,
    mount: (app) => {
      app.use('/mcp', requireAPIToken(), mcpRouter);
      app.use('/api/v1', v1Router);
    },
  });
  await seed();
  server = http.createServer(h.app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  resetMcpSessionsForTests();
  await new Promise<void>((r) => server.close(() => r()));
  await sourceManagerRegistry.removeManager(h.sourceA).catch(() => undefined);
  await h.cleanup();
});

describe('MCP server: surface', () => {
  it('lists exactly the read tools and the four resources', async () => {
    const { client } = await connect(await h.tokenFor(h.admin));
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual([...READ_TOOLS].sort());
    expect(tools.some((n) => /send|request_|reboot|config|manage|admin/.test(n))).toBe(false);
    const resources = (await client.listResources()).resources.map((r) => r.uri).sort();
    expect(resources).toEqual(['meshmonitor://sources', 'meshmonitor://status']);
    const templates = (await client.listResourceTemplates()).resourceTemplates.map((t) => t.uriTemplate).sort();
    expect(templates).toEqual(['meshmonitor://messages/{sourceId}', 'meshmonitor://nodes/{sourceId}']);
  });

  it('is off unless ENABLE_MCP_SERVER=true', () => {
    const saved = process.env.ENABLE_MCP_SERVER;
    try {
      delete process.env.ENABLE_MCP_SERVER;
      resetEnvironmentConfig();
      expect(getEnvironmentConfig().mcpServerEnabled).toBe(false);
      process.env.ENABLE_MCP_SERVER = 'true';
      resetEnvironmentConfig();
      expect(getEnvironmentConfig().mcpServerEnabled).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.ENABLE_MCP_SERVER;
      else process.env.ENABLE_MCP_SERVER = saved;
      resetEnvironmentConfig();
    }
  });
});

describe('MCP server: auth and permissions', () => {
  it('refuses requests without a valid API token', async () => {
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };
    await request(h.app).post('/mcp').send(init).expect(401);
    await request(h.app).post('/mcp').set('Authorization', 'Bearer mm_v1_nope').send(init).expect(401);
  });

  it('denies a user with no grants, on every per-source tool', async () => {
    const { client } = await connect(await h.tokenFor(h.limited));
    expect(parse(await client.callTool({ name: 'list_sources', arguments: {} }))).toEqual([]);
    for (const name of ['get_status', 'list_nodes', 'list_channels', 'list_messages', 'list_traceroutes', 'list_neighbors', 'list_packets']) {
      const r = await client.callTool({ name, arguments: { sourceId: h.sourceA } });
      expect(r.isError, name).toBe(true);
      expect(parse(r).status, name).toBe(403);
    }
  });

  it('allows a grant on source A only, and applies v1 channel filtering', async () => {
    await h.grant(h.limited.id, 'nodes', 'read', h.sourceA);
    await databaseService.auth.createPermission({
      userId: h.limited.id, resource: 'channel_0', sourceId: h.sourceA,
      canRead: true, canWrite: false, canViewOnMap: true, grantedBy: h.admin.id,
    } as never);
    await h.grant(h.limited.id, 'messages', 'read', h.sourceA);
    const token = await h.tokenFor(h.limited);
    const { client } = await connect(token);

    const nodes = parse(await client.callTool({ name: 'list_nodes', arguments: { sourceId: h.sourceA } }));
    expect(nodes.map((n: any) => n.nodeId)).toEqual(['!00000001']); // channel-1 node filtered out
    const msgs = parse(await client.callTool({ name: 'list_messages', arguments: { sourceId: h.sourceA } }));
    expect(msgs.map((m: any) => m.id)).toEqual(['mcp-a0']); // channel-1 message filtered out

    const other = await client.callTool({ name: 'list_nodes', arguments: { sourceId: h.sourceB } });
    expect(other.isError).toBe(true);
    expect(parse(other).status).toBe(403);

    // Same token over the REST API returns the same rows.
    const rest = await request(h.app).get(`/api/v1/sources/${h.sourceA}/messages`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(rest.body.data).toEqual(msgs);
  });

  it('lets an admin read every source', async () => {
    const { client } = await connect(await h.tokenFor(h.admin));
    for (const sid of [h.sourceA, h.sourceB]) {
      const r = await client.callTool({ name: 'list_nodes', arguments: { sourceId: sid, active: false } });
      expect(r.isError).toBeFalsy();
      expect(parse(r).length).toBeGreaterThan(0);
    }
    const who = parse(await client.callTool({ name: 'whoami', arguments: {} }));
    expect(who).toMatchObject({ id: h.admin.id, isAdmin: true });
  });
});

describe('MCP server: list_messages filters', () => {
  it('accepts channel -1 (DMs only) and combines channel with since', async () => {
    const now = Date.now();
    const add = (id: string, channel: number, ts: number, to = '!ffffffff') => databaseService.messages.insertMessage({
      id, fromNodeNum: 1, toNodeNum: to === '!ffffffff' ? 0xffffffff : 9, fromNodeId: '!00000001', toNodeId: to,
      text: id, channel, portnum: 1, timestamp: ts, rxTime: ts, createdAt: ts,
    } as never, h.sourceA);
    await add('mcp-old0', 0, now - 3_600_000);
    await add('mcp-dm', -1, now, '!00000009');
    const { client } = await connect(await h.tokenFor(h.admin));

    const recent = parse(await client.callTool({ name: 'list_messages',
      arguments: { sourceId: h.sourceA, channel: 0, since: now - 60_000 } }));
    expect(recent.map((m: any) => m.id)).toEqual(['mcp-a0']); // mcp-old0 is before since

    const dms = await client.callTool({ name: 'list_messages', arguments: { sourceId: h.sourceA, channel: -1 } });
    expect(dms.isError).toBeFalsy();
    expect(parse(dms).map((m: any) => m.id)).toEqual(['mcp-dm']);
  });
});

describe('MCP server: sessions', () => {
  it('refuses a session used with another user\'s token', async () => {
    await h.grant(h.limited.id, 'nodes', 'read', h.sourceA);
    const { transport } = await connect(await h.tokenFor(h.limited));
    const sid = transport.sessionId!;
    const res = await request(h.app).post('/mcp')
      .set('Authorization', `Bearer ${await h.tokenFor(h.admin)}`)
      .set('mcp-session-id', sid)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MCP_SESSION_USER_MISMATCH');
  });

  it('stops working once the token is replaced', async () => {
    const { client } = await connect(await h.tokenFor(h.admin));
    await client.callTool({ name: 'list_sources', arguments: {} });
    await h.tokenFor(h.admin); // a new token revokes the old one
    await expect(client.callTool({ name: 'list_sources', arguments: {} })).rejects.toThrow();
  });
});

describe('MCP server: zero transmit', () => {
  it('calls no send/request method on a source manager across every tool', async () => {
    const calls: string[] = [];
    const fake = new Proxy({} as Record<string, unknown>, {
      get(_t, prop) {
        if (prop === 'sourceId') return h.sourceA;
        if (prop === 'sourceType') return 'meshtastic_tcp';
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        return (..._args: unknown[]) => {
          calls.push(String(prop));
          if (prop === 'getStatus') return { connected: false };
          return {};
        };
      },
    });
    await sourceManagerRegistry.addManager(fake as unknown as ISourceManager);
    calls.length = 0;
    const { client } = await connect(await h.tokenFor(h.admin));
    const args: Record<string, Record<string, unknown>> = {
      get_node: { sourceId: h.sourceA, nodeId: '!00000001' },
      search_messages: { sourceId: h.sourceA, q: 'text' },
      get_telemetry: { sourceId: h.sourceA, nodeId: '!00000001' },
    };
    for (const name of READ_TOOLS) {
      await client.callTool({ name, arguments: args[name] ?? { sourceId: h.sourceA } }).catch(() => undefined);
    }
    for (const uri of ['meshmonitor://status', 'meshmonitor://sources', `meshmonitor://nodes/${h.sourceA}`, `meshmonitor://messages/${h.sourceA}`]) {
      await client.readResource({ uri }).catch(() => undefined);
    }
    expect(calls.length).toBeGreaterThan(0); // the spy does see manager reads (positive control)
    const transmitting = calls.filter((c) => /send|request|traceroute|reboot|admin|config|purge|position|telemetry|nodeinfo/i.test(c));
    expect(transmitting).toEqual([]);
  });
});

describe('MCP server: gate table', () => {
  it('matches the attachSource gates routes/v1/index.ts mounts', () => {
    const src = readFileSync(new URL('../routes/v1/index.ts', import.meta.url), 'utf8');
    const mounted: Record<string, { resource: string; action: string }> = {};
    for (const m of src.matchAll(/'\/sources\/:sourceId\/([a-z-]+)',\s*attachSource\('([a-z_0-9]+)', '([a-zA-Z]+)'\)/g)) {
      mounted[m[1]] = { resource: m[2], action: m[3] };
    }
    for (const [seg, gate] of Object.entries(V1_GATES)) {
      expect(mounted[seg], seg).toEqual(gate);
    }
  });
});
