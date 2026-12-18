/**
 * @vitest-environment jsdom
 *
 * The contact-token import gate names the one reason Import is off (#6370,
 * #6365): not a Companion, not connected, or no nodes:write. A connected
 * Companion with nodes:write imports.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import en from '../../../../public/locales/en.json';

const auth = vi.hoisted(() => ({ canWrite: true }));
vi.mock('../../../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => auth.canWrite }) }));

import { useContactTokenImport } from './useContactTokenImport';
import type { ConnectionStatus } from './useMeshCore';

const companion = { connected: true, deviceType: 1 } as ConnectionStatus;
const importToken = vi.fn();

describe('useContactTokenImport', () => {
  it('a connected Companion with nodes:write imports', () => {
    auth.canWrite = true;
    const { result } = renderHook(() => useContactTokenImport(companion, importToken));
    expect(result.current.canImport).toBe(true);
    expect(result.current.disabledReason).toBeUndefined();
    expect(result.current.onImport).toBeTypeOf('function');
  });

  it('names the reason Import is off', () => {
    auth.canWrite = true;
    expect(renderHook(() => useContactTokenImport({ connected: true, deviceType: 2 } as ConnectionStatus, importToken)).result.current.disabledReason)
      .toBe('meshcore.contact_token.companion_only');
    expect(renderHook(() => useContactTokenImport({ ...companion, connected: false }, importToken)).result.current.disabledReason)
      .toBe('meshcore.contact_token.not_connected');
    auth.canWrite = false;
    expect(renderHook(() => useContactTokenImport(companion, importToken)).result.current.disabledReason)
      .toBe('meshcore.contact_token.no_permission');
  });

  it("the generic import-unavailable copy says what its callers check: a radio not known to be a Companion", () => {
    const copy = (en as Record<string, string>)['meshcore.contact_token.import_unavailable'];
    expect(copy).toMatch(/Companion/);
    expect(copy).not.toMatch(/permission/i);
  });
});
