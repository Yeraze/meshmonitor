import { describe, it, expect } from 'vitest';
import {
  avahiServiceFilename,
  buildAvahiInstallCommand,
  buildAvahiServiceFile,
} from './avahiServiceFile.js';

const DATE = new Date('2026-12-06T12:00:00Z');

describe('buildAvahiServiceFile', () => {
  it('builds the service group the plan specifies', () => {
    const file = buildAvahiServiceFile({
      type: 'meshtastic',
      name: 'Home Base (MM Virtual Node)',
      label: 'Home Base',
      port: 4404,
      txt: { shortname: 'BASE (MM Virtual Node)', id: '!a1b2c3d4', via: 'meshmonitor' },
      generatedAt: DATE,
    });
    expect(file.filename).toBe('meshmonitor-home-base-4404.service');
    expect(file.xml).toBe(
      [
        `<?xml version="1.0" standalone='no'?>`,
        `<!DOCTYPE service-group SYSTEM "avahi-service.dtd">`,
        `<!-- MeshMonitor Virtual Node: Home Base. Generated 2026-12-06. Regenerate if the name or port changes. -->`,
        `<service-group>`,
        `  <name>Home Base (MM Virtual Node)</name>`,
        `  <service>`,
        `    <type>_meshtastic._tcp</type>`,
        `    <port>4404</port>`,
        `    <txt-record>shortname=BASE (MM Virtual Node)</txt-record>`,
        `    <txt-record>id=!a1b2c3d4</txt-record>`,
        `    <txt-record>via=meshmonitor</txt-record>`,
        `  </service>`,
        `</service-group>`,
        '',
      ].join('\n'),
    );
  });

  it('escapes XML in the name and TXT values, and -- in the comment', () => {
    const file = buildAvahiServiceFile({
      type: 'meshtastic',
      name: `A&B <"x'> (MM Virtual Node)`,
      label: 'A--B',
      port: 4404,
      txt: { shortname: '<&>' },
      generatedAt: DATE,
    });
    expect(file.xml).toContain('<name>A&amp;B &lt;&quot;x&apos;&gt; (MM Virtual Node)</name>');
    expect(file.xml).toContain('<txt-record>shortname=&lt;&amp;&gt;</txt-record>');
    expect(file.xml).toContain('<!-- MeshMonitor Virtual Node: A-B.');
  });
});

describe('avahiServiceFilename', () => {
  it('slugs to a shell-safe name and falls back when nothing is left', () => {
    expect(avahiServiceFilename('Café $(rm -rf /) `x`', 4404)).toBe('meshmonitor-cafe-rm-rf-x-4404.service');
    expect(avahiServiceFilename('x'.repeat(80), 4404)).toBe(`meshmonitor-${'x'.repeat(40)}-4404.service`);
  });

  it('keeps two non-Latin names apart by port', () => {
    expect(avahiServiceFilename('北京', 4404)).toBe('meshmonitor-virtual-node-4404.service');
    expect(avahiServiceFilename('上海', 4405)).toBe('meshmonitor-virtual-node-4405.service');
  });
});

describe('buildAvahiInstallCommand', () => {
  it('writes the file with a quoted heredoc so the shell expands nothing', () => {
    const file = buildAvahiServiceFile({
      type: 'meshtastic',
      name: '$HOME `id` (MM Virtual Node)',
      port: 4404,
      txt: {},
      generatedAt: DATE,
    });
    const cmd = buildAvahiInstallCommand(file);
    expect(cmd.startsWith(`sudo tee /etc/avahi/services/${file.filename} > /dev/null <<'MESHMONITOR_EOF'\n`)).toBe(true);
    expect(cmd.endsWith(`${file.xml}MESHMONITOR_EOF\n`)).toBe(true);
  });
});
