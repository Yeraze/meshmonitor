/**
 * @vitest-environment jsdom
 *
 * A remote channel's missing MQTT uplink/downlink is off, as on the server (#6365): an export of a
 * slot without the flags, and an import of a file without them, must not turn MQTT on at the node.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const h = vi.hoisted(() => ({ remote: null as unknown, showToast: vi.fn() }));

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../../../test/mockI18n');
  return createReactI18nextMock((key: string) => key);
});
vi.mock('../../../../components/ToastContainer', () => ({ useToast: () => ({ showToast: h.showToast }) }));
vi.mock('../useRemoteTarget', () => ({ useRemoteTarget: () => h.remote }));

import { useRemoteChannelActions } from '../useRemoteChannelActions';

function makeRemote(channels: Array<Record<string, unknown>>) {
  return {
    channels,
    execute: vi.fn().mockResolvedValue({ success: true }),
    markSent: vi.fn(),
    setChannel: vi.fn(),
  };
}

describe('useRemoteChannelActions MQTT flags', () => {
  let blobs: Blob[];

  beforeEach(() => {
    blobs = [];
    Object.defineProperty(window.URL, 'createObjectURL', {
      configurable: true, writable: true, value: vi.fn((b: Blob) => { blobs.push(b); return 'blob:x'; }),
    });
    Object.defineProperty(window.URL, 'revokeObjectURL', { configurable: true, writable: true, value: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  it('imports a file with no uplink/downlink as off', async () => {
    const remote = makeRemote([{ id: 1, name: 'Athens', psk: 'AQ==', role: 2, uplinkEnabled: false, downlinkEnabled: false }]);
    h.remote = remote;
    const { result } = renderHook(() => useRemoteChannelActions());

    const ok = await result.current!.importJson(1, JSON.stringify({ channel: { name: 'Athens', role: 2 } }));

    expect(ok).toBe(true);
    expect(remote.execute).toHaveBeenCalledWith('setChannel', expect.objectContaining({
      channelIndex: 1,
      config: expect.objectContaining({ uplinkEnabled: false, downlinkEnabled: false }),
    }));
  });

  it('imports flags the file does carry', async () => {
    const remote = makeRemote([{ id: 1, name: 'Athens', role: 2 }]);
    h.remote = remote;
    const { result } = renderHook(() => useRemoteChannelActions());

    await result.current!.importJson(1, JSON.stringify({ channel: { name: 'Athens', role: 2, uplinkEnabled: true, downlinkEnabled: '1' } }));

    expect(remote.execute).toHaveBeenCalledWith('setChannel', expect.objectContaining({
      config: expect.objectContaining({ uplinkEnabled: true, downlinkEnabled: true }),
    }));
  });

  it('exports a slot with no uplink/downlink as off', async () => {
    h.remote = makeRemote([{ id: 2, name: 'Kifisia', psk: 'AQ==', role: 2 }]);
    const { result } = renderHook(() => useRemoteChannelActions());

    await result.current!.exportJson(2);

    expect(blobs).toHaveLength(1);
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(blobs[0]);
    });
    expect(JSON.parse(text).channel).toMatchObject({ uplinkEnabled: false, downlinkEnabled: false });
  });
});
