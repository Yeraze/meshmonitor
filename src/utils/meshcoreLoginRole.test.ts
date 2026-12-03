import { describe, it, expect } from 'vitest';
import { meshcoreLoginRole, isMeshcoreNonAdminRole, parseMeshcoreLoginRole } from './meshcoreLoginRole';

describe('meshcoreLoginRole (#6682)', () => {
  it('reads the role from the low two bits of the ACL byte', () => {
    expect(meshcoreLoginRole({ isAdmin: false, aclPermissions: 0 })).toBe('guest');
    expect(meshcoreLoginRole({ isAdmin: false, aclPermissions: 1 })).toBe('read_only');
    expect(meshcoreLoginRole({ isAdmin: false, aclPermissions: 2 })).toBe('read_write');
    expect(meshcoreLoginRole({ isAdmin: true, aclPermissions: 3 })).toBe('admin');
    // Upper bits are per-client flags (alerts, telemetry), not the role.
    expect(meshcoreLoginRole({ aclPermissions: 0xc1 })).toBe('read_only');
    expect(meshcoreLoginRole({ aclPermissions: 0x43 })).toBe('admin');
  });

  it('is unknown without the ACL byte (legacy firmware always says is_admin 0)', () => {
    expect(meshcoreLoginRole({ isAdmin: false })).toBeNull();
    expect(meshcoreLoginRole({ isAdmin: true })).toBeNull();
    expect(meshcoreLoginRole({})).toBeNull();
    expect(meshcoreLoginRole(null)).toBeNull();
  });

  it('classifies non-admin roles', () => {
    expect(isMeshcoreNonAdminRole('read_only')).toBe(true);
    expect(isMeshcoreNonAdminRole('guest')).toBe(true);
    expect(isMeshcoreNonAdminRole('read_write')).toBe(true);
    expect(isMeshcoreNonAdminRole('admin')).toBe(false);
    expect(isMeshcoreNonAdminRole(null)).toBe(false);
  });

  it('parses API values strictly', () => {
    expect(parseMeshcoreLoginRole('read_only')).toBe('read_only');
    expect(parseMeshcoreLoginRole('root')).toBeNull();
    expect(parseMeshcoreLoginRole(3)).toBeNull();
  });
});
