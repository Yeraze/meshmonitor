/**
 * Walkabout host GPS feed (#6604): reads position fixes from a GPS on the
 * MeshMonitor host, through gpsd (TCP, JSON) or a serial NMEA port, and hands
 * them to the walkabout service at the same spacing the browser uses.
 *
 * Mesh impact: none. Opens a local TCP or serial connection only while a
 * host-GPS walkabout is live; sends nothing on the mesh. A lost connection
 * retries with a 5 s to 60 s backoff, and the feed closes with the session.
 */
import net from 'node:net';
import { logger } from '../../utils/logger.js';
import { WALKABOUT_MIN_SAMPLE_SPACING_MS, type WalkaboutHostGpsConfig } from '../../utils/walkabout.js';
import type { WalkaboutHostGpsStatus } from '../../types/walkabout.js';

export interface HostGpsFix {
  latitude: number;
  longitude: number;
  accuracyM: number;
}

/** Used when the receiver reports no error estimate: inside the 100 m drop limit, above the 30 m warning. */
export const HOST_GPS_UNKNOWN_ACCURACY_M = 50;
/** Metres per unit of HDOP: a common receiver error (UERE) figure for a consumer GNSS chip. */
export const NMEA_HDOP_TO_METRES = 5;
const RECONNECT_MIN_MS = 5_000;
const RECONNECT_MAX_MS = 60_000;
const MAX_LINE_BUFFER = 64 * 1024;

/**
 * What readers see when the feed drops. Only the errno code (ECONNREFUSED,
 * ENOENT, EACCES...), never the message: Node and serialport messages carry
 * the host:port or device path, which are admin-only. The full text goes to the log.
 */
export function hostGpsErrorLabel(err: Error | null): string {
  if (!err) return 'Connection closed';
  const code = (err as NodeJS.ErrnoException).code;
  return typeof code === 'string' && /^[A-Z0-9_]{2,32}$/.test(code) ? code : 'Connection failed';
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function validFix(lat: number, lon: number): boolean {
  return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 && !(lat === 0 && lon === 0);
}

/** A gpsd JSON line. Only a TPV report with a 2D or 3D fix yields a fix. */
export function parseGpsdLine(line: string): HostGpsFix | null {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!msg || msg.class !== 'TPV' || !finite(msg.mode) || msg.mode < 2) return null;
  const { lat, lon } = msg;
  if (!finite(lat) || !finite(lon) || !validFix(lat, lon)) return null;
  let accuracyM = HOST_GPS_UNKNOWN_ACCURACY_M;
  if (finite(msg.eph)) accuracyM = msg.eph;
  else if (finite(msg.epx) && finite(msg.epy)) accuracyM = Math.max(msg.epx, msg.epy);
  return { latitude: lat, longitude: lon, accuracyM };
}

/** `ddmm.mmmm` (or `dddmm.mmmm`) plus hemisphere to signed degrees. */
function nmeaCoord(value: string, hemi: string, degDigits: number): number | null {
  if (!new RegExp(`^\\d{${degDigits + 2}}(\\.\\d+)?$`).test(value)) return null;
  const deg = Number(value.slice(0, degDigits));
  const min = Number(value.slice(degDigits));
  if (!Number.isFinite(deg) || !Number.isFinite(min) || min >= 60) return null;
  const v = deg + min / 60;
  if (hemi === 'S' || hemi === 'W') return -v;
  return hemi === 'N' || hemi === 'E' ? v : null;
}

/** An NMEA GGA sentence from any talker (GP, GN, GL, GA, BD...). Checksum required. */
export function parseNmeaGga(line: string): HostGpsFix | null {
  const m = /^\$([A-Z]{2})GGA,([^*]*)\*([0-9A-Fa-f]{2})$/.exec(line.trim());
  if (!m) return null;
  const body = `${m[1]}GGA,${m[2]}`;
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum ^= body.charCodeAt(i);
  if (sum !== parseInt(m[3], 16)) return null;
  const f = m[2].split(',');
  // time, lat, N/S, lon, E/W, quality, satellites, hdop, ...
  if (f.length < 8 || !/^[1-8]$/.test(f[5])) return null;
  const lat = nmeaCoord(f[1], f[2], 2);
  const lon = nmeaCoord(f[3], f[4], 3);
  if (lat == null || lon == null || !validFix(lat, lon)) return null;
  const hdop = Number(f[7]);
  const accuracyM = f[7] !== '' && Number.isFinite(hdop) && hdop > 0 ? hdop * NMEA_HDOP_TO_METRES : HOST_GPS_UNKNOWN_ACCURACY_M;
  return { latitude: lat, longitude: lon, accuracyM };
}

interface LineStream {
  close(): void;
}

type StreamHandlers = {
  onOpen: () => void;
  onLine: (line: string) => void;
  onClose: (err: Error | null) => void;
};

