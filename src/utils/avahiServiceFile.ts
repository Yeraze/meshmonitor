/**
 * Avahi service file for a Virtual Node (#6010 Part 2).
 *
 * A container on Docker's bridge network cannot announce itself on the LAN, so
 * the Docker host's Avahi does it from a static file in /etc/avahi/services/.
 * Pure and dependency-free: the in-app panel and the website configurator both
 * build the file in the browser. Names come from `virtualNodeMdns.ts`; the
 * caller decides the TXT record (the browser may not know the radio's short
 * name, which the in-process announcer uses).
 */
import { MESHTASTIC_MDNS_SERVICE_TYPE } from './virtualNodeMdns.js';

export interface AvahiServiceFileInput {
  type: 'meshtastic';
  /** Instance name, already suffixed (see `withVirtualNodeSuffix`). */
  name: string;
  /** The port on the Docker HOST, not the container port. */
  port: number;
  txt: Record<string, string>;
  /** Shown in the header comment; defaults to `name`. */
  label?: string;
  /** Date in the header comment; injectable for tests. */
  generatedAt?: Date;
}

export interface AvahiServiceFile {
  filename: string;
  xml: string;
}

const SERVICE_TYPES: Record<AvahiServiceFileInput['type'], string> = {
  meshtastic: `_${MESHTASTIC_MDNS_SERVICE_TYPE}._tcp`,
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** A comment may not contain `--`; nothing else in it is parsed. */
function escapeComment(value: string): string {
  return value.replace(/-{2,}/g, '-');
}

/**
 * `meshmonitor-<slug>-<port>.service`, safe as a file name and in a shell
 * command. The port keeps two Virtual Nodes apart even when their names slug
 * the same (non-Latin names slug to nothing), since one host port serves one.
 */
export function avahiServiceFilename(label: string, port: number): string {
  const slug = label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return `meshmonitor-${slug || 'virtual-node'}-${port}.service`;
}

export function buildAvahiServiceFile(input: AvahiServiceFileInput): AvahiServiceFile {
  const label = input.label ?? input.name;
  const date = (input.generatedAt ?? new Date()).toISOString().slice(0, 10);
  const txtLines = Object.entries(input.txt).map(
    ([key, value]) => `    <txt-record>${escapeXml(`${key}=${value}`)}</txt-record>`,
  );
  const xml = [
    `<?xml version="1.0" standalone='no'?>`,
    `<!DOCTYPE service-group SYSTEM "avahi-service.dtd">`,
    `<!-- MeshMonitor Virtual Node: ${escapeComment(label)}. Generated ${date}. Regenerate if the name or port changes. -->`,
    `<service-group>`,
    `  <name>${escapeXml(input.name)}</name>`,
    `  <service>`,
    `    <type>${SERVICE_TYPES[input.type]}</type>`,
    `    <port>${input.port}</port>`,
    ...txtLines,
    `  </service>`,
    `</service-group>`,
    '',
  ].join('\n');
  return { filename: avahiServiceFilename(label, input.port), xml };
}

/**
 * A shell command that writes the file into /etc/avahi/services/. Avahi picks
 * up new files there without a restart. The quoted heredoc delimiter stops the
 * shell from expanding `$` or backticks in a source name.
 */
export function buildAvahiInstallCommand(file: AvahiServiceFile): string {
  return `sudo tee /etc/avahi/services/${file.filename} > /dev/null <<'MESHMONITOR_EOF'\n${file.xml}MESHMONITOR_EOF\n`;
}

export const AVAHI_CHECK_COMMAND = 'avahi-browse -rt _meshtastic._tcp';
