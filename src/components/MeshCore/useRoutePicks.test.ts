/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../services/api', () => ({ default: { get } }));

import { routeEndsOf, useRoutePicks } from './useResolvedRouteHops';
import type { DecodedMeshCorePacket } from '../../utils/meshcorePacketDecode';

const SENDER = 'ab'.repeat(32);
const PICK = { publicKey: 'a3'.padEnd(64, '0'), confidence: 0.9, alternatives: [] };

describe('useRoutePicks (#6991)', () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue({ data: { hops: [PICK] } });
  });

  it('asks for a shared hop, naming both known ends', async () => {
    const { result } = renderHook(() => useRoutePicks('s1', ['a3', '7f'], true, { endsAtUs: true, senderKey: SENDER }));
    await waitFor(() => expect(result.current).toEqual([PICK]));
    expect(get).toHaveBeenCalledWith(`/api/sources/s1/meshcore/route-picks?hops=a3,7f&receiver=1&sender=${SENDER}`);
  });

  it('leaves out a channel pseudo-key', async () => {
    renderHook(() => useRoutePicks('s1', ['a3'], true, { senderKey: 'channel-0' }));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/sources/s1/meshcore/route-picks?hops=a3'));
  });

  it('makes no call when no hop is shared', () => {
    renderHook(() => useRoutePicks('s1', ['a3'], false, {}));
    expect(get).not.toHaveBeenCalled();
  });

  it('drops an answer that belongs to another route', async () => {
    const { result, rerender } = renderHook(({ hops }) => useRoutePicks('s1', hops, true, {}), { initialProps: { hops: ['a3'] } });
    await waitFor(() => expect(result.current).toEqual([PICK]));
    get.mockReturnValue(new Promise(() => {}));
    rerender({ hops: ['7f'] });
    expect(result.current).toBeNull();
  });
});

describe('routeEndsOf', () => {
  const packet = (routeType: number) => ({ header: { routeType }, payload: {} }) as unknown as DecodedMeshCorePacket;
  it.each([[0, true], [1, true], [2, false], [3, false]])('route type %i ends at us: %s', (type, ends) => {
    expect(routeEndsOf(packet(type)).endsAtUs).toBe(ends);
  });
});
