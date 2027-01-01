import { createHash } from 'crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import databaseService from '../../services/database.js';
import { calculateMeshCorePacketHash } from './meshcoreObserverPacket.js';
import { encodeGroupTextPayload, encodeGroupDataPayload } from '../utils/meshcoreGroupEcho.js';
import {
  MeshCoreCoreScopeService,
  buildObserverReport,
  meshCorePayloadHash,
  normalizeCoreScopeUrl,
  readObservers,
} from './meshcoreCoreScopeService.js';

/** Line-for-line port of CoreScope's ComputeContentHash (cmd/server/decoder.go, v3.22.0). */
function computeContentHash(rawHex: string): string {
  const buf = Buffer.from(rawHex, 'hex');
  const headerByte = buf[0];
  let offset = 1;
  const route = headerByte & 0x03;
  if (route === 0 || route === 3) offset += 4;
  const pathByte = buf[offset];
  offset++;
  const hashSize = ((pathByte >> 6) & 0x3) + 1;
  const payload = buf.subarray(offset + hashSize * (pathByte & 0x3f));
  const payloadType = (headerByte >> 2) & 0x0f;
  const prefix = payloadType === 9 ? [payloadType, pathByte, 0x00] : [payloadType];
  return createHash('sha256').update(Buffer.concat([Buffer.from(prefix), payload])).digest('hex').slice(0, 16);
}

// A real channel packet from CoreScope's own fixtures (proto/testdata/node-fixtures/packets.json).
const REAL_GRP_TXT = '1501AA55F00A890743DDCD6761CECAFED6C5D1660BDE59F9506C19C6E0DD3E5F7B8679354FFA';
const SECRET = Uint8Array.from(Buffer.from('8b3387e9c5cdea6ac9e5edbaa115cd72', 'hex'));

describe('packet hash parity with CoreScope', () => {
  it('agrees on a real channel packet', () => {
    expect(calculateMeshCorePacketHash(REAL_GRP_TXT).toLowerCase()).toBe(computeContentHash(REAL_GRP_TXT));
  });

  it('the hash worked out before sending is the hash of every copy on the air', () => {
    const payloads: Array<[number, string]> = [
      [5, encodeGroupTextPayload(SECRET, 'Base', 'héllo mesh', 1_790_000_000)],
      [6, encodeGroupDataPayload(SECRET, 0x1234, Uint8Array.from([1, 2, 3]))],
    ];
    for (const [type, payload] of payloads) {
      const ours = meshCorePayloadHash(type, payload);
      const head = (route: number) => ((type << 2) | route).toString(16).padStart(2, '0');
      const copies = [
        `${head(1)}00${payload}`, // flood, as sent
        `${head(1)}02aabb${payload}`, // two 1-byte hops
        `${head(1)}42aabbccdd${payload}`, // two 2-byte hops
        `${head(0)}1122334401aa${payload}`, // scoped flood (transport codes)
      ];
      for (const raw of copies) {
        expect(computeContentHash(raw)).toBe(ours.toLowerCase());
        expect(calculateMeshCorePacketHash(raw)).toBe(ours);
      }
    }
  });
});

describe('normalizeCoreScopeUrl', () => {
  it.each([
    ['', ''],
    ['  ', ''],
    ['https://cs.example.com/', 'https://cs.example.com'],
    ['http://192.168.1.5:3000/cs/#/packets?x=1', 'http://192.168.1.5:3000/cs'],
  ])('%s → %s', (input, out) => expect(normalizeCoreScopeUrl(input)).toBe(out));

  it.each(['ftp://x', 'javascript:alert(1)', 'cs.example.com', 'https://user:pw@x', `https://${'a'.repeat(400)}`, 5, null])(
    'refuses %s',
    (input) => expect(normalizeCoreScopeUrl(input)).toBeNull(),
  );
});

