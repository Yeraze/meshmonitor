/**
 * protobufs submodule bump past v2.8.0 (2026-09-30, protobufs 2542e06).
 *
 * Loads the REAL submodule .proto files (no mocks) and asserts:
 *  1. the loader resolves `google/protobuf/descriptor.proto`, which
 *     `field_metadata.proto` imports; without it the server fails at startup,
 *  2. the fields #5248 (AEAD channels) and #5279 (ack proof) build on decode,
 *  3. the soil/water chemistry fields left EnvironmentMetrics for their own
 *     SoilWaterMetrics message, with the old tags reserved.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import path from 'path';
import type protobuf from 'protobufjs';
import { loadProtobufDefinitions, resolveProtoImport } from './protobufLoader.js';

let root: protobuf.Root;

beforeAll(async () => {
  root = await loadProtobufDefinitions();
});

describe('resolveProtoImport', () => {
  const protoRoot = '/app/protobufs';
  const origin = '/app/protobufs/meshtastic/field_metadata.proto';

  it('resolves meshtastic/* against the submodule root', () => {
    expect(resolveProtoImport(protoRoot, origin, 'meshtastic/mesh.proto')).toBe(
      path.join(protoRoot, 'meshtastic/mesh.proto'),
    );
  });

  it('resolves google/protobuf/* to the copy protobufjs ships', () => {
    const resolved = resolveProtoImport(protoRoot, origin, 'google/protobuf/descriptor.proto');
    expect(resolved).toMatch(/protobufjs[\\/]google[\\/]protobuf[\\/]descriptor\.proto$/);
    expect(resolved.startsWith(protoRoot)).toBe(false);
  });

  it('returns the same forward-slash path for a top-level load and an import on Windows (#6637)', () => {
    const winRoot = 'C:\\Program Files\\MeshMonitor\\protobufs';
    const viaImport = resolveProtoImport(winRoot, `${winRoot}\\meshtastic\\admin.proto`, 'meshtastic/mesh.proto');
    const viaTopLevel = resolveProtoImport(winRoot, '', `${winRoot}\\meshtastic\\mesh.proto`);
    expect(viaImport).not.toContain('\\');
    expect(viaImport).toBe(viaTopLevel);
    expect(resolveProtoImport(winRoot, '', 'google/protobuf/descriptor.proto')).not.toContain('\\');
  });

  it('resolves other imports relative to the importing file', () => {
    expect(resolveProtoImport(protoRoot, origin, 'nanopb.proto')).toBe('/app/protobufs/meshtastic/nanopb.proto');
  });
});

describe('protobufs past v2.8.0', () => {
  it('parses the field_metadata annotations', () => {
    const role = root.lookupType('meshtastic.Config.DeviceConfig').fields.role;
    expect(role.options?.['(meshtastic.field_metadata).label']).toBe('Device Role');
  });

  it('round-trips ChannelSettings.use_aead (tag 8, #5248)', () => {
    const CS = root.lookupType('meshtastic.ChannelSettings');
    expect(CS.fields.useAead.id).toBe(8);
    const decoded = CS.decode(CS.encode(CS.create({ name: 'x', useAead: true })).finish()) as unknown as { useAead: boolean };
    expect(decoded.useAead).toBe(true);
  });

  it('round-trips Routing.ack_proof and MeshPacket.ack_proof_status (#5279)', () => {
    const R = root.lookupType('meshtastic.Routing');
    const MP = root.lookupType('meshtastic.MeshPacket');
    expect(R.fields.ackProof.id).toBe(4);
    expect(MP.fields.ackProofStatus.id).toBe(23);
    const status = root.lookupEnum('meshtastic.MeshPacket.AckProofStatus').values;
    expect(status).toEqual({ ACK_PROOF_ABSENT: 0, ACK_PROOF_VALID: 1, ACK_PROOF_INVALID: 2, ACK_PROOF_NO_KEY: 3 });
    const pkt = MP.decode(MP.encode(MP.create({ id: 1, ackProofStatus: 1 })).finish()) as unknown as { ackProofStatus: number };
    expect(pkt.ackProofStatus).toBe(1);
  });

  it('moves soil/water chemistry into SoilWaterMetrics and reserves the old tags', () => {
    const env = root.lookupType('meshtastic.EnvironmentMetrics');
    expect(env.fields.soilPh).toBeUndefined();
    for (let tag = 42; tag <= 56; tag++) expect(env.isReservedId(tag)).toBe(true);
    expect(root.lookupType('meshtastic.Telemetry').fields.soilWaterMetrics.id).toBe(11);
  });

  // #6321 bump (protobufs 0adaccd): `sensitive` options on fields in files that
  // newly import field_metadata.proto, and DeviceMetadata.bootloader_version.
  it('parses the new field_metadata `sensitive` option', () => {
    const psk = root.lookupType('meshtastic.ChannelSettings').fields.psk;
    expect(psk.options?.['(meshtastic.field_metadata).sensitive']).toBe(true);
  });

  it('round-trips DeviceMetadata.bootloader_version (tag 19, #6321)', () => {
    const DM = root.lookupType('meshtastic.DeviceMetadata');
    expect(DM.fields.bootloaderVersion.id).toBe(19);
    const decoded = DM.decode(DM.encode(DM.create({ bootloaderVersion: 0x020600 })).finish()) as unknown as { bootloaderVersion: number };
    expect(decoded.bootloaderVersion).toBe(0x020600);
  });

  it('decodes LoRaConfig.transparent_mode (tag 108, #6181)', () => {
    const Lora = root.lookupType('meshtastic.Config.LoRaConfig');
    expect(Lora.fields.transparentMode.id).toBe(108);
    const decoded = Lora.decode(Lora.encode(Lora.create({ transparentMode: true })).finish()) as unknown as { transparentMode: boolean };
    expect(decoded.transparentMode).toBe(true);
  });

  // #6947 bump (protobufs 65c3d28, firmware 2.8.4).
  it('has the 2.8.4 config, waypoint, sensor and hardware additions', () => {
    expect(root.lookupType('meshtastic.Config.PowerConfig').fields.ocv.id).toBe(10);
    expect(root.lookupType('meshtastic.Config.NetworkConfig').fields.webAllowedOrigin.id).toBe(12);
    expect(root.lookupType('meshtastic.Waypoint').fields.localOnly.id).toBe(14);
    expect(root.lookupEnum('meshtastic.TelemetrySensorType').values).toMatchObject({ MAX31865: 59, SGP40: 61 });
    expect(root.lookupEnum('meshtastic.HardwareModel').values).toMatchObject({ RAK11722: 155, VIRTUAL_NODE: 254 });
  });
});
