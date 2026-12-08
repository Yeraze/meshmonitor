/**
 * FieldInput — `protocolFilter` on source/channel pickers (#4577 follow-up).
 * A `sourceMulti` / `sendSourceMulti` / `channelMulti` field with
 * `protocolFilter: 'meshtastic' | 'meshcore'` must list ONLY that protocol's
 * options. MeshCore is the explicit side (`type === 'meshcore'` /
 * `protocol === 'meshcore'`); everything else — native Meshtastic AND MQTT
 * bridge/broker sources — counts as Meshtastic. Used by the MT↔MC Bridge
 * template so the "Meshtastic" pickers don't list MeshCore options and
 * vice-versa. No filter set = every option shown (unchanged behavior).
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { FieldInput, type SourceOption, type UnifiedChannelOption } from './AutomationBuilder';
import type { FieldDef } from './catalog';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

const sources: SourceOption[] = [
  { id: 'mt-tcp', name: 'Radio TCP', type: 'meshtastic_tcp', enabled: true, txEnabled: true },
  { id: 'mqtt', name: 'MQTT Bridge', type: 'mqtt_bridge', enabled: true, txEnabled: true },
  { id: 'mc', name: 'MeshCore Node', type: 'meshcore', enabled: true, txEnabled: true },
];

const channels: UnifiedChannelOption[] = [
  { name: 'Primary', protocol: 'meshtastic' },
  { name: 'gauntlet', protocol: 'meshtastic' },
  { name: 'Public', protocol: 'meshcore' },
];

function renderField(field: FieldDef) {
  return render(
    <FieldInput
      field={field}
      value={[]}
      onChange={() => {}}
      variables={[]}
      sources={sources}
      channels={channels}
      scripts={[]}
      regions={[]}
      nodes={[]}
      triggerType="trigger.message"
    />,
  );
}

describe('FieldInput protocolFilter — sources', () => {
  it("'meshtastic' shows native + MQTT sources, hides MeshCore", () => {
    renderField({ name: 's', label: 'MT source', kind: 'sourceMulti', protocolFilter: 'meshtastic' });
    expect(screen.getByText('Radio TCP')).toBeTruthy();
    expect(screen.getByText('MQTT Bridge')).toBeTruthy(); // MQTT is Meshtastic-protocol
    expect(screen.queryByText('MeshCore Node')).toBeNull();
  });

  it("'meshcore' shows only MeshCore sources", () => {
    renderField({ name: 's', label: 'MC source', kind: 'sourceMulti', protocolFilter: 'meshcore' });
    expect(screen.getByText('MeshCore Node')).toBeTruthy();
    expect(screen.queryByText('Radio TCP')).toBeNull();
    expect(screen.queryByText('MQTT Bridge')).toBeNull();
  });

  it('no filter shows every source (unchanged behavior)', () => {
    renderField({ name: 's', label: 'Any source', kind: 'sourceMulti' });
    expect(screen.getByText('Radio TCP')).toBeTruthy();
    expect(screen.getByText('MQTT Bridge')).toBeTruthy();
    expect(screen.getByText('MeshCore Node')).toBeTruthy();
  });
});

describe('FieldInput protocolFilter — channels', () => {
  it("'meshtastic' shows only Meshtastic channels", () => {
    renderField({ name: 'c', label: 'MT channel', kind: 'channelMulti', protocolFilter: 'meshtastic' });
    expect(screen.getByText('Primary')).toBeTruthy();
    expect(screen.getByText('gauntlet')).toBeTruthy();
    expect(screen.queryByText('Public')).toBeNull();
  });

  it("'meshcore' shows only MeshCore channels", () => {
    renderField({ name: 'c', label: 'MC channel', kind: 'channelMulti', protocolFilter: 'meshcore' });
    expect(screen.getByText('Public')).toBeTruthy();
    expect(screen.queryByText('Primary')).toBeNull();
    expect(screen.queryByText('gauntlet')).toBeNull();
  });
});

describe('FieldInput — LXMF forward template fields (#6776)', () => {
  const withRet: SourceOption[] = [
    ...sources,
    { id: 'ret', name: 'Reticulum Node', type: 'reticulum', enabled: true, txEnabled: true },
  ];
  const keyed: UnifiedChannelOption[] = [
    { name: 'Primary', protocol: 'meshtastic', encryption: 'default' },
    { name: 'Greenhouse', protocol: 'meshtastic', encryption: 'secure' },
  ];
  const renderWith = (field: FieldDef, value: unknown) => render(
    <FieldInput field={field} value={value} onChange={() => {}} variables={[]} sources={withRet}
      channels={keyed} scripts={[]} regions={[]} nodes={[]} triggerType="trigger.message" />,
  );

  it("'reticulum' shows only Reticulum sources, and 'meshtastic' hides them", () => {
    const { unmount } = renderWith({ name: 's', label: 'RET', kind: 'sendSourceMulti', protocolFilter: 'reticulum' }, []);
    expect(screen.getByText('Reticulum Node')).toBeTruthy();
    expect(screen.queryByText('Radio TCP')).toBeNull();
    expect(screen.queryByText('MeshCore Node')).toBeNull();
    unmount();
    renderWith({ name: 's', label: 'MT', kind: 'sourceMulti', protocolFilter: 'meshtastic' }, []);
    expect(screen.queryByText('Reticulum Node')).toBeNull();
  });

  const chField: FieldDef = {
    name: 'c', label: 'Channel', kind: 'channelMulti', protocolFilter: 'meshtastic',
    warningWhenEncrypted: 'leaves the channel encryption',
  };

  it('warns only while a channel with its own key is picked', () => {
    const { unmount } = renderWith(chField, [{ name: 'Primary', protocol: 'meshtastic' }]);
    expect(screen.queryByTestId('encrypted-channel-warning')).toBeNull();
    unmount();
    renderWith(chField, [{ name: 'Greenhouse', protocol: 'meshtastic' }]);
    expect(screen.getByTestId('encrypted-channel-warning').textContent).toContain('leaves the channel encryption');
  });

  it('shows a number field warning next to the input', () => {
    renderWith({ name: 'n', label: 'Max', kind: 'number', warning: 'LoRa airtime' }, '');
    expect(screen.getByRole('note').textContent).toContain('LoRa airtime');
  });
});