describe('readObservers / buildObserverReport', () => {
  it('counts observers once, drops tx rows, and groups by region', () => {
    const observers = readObservers({
      observations: [
        { observer_id: 'A', observer_iata: 'mco', direction: 'rx' },
        { observer_id: 'A', observer_iata: 'MCO' }, // another path
        { observer_id: 'B', observer_iata: 'TPA', direction: 'RX' },
        { observer_id: 'C', observer_iata: 'MCO' },
        { observer_id: 'D' },
        { observer_id: 'E', observer_iata: '<script>' },
        { observer_id: 'F', observer_iata: 'JAX', direction: 'tx' },
        { observer_iata: 'JAX' },
        null,
      ],
    });
    expect(buildObserverReport(observers)).toEqual({ count: 5, regions: [{ code: 'MCO', count: 2 }, { code: 'TPA', count: 1 }] });
  });

  it.each([null, 'html', {}, { observations: 'x' }])('reads %j as nobody', (body) => expect(readObservers(body).size).toBe(0));
});

describe('MeshCoreCoreScopeService polling', () => {
  let url: string;
  let onReport: ReturnType<typeof vi.fn<(r: unknown) => void>>;
  const heard = (...rows: Array<[string, string?]>) => ({ observations: rows.map(([observer_id, observer_iata]) => ({ observer_id, observer_iata })) });
  const track = (svc: MeshCoreCoreScopeService, over = {}) =>
    svc.track({ sourceId: 'src-a', messageId: 'm1', hash: 'ABCDEF0123456789', onReport, ...over });

  beforeEach(() => {
    vi.useFakeTimers();
    url = 'https://cs.example.com';
    onReport = vi.fn<(r: unknown) => void>();
    vi.spyOn(databaseService.settings, 'getSettingForSource').mockImplementation(async (id) => (id === 'src-a' ? url : null));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks at 10, 30 and 60 s, then never again, and reports only changes', async () => {
    const bodies = [null, heard(['A', 'MCO']), heard(['A', 'MCO'], ['B', 'TPA'])];
    const fetchBody = vi.fn(async () => bodies.shift());
    await track(new MeshCoreCoreScopeService(fetchBody));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchBody).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchBody).toHaveBeenCalledWith('https://cs.example.com/api/packets/abcdef0123456789');
    expect(onReport).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(onReport).toHaveBeenLastCalledWith({ count: 1, regions: [{ code: 'MCO', count: 1 }] });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onReport).toHaveBeenLastCalledWith({ count: 2, regions: [{ code: 'MCO', count: 1 }, { code: 'TPA', count: 1 }] });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(fetchBody).toHaveBeenCalledTimes(3);
    expect(onReport).toHaveBeenCalledTimes(2);
  });

  it('a hash already followed starts nothing; a resend asks again', async () => {
    const fetchBody = vi.fn(async () => null);
    const svc = new MeshCoreCoreScopeService(fetchBody);
    await track(svc);
    await track(svc, { hash: 'abcdef0123456789' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchBody).toHaveBeenCalledTimes(3);
    await track(svc);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchBody).toHaveBeenCalledTimes(3);
    await track(svc, { restart: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchBody).toHaveBeenCalledTimes(6);
  });

  it('does nothing with no URL, for another source, or once the URL is cleared', async () => {
    const fetchBody = vi.fn(async () => null);
    const svc = new MeshCoreCoreScopeService(fetchBody);
    await track(svc, { sourceId: 'src-b' });
    await track(svc);
    url = '';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchBody).not.toHaveBeenCalled();
  });

  it('a failing instance is quiet and a later poll still counts', async () => {
    let calls = 0;
    const fetchBody = vi.fn(async () => {
      calls += 1;
      if (calls < 3) throw new Error('HTTP 502');
      return heard(['A', 'MCO']);
    });
    await track(new MeshCoreCoreScopeService(fetchBody));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onReport).toHaveBeenCalledTimes(1);
  });

  it('reads missing regions from /api/observers once', async () => {
    const fetchBody = vi.fn(async (u: string) =>
      u.endsWith('/api/observers') ? { observers: [{ id: 'A', iata: 'MCO' }, { id: 'B', iata: '' }] } : heard(['A'], ['B']));
    await track(new MeshCoreCoreScopeService(fetchBody));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenCalledWith({ count: 2, regions: [{ code: 'MCO', count: 1 }] });
    expect(fetchBody.mock.calls.filter(([u]) => u.endsWith('/api/observers'))).toHaveLength(1);
  });
});
