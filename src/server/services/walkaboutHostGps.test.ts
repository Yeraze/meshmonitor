/**
 * Walkabout host GPS feed (#6604): gpsd/NMEA parsers and the gpsd reader
 * against a local fake gpsd.
 */
import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import {
  createHostGpsFeed,
  hostGpsErrorLabel,
  parseGpsdLine,
  parseNmeaGga,
  HOST_GPS_UNKNOWN_ACCURACY_M,
  NMEA_HDOP_TO_METRES,
  type HostGpsFeed,
} from './walkaboutHostGps.js';

/** Build a GGA sentence with a correct checksum. */
function gga(fields: string, talker = 'GP'): string {
  const body = `${talker}GGA,${fields}`;
  let sum = 0;
  for (const ch of body) sum ^= ch.charCodeAt(0);
  return `$${body}*${sum.toString(16).toUpperCase().padStart(2, '0')}`;
}

describe('parseGpsdLine', () => {
  it('reads a 3D TPV with eph', () => {
    expect(parseGpsdLine(JSON.stringify({ class: 'TPV', mode: 3, lat: 30.25, lon: -97.75, eph: 4.2 })))
      .toEqual({ latitude: 30.25, longitude: -97.75, accuracyM: 4.2 });
  });

  it('falls back to max(epx, epy), then the unknown accuracy', () => {
    expect(parseGpsdLine(JSON.stringify({ class: 'TPV', mode: 2, lat: 1, lon: 2, epx: 3, epy: 8 }))?.accuracyM).toBe(8);
    expect(parseGpsdLine(JSON.stringify({ class: 'TPV', mode: 2, lat: 1, lon: 2 }))?.accuracyM).toBe(HOST_GPS_UNKNOWN_ACCURACY_M);
  });

  it('ignores no-fix TPVs, other classes, (0,0) and junk', () => {
    expect(parseGpsdLine(JSON.stringify({ class: 'TPV', mode: 1, lat: 1, lon: 2 }))).toBeNull();
    expect(parseGpsdLine(JSON.stringify({ class: 'SKY', mode: 3, lat: 1, lon: 2 }))).toBeNull();
    expect(parseGpsdLine(JSON.stringify({ class: 'TPV', mode: 3, lat: 0, lon: 0 }))).toBeNull();
    expect(parseGpsdLine(JSON.stringify({ class: 'TPV', mode: 3, lat: 91, lon: 2 }))).toBeNull();
    expect(parseGpsdLine('{not json')).toBeNull();
    expect(parseGpsdLine('null')).toBeNull();
  });
});

describe('parseNmeaGga', () => {
  it('reads the classic example (48°07.038 N, 11°31.000 E, HDOP 0.9)', () => {
    const fix = parseNmeaGga(gga('123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'));
    expect(fix?.latitude).toBeCloseTo(48.1173, 4);
    expect(fix?.longitude).toBeCloseTo(11.516667, 5);
    expect(fix?.accuracyM).toBeCloseTo(0.9 * NMEA_HDOP_TO_METRES, 6);
  });

  it('signs S and W, accepts any talker, and tolerates trailing CR', () => {
    const fix = parseNmeaGga(`${gga('010203.00,3015.000,S,09745.000,W,2,10,1.2,100,M,0,M,,', 'GN')}\r`);
    expect(fix?.latitude).toBeCloseTo(-30.25, 6);
    expect(fix?.longitude).toBeCloseTo(-97.75, 6);
  });

  it('rejects a bad checksum, quality 0, other sentences and malformed coordinates', () => {
    const good = gga('123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,');
    expect(parseNmeaGga(good.replace(/\*..$/, '*00'))).toBeNull();
    expect(parseNmeaGga(gga('123519,4807.038,N,01131.000,E,0,00,99.9,0,M,0,M,,'))).toBeNull();
    expect(parseNmeaGga('$GPRMC,123519,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W*6A')).toBeNull();
    expect(parseNmeaGga(gga('123519,48,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'))).toBeNull();
    expect(parseNmeaGga(gga('123519,4807.038,X,01131.000,E,1,08,0.9,545.4,M,46.9,M,,'))).toBeNull();
    expect(parseNmeaGga(gga(',,,,,0,00,,,M,,M,,'))).toBeNull();
  });

  it('a missing HDOP reads as the unknown accuracy', () => {
    expect(parseNmeaGga(gga('123519,4807.038,N,01131.000,E,1,08,,545.4,M,46.9,M,,'))?.accuracyM).toBe(HOST_GPS_UNKNOWN_ACCURACY_M);
  });
});

describe('createHostGpsFeed (gpsd)', () => {
  let server: net.Server | null = null;
  let feed: HostGpsFeed | null = null;
  afterEach(async () => {
    feed?.stop();
    feed = null;
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    server = null;
  });

  it('sends WATCH, emits the first fix, throttles the next one, and stop() closes the socket', async () => {
    const watch: string[] = [];
    let client: net.Socket | null = null;
    server = net.createServer((sock) => {
      client = sock;
      sock.on('data', (d) => watch.push(d.toString()));
      sock.write('{"class":"VERSION"}\n');
      sock.write(`${JSON.stringify({ class: 'TPV', mode: 3, lat: 30, lon: -97, eph: 3 })}\n`);
      // Split across writes: the reader must buffer to the newline.
      sock.write('{"class":"TPV","mode":3,');
      sock.write('"lat":30.1,"lon":-97.1,"eph":3}\n');
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    const fixes: Array<{ latitude: number }> = [];
    feed = createHostGpsFeed({ provider: 'gpsd', host: '127.0.0.1', port }, (fix) => fixes.push(fix));
    await expect.poll(() => feed!.status().lastFixAt, { timeout: 3000 }).not.toBeNull();
    await expect.poll(() => watch.join(''), { timeout: 3000 }).toContain('?WATCH={"enable":true,"json":true}');
    expect(feed.status()).toMatchObject({ provider: 'gpsd', state: 'connected', accuracyM: 3, error: null });
    expect(fixes).toEqual([{ latitude: 30, longitude: -97, accuracyM: 3 }]);
    const closed = new Promise<void>((r) => client!.on('close', () => r()));
    feed.stop();
    await closed;
  });

  it('a refused connection reports an error state', async () => {
    server = net.createServer();
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    feed = createHostGpsFeed({ provider: 'gpsd', host: '127.0.0.1', port }, () => {});
    await expect.poll(() => feed!.status().state, { timeout: 3000 }).toBe('error');
    expect(feed.status().error).toBe('ECONNREFUSED');
    expect(feed.status().error).not.toContain('127.0.0.1');
  });

  it('error labels never carry the address or device path', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:2947'), { code: 'ECONNREFUSED' });
    expect(hostGpsErrorLabel(refused)).toBe('ECONNREFUSED');
    expect(hostGpsErrorLabel(new Error('Error: No such file or directory, cannot open /dev/ttyAMA0'))).toBe('Connection failed');
    expect(hostGpsErrorLabel(Object.assign(new Error('x'), { code: 'weird /dev/x' }))).toBe('Connection failed');
    expect(hostGpsErrorLabel(null)).toBe('Connection closed');
  });
});