function openGpsd(host: string, port: number, h: StreamHandlers): LineStream {
  const sock = net.connect({ host, port });
  let buf = '';
  let closed = false;
  const done = (err: Error | null) => {
    if (closed) return;
    closed = true;
    sock.destroy();
    h.onClose(err);
  };
  sock.setEncoding('utf8');
  sock.setTimeout(30_000, () => done(Object.assign(new Error('gpsd sent nothing for 30 s'), { code: 'GPSD_IDLE' })));
  sock.on('connect', () => {
    sock.write('?WATCH={"enable":true,"json":true};\n');
    h.onOpen();
  });
  sock.on('data', (chunk: string) => {
    buf += chunk;
    if (buf.length > MAX_LINE_BUFFER) buf = buf.slice(-MAX_LINE_BUFFER);
    let nl: number;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) h.onLine(line);
    }
  });
  sock.on('error', (err) => done(err));
  sock.on('close', () => done(null));
  return { close: () => { closed = true; sock.destroy(); } };
}

function openSerial(path: string, baud: number, h: StreamHandlers): LineStream {
  let closed = false;
  let port: { close: (cb?: () => void) => void; isOpen?: boolean } | null = null;
  const done = (err: Error | null) => {
    if (closed) return;
    closed = true;
    try { if (port?.isOpen) port.close(); } catch { /* already closed */ }
    h.onClose(err);
  };
  void (async () => {
    try {
      const [{ SerialPort }, { ReadlineParser }] = await Promise.all([
        import('serialport'),
        import('@serialport/parser-readline'),
      ]);
      if (closed) return;
      const sp = new SerialPort({ path, baudRate: baud, autoOpen: false });
      port = sp;
      const parser = sp.pipe(new ReadlineParser({ delimiter: '\n' }));
      parser.on('data', (line: string) => { const t = line.trim(); if (t) h.onLine(t); });
      sp.on('error', (err: Error) => done(err));
      sp.on('close', () => done(null));
      sp.open((err) => {
        if (err) { done(err); return; }
        if (closed) { try { sp.close(); } catch { /* ignore */ } return; }
        h.onOpen();
      });
    } catch (err) {
      done(err instanceof Error ? err : new Error(String(err)));
    }
  })();
  return { close: () => { closed = true; try { if (port?.isOpen) port.close(); } catch { /* ignore */ } } };
}

export interface HostGpsFeed {
  status(): WalkaboutHostGpsStatus;
  stop(): void;
}

/**
 * Start reading fixes. `onFix` gets at most one fix per sample spacing (5 s),
 * always the newest. The feed reconnects until `stop()`.
 */
export function createHostGpsFeed(
  cfg: Exclude<WalkaboutHostGpsConfig, { provider: 'browser' }>,
  onFix: (fix: HostGpsFix, atMs: number) => void,
): HostGpsFeed {
  const st: Omit<WalkaboutHostGpsStatus, 'fixAgeMs'> = { provider: cfg.provider, state: 'connecting', lastFixAt: null, accuracyM: null, error: null };
  const parse = cfg.provider === 'gpsd' ? parseGpsdLine : parseNmeaGga;
  let stream: LineStream | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let backoff = RECONNECT_MIN_MS;
  let lastEmit = 0;

  const connect = () => {
    timer = null;
    if (stopped) return;
    st.state = 'connecting';
    const handlers: StreamHandlers = {
      onOpen: () => { st.state = 'connected'; st.error = null; },
      onLine: (line) => {
        const fix = parse(line);
        if (!fix) return;
        backoff = RECONNECT_MIN_MS;
        const now = Date.now();
        st.lastFixAt = now;
        st.accuracyM = fix.accuracyM;
        if (now - lastEmit < WALKABOUT_MIN_SAMPLE_SPACING_MS) return;
        lastEmit = now;
        try { onFix(fix, now); } catch (err) { logger.debug('[Walkabout] host GPS fix handler failed:', err); }
      },
      onClose: (err) => {
        stream = null;
        if (stopped) return;
        // Log the first failure after a good spell where an admin will see it; retries stay at debug.
        const msg = `[Walkabout] host GPS (${cfg.provider}) closed: ${err?.message ?? 'connection closed'}; retry in ${backoff} ms`;
        if (st.state === 'error') logger.debug(msg);
        else logger.warn(msg);
        st.state = 'error';
        st.error = hostGpsErrorLabel(err);
        timer = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, RECONNECT_MAX_MS);
      },
    };
    stream = cfg.provider === 'gpsd' ? openGpsd(cfg.host, cfg.port, handlers) : openSerial(cfg.path, cfg.baud, handlers);
  };
  connect();

  return {
    status: () => ({ ...st, fixAgeMs: st.lastFixAt == null ? null : Math.max(0, Date.now() - st.lastFixAt) }),
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      stream?.close();
      stream = null;
    },
  };
}
